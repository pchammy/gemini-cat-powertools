#!/usr/bin/env python3
"""
Build the Live2D 2.5D RGBA texture atlas, rig manifest, and 4-frame fallback sprite sheet
from the visually accepted master illustration and pixel-locked variant images.

Usage:
  python scripts/build_live2d_rig.py --mode chibi
  python scripts/build_live2d_rig.py --mode chair
"""

import argparse
import json
import math
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image, ImageDraw
from PyQt6.QtCore import QPointF, QRectF, Qt
from PyQt6.QtGui import (
    QColor,
    QImage,
    QLinearGradient,
    QPainter,
    QPainterPath,
    QPen,
    QRadialGradient,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCES_DIR = REPO_ROOT / "assets" / "rig-sources"
W, H = 1024, 1024


def _new_qt_canvas(w: int, h: int, ss: int = 4) -> Tuple[QImage, QPainter]:
    img = QImage(w * ss, h * ss, QImage.Format.Format_RGBA8888_Premultiplied)
    img.fill(Qt.GlobalColor.transparent)
    p = QPainter(img)
    p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
    p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)
    p.scale(float(ss), float(ss))
    return img, p


def _qt_to_rgba(img: QImage, out_w: int, out_h: int) -> np.ndarray:
    straight = img.convertToFormat(QImage.Format.Format_RGBA8888)
    ptr = straight.constBits()
    ptr.setsize(straight.sizeInBytes())
    arr = np.frombuffer(ptr, dtype=np.uint8).reshape((straight.height(), straight.width(), 4)).copy()
    if (straight.width(), straight.height()) != (out_w, out_h):
        pil = Image.fromarray(arr, mode="RGBA").resize((out_w, out_h), Image.Resampling.LANCZOS)
        return np.array(pil, dtype=np.uint8)
    return arr


def _qt_star_path(cx: float, cy: float, r_outer: float, r_inner: float, pts: int = 4, rot_rad: float = 0.0) -> QPainterPath:
    path = QPainterPath()
    verts = []
    for k in range(pts):
        a0 = rot_rad + k * (2.0 * math.pi / pts) - math.pi * 0.5
        am = a0 + math.pi / pts
        verts.append((cx + math.cos(a0) * r_outer, cy + math.sin(a0) * r_outer))
        verts.append((cx + math.cos(am) * r_inner, cy + math.sin(am) * r_inner))
    path.moveTo(verts[0][0], verts[0][1])
    for i in range(0, len(verts), 2):
        p_out = verts[i]
        p_in = verts[(i + 1) % len(verts)]
        p_next = verts[(i + 2) % len(verts)]
        path.quadTo(p_in[0], p_in[1], p_next[0], p_next[1])
    path.closeSubpath()
    return path


def _draw_qt_cel_star(
    p: QPainter,
    cx: float,
    cy: float,
    r_outer: float,
    r_inner: float,
    fill_a: QColor,
    fill_b: QColor,
    outline: Optional[QColor] = None,
    outline_w: float = 1.6,
    rot_rad: float = 0.0,
) -> None:
    path = _qt_star_path(cx, cy, r_outer, r_inner, 4, rot_rad)
    grad = QLinearGradient(cx - r_outer, cy - r_outer, cx + r_outer, cy + r_outer)
    grad.setColorAt(0.0, fill_a)
    grad.setColorAt(1.0, fill_b)
    p.save()
    p.setBrush(grad)
    if outline is not None and outline_w > 0:
        p.setPen(QPen(outline, outline_w, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    else:
        p.setPen(Qt.PenStyle.NoPen)
    p.drawPath(path)
    p.restore()


def _fill_interior_holes(rgba: np.ndarray, max_hole_area: int = 12000) -> np.ndarray:
    """Fill enclosed interior transparent holes via border-free connected components + TELEA inpaint."""
    out = rgba.copy()
    h, w = out.shape[:2]
    a = out[:, :, 3]
    bg = (a <= 14).astype(np.uint8)
    n_bg, lbl, stats, _ = cv2.connectedComponentsWithStats(bg, connectivity=4)
    hole_mask = np.zeros((h, w), dtype=np.uint8)
    for idx in range(1, n_bg):
        x, y, bw, bh, area = [int(v) for v in stats[idx]]
        if x > 0 and y > 0 and (x + bw) < w and (y + bh) < h and area <= max_hole_area:
            hole_mask[lbl == idx] = 255
    if np.any(hole_mask):
        dil = cv2.dilate(hole_mask, np.ones((3, 3), np.uint8))
        bgr = cv2.cvtColor(out[:, :, :3], cv2.COLOR_RGB2BGR)
        inpainted = cv2.inpaint(bgr, dil, 5, cv2.INPAINT_TELEA)
        rgb = cv2.cvtColor(inpainted, cv2.COLOR_BGR2RGB)
        fill_px = hole_mask > 0
        out[fill_px, :3] = rgb[fill_px]
        out[fill_px, 3] = 255
        # Soften 1px seam around filled holes
        seam = (dil > 0) & (~fill_px) & (out[:, :, 3] < 245)
        if np.any(seam):
            out[seam, :3] = rgb[seam]
            out[seam, 3] = np.maximum(out[seam, 3], 220)
    return out


def _strip_cyan_fringe(rgba: np.ndarray, hard_strip: bool = True) -> np.ndarray:
    """Eliminate stray cyan/teal chromakey & keycap glow pixels from non-rainbow layers."""
    out = rgba.copy()
    a = out[:, :, 3]
    rgb = out[:, :, :3].astype(np.int16)
    hsv = cv2.cvtColor(out[:, :, :3], cv2.COLOR_RGB2HSV)
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    is_cyan = (
        (a > 0)
        & (
            ((hsv[:, :, 0] >= 74) & (hsv[:, :, 0] <= 114) & (hsv[:, :, 1] > 32) & (g > r + 10) & (b > r + 10))
            | ((g > r + 24) & (b > r + 24))
        )
    )
    if np.any(is_cyan):
        if hard_strip:
            # Replace opaque cyan pixels inside hand/ink edges with clean nearest non-cyan or strip semi-transparent glow
            semi = is_cyan & (a < 185)
            out[semi, 3] = 0
            solid_c = is_cyan & (a >= 185)
            if np.any(solid_c):
                dil = cv2.dilate(solid_c.astype(np.uint8) * 255, np.ones((3, 3), np.uint8))
                # If surrounded by non-cyan pixels, inpaint; otherwise clear
                bgr = cv2.cvtColor(out[:, :, :3], cv2.COLOR_RGB2BGR)
                inp = cv2.cvtColor(cv2.inpaint(bgr, dil, 4, cv2.INPAINT_TELEA), cv2.COLOR_BGR2RGB)
                out[solid_c, :3] = inp[solid_c]
                # If inpainted is still cyanish (large cyan patch), fade alpha to 0
                still_c = solid_c & (out[:, :, 1].astype(int) > out[:, :, 0].astype(int) + 18) & (out[:, :, 2].astype(int) > out[:, :, 0].astype(int) + 18)
                out[still_c, 3] = 0
        else:
            out[is_cyan, 3] = 0
    return out


def _keep_single_largest(rgba: np.ndarray) -> np.ndarray:
    """Keep strictly the single largest connected component (cc <= 1)."""
    out = rgba.copy()
    fg = (out[:, :, 3] > 12).astype(np.uint8)
    n_lbl, lbl, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
    if n_lbl <= 2:
        return out
    best = 1 + int(np.argmax([stats[i, cv2.CC_STAT_AREA] for i in range(1, n_lbl)]))
    out[lbl != best, 3] = 0
    return out


def _save_prop_asset(rgba: np.ndarray, out_stem: Path) -> None:
    cropped, _ = tight_crop(rgba, pad=4)
    cropped = apply_edge_color_bleed(cropped, radius=6, fringe_clean=True)
    im = Image.fromarray(cropped, mode="RGBA")
    png_path = out_stem.with_suffix(".png")
    webp_path = out_stem.with_suffix(".webp")
    im.save(png_path, optimize=True)
    im.save(webp_path, format="WEBP", quality=92, alpha_quality=96, method=6)
    print(f"Saved prop: {png_path.name} ({im.size[0]}x{im.size[1]}, png={png_path.stat().st_size // 1024}KB, webp={webp_path.stat().st_size // 1024}KB)")


def build_cel_props(media_dir: Path) -> None:
    """Generate unified cel-shaded anime props matching prop-star-crown / master_chibi_v4 quality."""
    ink = QColor(43, 29, 71)  # #2b1d47 crisp plum-violet ink
    ink_dark = QColor(53, 39, 84)

    # 1. prop-milk-tea: Starry taro boba cup + domed cream lid + sky-blue straw + golden star charm
    img, p = _new_qt_canvas(300, 380, ss=4)
    # Straw (sky-blue gradient with specular highlight & ink)
    straw_path = QPainterPath(QPointF(158, 128))
    straw_path.quadTo(QPointF(154, 72), QPointF(112, 22))
    straw_path.lineTo(QPointF(132, 16))
    straw_path.quadTo(QPointF(172, 68), QPointF(176, 128))
    straw_path.closeSubpath()
    sgrad = QLinearGradient(112, 16, 176, 128)
    sgrad.setColorAt(0.0, QColor("#bae6fd"))
    sgrad.setColorAt(0.5, QColor("#38bdf8"))
    sgrad.setColorAt(1.0, QColor("#0284c7"))
    p.setBrush(sgrad)
    p.setPen(QPen(ink, 4.2, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    p.drawPath(straw_path)
    # Straw highlight stripe
    p.setPen(QPen(QColor(255, 255, 255, 200), 3.0, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    hl_s = QPainterPath(QPointF(162, 118))
    hl_s.quadTo(QPointF(158, 72), QPointF(120, 24))
    p.drawPath(hl_s)

    # Cup body
    cup = QPainterPath(QPointF(78, 138))
    cup.lineTo(QPointF(222, 138))
    cup.lineTo(QPointF(202, 336))
    cup.quadTo(QPointF(150, 358), QPointF(98, 336))
    cup.closeSubpath()
    cgrad = QLinearGradient(78, 138, 222, 340)
    cgrad.setColorAt(0.0, QColor("#fdf4ff"))
    cgrad.setColorAt(0.28, QColor("#e9d5ff"))
    cgrad.setColorAt(0.70, QColor("#c084fc"))
    cgrad.setColorAt(1.0, QColor("#9333ea"))
    p.setBrush(cgrad)
    p.setPen(QPen(ink, 4.5, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    p.drawPath(cup)

    # Diagonal cel shadow band on right side of cup
    p.save()
    p.setClipPath(cup)
    cel_sh = QPainterPath(QPointF(172, 138))
    cel_sh.lineTo(QPointF(228, 138))
    cel_sh.lineTo(QPointF(212, 358))
    cel_sh.lineTo(QPointF(154, 358))
    cel_sh.closeSubpath()
    p.setBrush(QColor(109, 40, 217, 68))
    p.setPen(Qt.PenStyle.NoPen)
    p.drawPath(cel_sh)
    # Milk swirl wave near top
    swirl = QPainterPath(QPointF(74, 174))
    swirl.cubicTo(QPointF(110, 198), QPointF(148, 160), QPointF(182, 186))
    swirl.cubicTo(QPointF(202, 200), QPointF(218, 176), QPointF(228, 174))
    swirl.lineTo(QPointF(228, 134))
    swirl.lineTo(QPointF(74, 134))
    swirl.closeSubpath()
    p.setBrush(QColor(255, 251, 255, 215))
    p.drawPath(swirl)
    # Glossy vertical highlight pill
    p.setBrush(QColor(255, 255, 255, 150))
    p.drawRoundedRect(QRectF(95, 162, 16, 146), 8, 8)
    p.drawRoundedRect(QRectF(98, 318, 11, 14), 5.5, 5.5)
    # Boba pearls
    for bx, by, br in [(116, 318, 14), (144, 326, 15), (174, 320, 14), (130, 294, 12.5), (162, 296, 13)]:
        bgrad = QRadialGradient(bx - br * 0.3, by - br * 0.3, br * 1.3)
        bgrad.setColorAt(0.0, QColor("#7e22ce"))
        bgrad.setColorAt(0.55, QColor("#3b0764"))
        bgrad.setColorAt(1.0, QColor("#1e0536"))
        p.setBrush(bgrad)
        p.setPen(QPen(QColor(30, 5, 54), 2.0))
        p.drawEllipse(QPointF(bx, by), br, br)
        p.setBrush(QColor(255, 255, 255, 195))
        p.setPen(Qt.PenStyle.NoPen)
        p.drawEllipse(QPointF(bx - br * 0.36, by - br * 0.36), br * 0.3, br * 0.25)
    p.restore()
    # Re-stroke outer cup ink cleanly
    p.setBrush(Qt.BrushStyle.NoBrush)
    p.setPen(QPen(ink, 4.5, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    p.drawPath(cup)

    # Domed cream lid + gold rim
    dome = QPainterPath(QPointF(74, 136))
    dome.cubicTo(QPointF(80, 92), QPointF(220, 92), QPointF(226, 136))
    dome.closeSubpath()
    dgrad = QLinearGradient(74, 96, 226, 144)
    dgrad.setColorAt(0.0, QColor("#ffffff"))
    dgrad.setColorAt(0.65, QColor("#f3e8ff"))
    dgrad.setColorAt(1.0, QColor("#d8b4fe"))
    p.setBrush(dgrad)
    p.setPen(QPen(ink, 4.2))
    p.drawPath(dome)
    # Lid rim band
    rim_rect = QPainterPath()
    rim_rect.addRoundedRect(QRectF(68, 128, 164, 22), 11, 11)
    rgrad = QLinearGradient(68, 128, 232, 150)
    rgrad.setColorAt(0.0, QColor("#fef3c7"))
    rgrad.setColorAt(0.5, QColor("#f5d08a"))
    rgrad.setColorAt(1.0, QColor("#d9a154"))
    p.setBrush(rgrad)
    p.drawPath(rim_rect)

    # Front golden-crystal star emblem + sparkles
    _draw_qt_cel_star(p, 150, 232, 28, 9.5, QColor("#fef9c3"), QColor("#f59e0b"), ink, 3.2)
    _draw_qt_cel_star(p, 186, 206, 9, 3.0, QColor("#ffffff"), QColor("#fde68a"), None)
    _draw_qt_cel_star(p, 118, 254, 7.5, 2.5, QColor("#ffffff"), QColor("#e9d5ff"), None)
    p.end()
    _save_prop_asset(_qt_to_rgba(img, 300, 380), media_dir / "prop-milk-tea")

    # 2. prop-star-fish: Cel-shaded golden-amber starry dried fish
    img, p = _new_qt_canvas(360, 220, ss=4)
    body = QPainterPath(QPointF(34, 112))
    body.cubicTo(QPointF(68, 52), QPointF(186, 46), QPointF(248, 92))
    body.cubicTo(QPointF(272, 108), QPointF(296, 76), QPointF(328, 62))
    body.cubicTo(QPointF(320, 96), QPointF(314, 112), QPointF(328, 158))
    body.cubicTo(QPointF(294, 146), QPointF(272, 118), QPointF(246, 134))
    body.cubicTo(QPointF(182, 178), QPointF(70, 172), QPointF(34, 112))
    body.closeSubpath()
    fgrad = QLinearGradient(34, 54, 248, 170)
    fgrad.setColorAt(0.0, QColor("#fef9c3"))
    fgrad.setColorAt(0.35, QColor("#fcd34d"))
    fgrad.setColorAt(0.72, QColor("#f59e0b"))
    fgrad.setColorAt(1.0, QColor("#d97706"))
    p.setBrush(fgrad)
    p.setPen(QPen(ink, 4.6, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    p.drawPath(body)
    # Cel highlight & lower belly shadow clipped inside body
    p.save()
    p.setClipPath(body)
    belly = QPainterPath(QPointF(30, 132))
    belly.cubicTo(QPointF(110, 152), QPointF(210, 148), QPointF(336, 126))
    belly.lineTo(QPointF(336, 190))
    belly.lineTo(QPointF(30, 190))
    belly.closeSubpath()
    p.setBrush(QColor(180, 83, 9, 86))
    p.setPen(Qt.PenStyle.NoPen)
    p.drawPath(belly)
    p.setBrush(QColor(255, 255, 240, 145))
    p.drawEllipse(QPointF(132, 82), 54, 12)
    p.restore()
    p.setBrush(Qt.BrushStyle.NoBrush)
    p.setPen(QPen(ink, 4.6, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    p.drawPath(body)
    # Dorsal & ventral fins
    dorsal = QPainterPath(QPointF(132, 63))
    dorsal.cubicTo(QPointF(154, 34), QPointF(188, 36), QPointF(196, 67))
    p.setBrush(QColor("#fbbf24"))
    p.drawPath(dorsal)
    # Cute closed happy eye + gill arc + starry scale emblems
    eye_arc = QPainterPath(QPointF(72, 102))
    eye_arc.quadTo(QPointF(83, 92), QPointF(94, 102))
    p.setBrush(Qt.BrushStyle.NoBrush)
    p.setPen(QPen(ink, 4.0, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    p.drawPath(eye_arc)
    gill = QPainterPath(QPointF(116, 86))
    gill.quadTo(QPointF(128, 112), QPointF(115, 138))
    p.drawPath(gill)
    # Cheek blush
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(QColor(251, 113, 133, 145))
    p.drawEllipse(QPointF(82, 120), 10, 6)
    # Starry markings
    _draw_qt_cel_star(p, 166, 110, 16, 5.2, QColor("#ffffff"), QColor("#fef08a"), ink, 2.4)
    _draw_qt_cel_star(p, 208, 104, 10, 3.4, QColor("#ffffff"), QColor("#fde047"), ink, 2.0)
    _draw_qt_cel_star(p, 194, 130, 8, 2.6, QColor("#fffbeb"), QColor("#fef08a"), None)
    p.end()
    _save_prop_asset(_qt_to_rgba(img, 360, 220), media_dir / "prop-star-fish")

    # 3. prop-sleep-cap: Cel-shaded indigo starry nightcap with crescent moon & hanging crystal star
    img, p = _new_qt_canvas(340, 280, ss=4)
    # Drooping indigo cone
    cone = QPainterPath(QPointF(48, 206))
    cone.cubicTo(QPointF(68, 92), QPointF(158, 34), QPointF(248, 66))
    cone.cubicTo(QPointF(294, 82), QPointF(302, 126), QPointF(276, 152))
    cone.cubicTo(QPointF(252, 132), QPointF(236, 136), QPointF(224, 164))
    cone.cubicTo(QPointF(216, 184), QPointF(222, 198), QPointF(228, 206))
    cone.closeSubpath()
    ngrad = QLinearGradient(60, 50, 260, 210)
    ngrad.setColorAt(0.0, QColor("#6366f1"))
    ngrad.setColorAt(0.42, QColor("#3730a3"))
    ngrad.setColorAt(0.85, QColor("#25236b"))
    ngrad.setColorAt(1.0, QColor("#171546"))
    p.setBrush(ngrad)
    p.setPen(QPen(ink, 4.5, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    p.drawPath(cone)
    # Inner fold creases + highlight on cone
    p.save()
    p.setClipPath(cone)
    p.setPen(QPen(QColor(224, 231, 255, 95), 4.0, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    hl_c = QPainterPath(QPointF(78, 174))
    hl_c.cubicTo(QPointF(108, 92), QPointF(172, 54), QPointF(242, 74))
    p.drawPath(hl_c)
    p.setPen(QPen(QColor(24, 20, 62, 160), 3.6, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    fold = QPainterPath(QPointF(214, 178))
    fold.quadTo(QPointF(224, 128), QPointF(258, 110))
    p.drawPath(fold)
    p.restore()
    p.setBrush(Qt.BrushStyle.NoBrush)
    p.setPen(QPen(ink, 4.5))
    p.drawPath(cone)

    # Golden crescent moon & embroidered stars on cap
    moon_outer = QPainterPath()
    moon_outer.addEllipse(QPointF(148, 126), 24, 24)
    moon_cut = QPainterPath()
    moon_cut.addEllipse(QPointF(160, 118), 20, 20)
    moon = moon_outer.subtracted(moon_cut)
    mgrad = QLinearGradient(124, 102, 168, 150)
    mgrad.setColorAt(0.0, QColor("#fef9c3"))
    mgrad.setColorAt(1.0, QColor("#f59e0b"))
    p.setBrush(mgrad)
    p.setPen(QPen(ink, 2.6))
    p.drawPath(moon)
    _draw_qt_cel_star(p, 198, 92, 10, 3.2, QColor("#fef9c3"), QColor("#fcd34d"), None)
    _draw_qt_cel_star(p, 108, 156, 8, 2.6, QColor("#e0e7ff"), QColor("#c4b5fd"), None)

    # Fluffy scalloped white fleece brim
    brim = QPainterPath(QPointF(42, 202))
    brim.cubicTo(QPointF(32, 224), QPointF(44, 244), QPointF(72, 242))
    brim.cubicTo(QPointF(94, 248), QPointF(118, 248), QPointF(138, 242))
    brim.cubicTo(QPointF(162, 248), QPointF(188, 248), QPointF(208, 242))
    brim.cubicTo(QPointF(236, 244), QPointF(248, 224), QPointF(236, 202))
    brim.cubicTo(QPointF(210, 194), QPointF(70, 194), QPointF(42, 202))
    brim.closeSubpath()
    bgrad = QLinearGradient(42, 194, 236, 248)
    bgrad.setColorAt(0.0, QColor("#ffffff"))
    bgrad.setColorAt(0.65, QColor("#f1f5f9"))
    bgrad.setColorAt(1.0, QColor("#cbd5e1"))
    p.setBrush(bgrad)
    p.setPen(QPen(ink, 4.4))
    p.drawPath(brim)

    # Dangling gold chain & prismatic crystal 4-point star at tip
    p.setPen(QPen(QColor("#f59e0b"), 3.2, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    p.drawLine(QPointF(278, 150), QPointF(282, 186))
    _draw_qt_cel_star(p, 282, 212, 28, 9.5, QColor("#bae6fd"), QColor("#c084fc"), ink, 3.4)
    _draw_qt_cel_star(p, 282, 212, 14, 4.8, QColor("#ffffff"), QColor("#fde68a"), None)
    p.end()
    _save_prop_asset(_qt_to_rgba(img, 340, 280), media_dir / "prop-sleep-cap")

    # 4. prop-bell-bow: Cel-shaded pink-rose ribbon bow + golden bell
    img, p = _new_qt_canvas(320, 240, ss=4)
    # Ribbon tails behind wings
    for sgn in (-1.0, 1.0):
        tail = QPainterPath(QPointF(160 + sgn * 10, 96))
        tail.cubicTo(QPointF(160 + sgn * 32, 138), QPointF(160 + sgn * 56, 178), QPointF(160 + sgn * 64, 206))
        tail.lineTo(QPointF(160 + sgn * 38, 188))
        tail.lineTo(QPointF(160 + sgn * 24, 210))
        tail.cubicTo(QPointF(160 + sgn * 14, 172), QPointF(160 + sgn * 6, 134), QPointF(160, 102))
        tail.closeSubpath()
        tgrad = QLinearGradient(160, 100, 160 + sgn * 60, 208)
        tgrad.setColorAt(0.0, QColor("#e11d48"))
        tgrad.setColorAt(0.55, QColor("#f472b6"))
        tgrad.setColorAt(1.0, QColor("#fda4af"))
        p.setBrush(tgrad)
        p.setPen(QPen(ink, 4.2, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
        p.drawPath(tail)

    # Bow wings (plush folded rose-pink silk)
    for sgn in (-1.0, 1.0):
        wing = QPainterPath(QPointF(160, 74))
        wing.cubicTo(QPointF(160 + sgn * 48, 22), QPointF(160 + sgn * 126, 26), QPointF(160 + sgn * 128, 78))
        wing.cubicTo(QPointF(160 + sgn * 126, 126), QPointF(160 + sgn * 56, 126), QPointF(160, 94))
        wing.closeSubpath()
        wgrad = QLinearGradient(160, 28, 160 + sgn * 128, 124)
        wgrad.setColorAt(0.0, QColor("#fbcfe8"))
        wgrad.setColorAt(0.45, QColor("#f472b6"))
        wgrad.setColorAt(1.0, QColor("#db2777"))
        p.setBrush(wgrad)
        p.setPen(QPen(ink, 4.4))
        p.drawPath(wing)
        # Inner pleat lines & highlight
        p.setPen(QPen(ink, 3.0, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        p.drawLine(QPointF(160 + sgn * 22, 80), QPointF(160 + sgn * 76, 66))
        p.drawLine(QPointF(160 + sgn * 22, 86), QPointF(160 + sgn * 74, 96))
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(QColor(255, 255, 255, 130))
        p.drawEllipse(QPointF(160 + sgn * 76, 52), 20, 7)

    # Center knot
    knot = QPainterPath()
    knot.addRoundedRect(QRectF(140, 62, 40, 42), 14, 14)
    kgrad = QLinearGradient(140, 62, 180, 104)
    kgrad.setColorAt(0.0, QColor("#fbcfe8"))
    kgrad.setColorAt(1.0, QColor("#ec4899"))
    p.setBrush(kgrad)
    p.setPen(QPen(ink, 4.4))
    p.drawPath(knot)

    # Golden bell hanging from knot
    p.setBrush(QColor("#facc15"))
    p.setPen(QPen(ink, 3.2))
    p.drawEllipse(QPointF(160, 112), 10, 10)
    bell = QPainterPath()
    bell.addEllipse(QPointF(160, 152), 36, 35)
    bgrad = QRadialGradient(148, 138, 46)
    bgrad.setColorAt(0.0, QColor("#fef9c3"))
    bgrad.setColorAt(0.45, QColor("#facc15"))
    bgrad.setColorAt(0.82, QColor("#eab308"))
    bgrad.setColorAt(1.0, QColor("#b45309"))
    p.setBrush(bgrad)
    p.setPen(QPen(ink, 4.4))
    p.drawPath(bell)
    # Bell equatorial groove & keyhole slit
    p.setPen(QPen(ink, 3.2, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    groove = QPainterPath(QPointF(126, 154))
    groove.quadTo(QPointF(160, 166), QPointF(194, 154))
    p.drawPath(groove)
    p.setBrush(ink)
    p.setPen(Qt.PenStyle.NoPen)
    p.drawEllipse(QPointF(160, 170), 6.5, 6.5)
    p.drawRoundedRect(QRectF(157, 170, 6, 13), 3, 3)
    p.setBrush(QColor(255, 255, 255, 195))
    p.drawEllipse(QPointF(146, 136), 10, 6)
    p.end()
    _save_prop_asset(_qt_to_rgba(img, 320, 240), media_dir / "prop-bell-bow")

    # 5. prop-star-hairpins: Twin prismatic crystal star hairpins w/ ribbons (cleanly split L/R halves)
    img, p = _new_qt_canvas(360, 200, ss=4)
    for cx, sgn, col_a, col_b, rib_a, rib_b in [
        (90, -1, QColor("#e0f2fe"), QColor("#a855f7"), QColor("#818cf8"), QColor("#f472b6")),
        (270, 1, QColor("#fef3c7"), QColor("#ec4899"), QColor("#38bdf8"), QColor("#c084fc")),
    ]:
        # Trailing silk ribbons
        for rx_off, rcol in [(-16, rib_a), (14, rib_b)]:
            rp = QPainterPath(QPointF(cx, 78))
            rp.quadTo(QPointF(cx + rx_off * 1.4, 128), QPointF(cx + rx_off * 1.1, 174))
            rp.lineTo(QPointF(cx + rx_off * 0.4, 166))
            rp.quadTo(QPointF(cx + rx_off * 0.6, 124), QPointF(cx, 84))
            rp.closeSubpath()
            p.setBrush(rcol)
            p.setPen(QPen(ink, 3.4, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
            p.drawPath(rp)
        # Gold bezel frame + faceted crystal 4-point star
        _draw_qt_cel_star(p, cx, 78, 56, 20, QColor("#fef3c7"), QColor("#d9a154"), ink, 4.2, rot_rad=sgn * 0.14)
        _draw_qt_cel_star(p, cx, 78, 44, 15, col_a, col_b, ink, 2.8, rot_rad=sgn * 0.14)
        # Facet cross lines & gem highlight
        p.save()
        p.translate(cx, 78)
        p.rotate(math.degrees(sgn * 0.14))
        p.setPen(QPen(QColor(255, 255, 255, 190), 2.2, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        p.drawLine(QPointF(0, -38), QPointF(0, 38))
        p.drawLine(QPointF(-38, 0), QPointF(38, 0))
        p.setBrush(QColor(255, 255, 255, 220))
        p.setPen(Qt.PenStyle.NoPen)
        p.drawEllipse(QPointF(-10, -12), 6, 4)
        p.restore()
        # Small companion star
        _draw_qt_cel_star(p, cx + sgn * 36, 114, 18, 6.2, QColor("#ffffff"), col_a, ink, 2.8, rot_rad=-sgn * 0.12)
    p.end()
    _save_prop_asset(_qt_to_rgba(img, 360, 200), media_dir / "prop-star-hairpins")

    # 6. prop-bug-beetle: Cel-shaded cute red code bug for bugSwat
    img, p = _new_qt_canvas(280, 260, ss=4)
    # 6 cute tucked beetle legs
    p.setPen(QPen(ink, 6.5, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    p.setBrush(Qt.BrushStyle.NoBrush)
    for sgn in (-1.0, 1.0):
        for ly, dy in [(116, -18), (146, 4), (176, 26)]:
            leg = QPainterPath(QPointF(140 + sgn * 52, ly))
            leg.quadTo(QPointF(140 + sgn * 92, ly + dy * 0.5), QPointF(140 + sgn * 98, ly + dy))
            p.drawPath(leg)
    # Antennae (reset brush each iteration so second antenna doesn't fill pink)
    for sgn in (-1.0, 1.0):
        ant = QPainterPath(QPointF(140 + sgn * 18, 72))
        ant.quadTo(QPointF(140 + sgn * 36, 36), QPointF(140 + sgn * 50, 42))
        p.setBrush(Qt.BrushStyle.NoBrush)
        p.setPen(QPen(ink, 4.2, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        p.drawPath(ant)
        p.setBrush(QColor("#fb7185"))
        p.setPen(QPen(ink, 3.0))
        p.drawEllipse(QPointF(140 + sgn * 50, 42), 6.5, 6.5)

    # Dark indigo head shield
    head_p = QPainterPath()
    head_p.addEllipse(QPointF(140, 86), 44, 30)
    p.setBrush(QColor("#312e81"))
    p.setPen(QPen(ink, 4.4))
    p.drawPath(head_p)
    # Cute big anime bug eyes
    for sgn in (-1.0, 1.0):
        p.setBrush(QColor("#ffffff"))
        p.setPen(QPen(ink, 3.0))
        p.drawEllipse(QPointF(140 + sgn * 20, 76), 11, 12)
        p.setBrush(ink)
        p.drawEllipse(QPointF(140 + sgn * 19, 75), 5.5, 6.5)
        p.setBrush(QColor("#ffffff"))
        p.setPen(Qt.PenStyle.NoPen)
        p.drawEllipse(QPointF(140 + sgn * 17, 72), 2.5, 2.5)

    # Round glossy crimson-coral carapace
    shell = QPainterPath()
    shell.addEllipse(QPointF(140, 152), 70, 68)
    shgrad = QRadialGradient(118, 126, 98)
    shgrad.setColorAt(0.0, QColor("#fda4af"))
    shgrad.setColorAt(0.32, QColor("#f43f5e"))
    shgrad.setColorAt(0.78, QColor("#e11d48"))
    shgrad.setColorAt(1.0, QColor("#9f1239"))
    p.setBrush(shgrad)
    p.setPen(QPen(ink, 4.6))
    p.drawPath(shell)
    # Center wing split line + glossy highlight + cute dark spots
    p.setPen(QPen(ink, 3.6, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    p.drawLine(QPointF(140, 86), QPointF(140, 219))
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(ink)
    for sx, sy, sr in [(106, 134, 13), (174, 134, 13), (112, 178, 10.5), (168, 178, 10.5)]:
        p.drawEllipse(QPointF(sx, sy), sr, sr)
    p.setBrush(QColor(255, 255, 255, 175))
    p.drawEllipse(QPointF(114, 114), 16, 8)
    p.end()
    _save_prop_asset(_qt_to_rgba(img, 280, 260), media_dir / "prop-bug-beetle")



def load_aligned_bgr(scratch: Path, name: str, prefix: str = "master_") -> np.ndarray:
    candidates = [
        scratch / f"{prefix}{name}_aligned.png",
        scratch / f"{prefix}{name}.png",
    ]
    for p in candidates:
        if p.exists():
            img = cv2.imread(str(p), cv2.IMREAD_COLOR)
            if img is not None:
                if img.shape[:2] != (H, W):
                    img = cv2.resize(img, (W, H), interpolation=cv2.INTER_LANCZOS4)
                return img
    raise FileNotFoundError(f"Missing master image for state '{name}' ({prefix}) in {scratch}")


def _strip_chair_from_ahoge_1k(rgba: np.ndarray) -> np.ndarray:
    """Keep ONLY the lavender ahoge curl + tight dark-violet ink outline; strip horizontal chair rim."""
    out = rgba.copy()
    h, w = out.shape[:2]
    rgb = out[:, :, :3].astype(np.float32)
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    hsv = cv2.cvtColor(out[:, :, :3], cv2.COLOR_RGB2HSV)
    alpha = out[:, :, 3].astype(np.float32)
    is_lav = (
        (alpha > 24)
        & (b > 118.0)
        & ((b - g) > 15.0)
        & ((b - r) > 4.0)
        & (hsv[:, :, 1] >= 36)
        & (hsv[:, :, 0] >= 105)
        & (hsv[:, :, 0] <= 155)
    ).astype(np.uint8)
    num, labels, stats, _ = cv2.connectedComponentsWithStats(is_lav, connectivity=8)
    hair_core = np.zeros((h, w), dtype=np.uint8)
    for i in range(1, num):
        if stats[i, cv2.CC_STAT_AREA] >= 25:
            hair_core[labels == i] = 1
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    hair_plus_outline = cv2.dilate(hair_core, kernel) > 0
    is_cream_chair = (r > 185.0) & (g > 170.0) & ((r - b) > -6.0) & (hsv[:, :, 1] < 55) & (hair_core == 0)
    keep_f = cv2.GaussianBlur((hair_plus_outline & (~is_cream_chair)).astype(np.float32), (3, 3), 0.65)
    keep_f = np.maximum(keep_f, hair_core.astype(np.float32))
    out[:, :, 3] = np.clip(alpha * keep_f, 0, 255).astype(np.uint8)
    return out


def poly_mask(pts: List[Tuple[int, int]], feather: float = 8.0) -> np.ndarray:
    m = np.zeros((H, W), dtype=np.float32)
    arr = np.array(pts, dtype=np.int32)
    cv2.fillPoly(m, [arr], 1.0)
    if feather > 0:
        k = int(max(3, round(feather * 2 + 1)) | 1)
        m = cv2.GaussianBlur(m, (k, k), feather * 0.5)
    return np.clip(m, 0.0, 1.0)


def ellipse_mask(cx: float, cy: float, rx: float, ry: float, feather: float = 4.0) -> np.ndarray:
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    d = np.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2)
    if feather <= 0:
        return (d <= 1.0).astype(np.float32)
    w_norm = feather / max(1.0, min(rx, ry))
    return np.clip((1.0 + w_norm * 0.5 - d) / w_norm, 0.0, 1.0)


def extract_foreground_rgba(
    bgr: np.ndarray,
    interior_boxes: Optional[List[Tuple[int, int, int, int]]] = None,
    forced_hole_polys: Optional[List[List[Tuple[int, int]]]] = None,
    protect_polys: Optional[List[List[Tuple[int, int]]]] = None,
) -> np.ndarray:
    """
    Border-connected + verified pocket white background matte extraction
    with soft anti-aliased boundary and #FFFFFF color decontamination.
    Preserves all interior white clothes, sclera, socks, chair stripes, and keycaps,
    while cleanly clearing true studio background gaps (e.g., between legs & chair casters).
    """
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    is_bg_cand = (
        (bgr[:, :, 0] > 238)
        & (bgr[:, :, 1] > 238)
        & (bgr[:, :, 2] > 238)
        & (hsv[:, :, 1] < 20)
    ).astype(np.uint8)

    ff_mask = np.zeros((H + 2, W + 2), dtype=np.uint8)
    work = is_bg_cand.copy()
    for sx, sy in [(0, 0), (W - 1, 0), (0, H - 1), (W - 1, H - 1)]:
        if work[sy, sx] == 1:
            cv2.floodFill(work, ff_mask, (sx, sy), 2)
    for x in range(0, W, 12):
        if work[0, x] == 1:
            cv2.floodFill(work, ff_mask, (x, 0), 2)
        if work[H - 1, x] == 1:
            cv2.floodFill(work, ff_mask, (x, H - 1), 2)
    for y in range(0, H, 12):
        if work[y, 0] == 1:
            cv2.floodFill(work, ff_mask, (0, y), 2)
        if work[y, W - 1] == 1:
            cv2.floodFill(work, ff_mask, (W - 1, y), 2)

    bg_mask = work == 2

    interior_keep = np.zeros((H, W), dtype=bool)
    boxes = interior_boxes or [
        (365, 115, 658, 650),
        (40, 824, 985, 1005),
        (285, 465, 735, 818),
    ]
    for x0, y0, x1, y1 in boxes:
        interior_keep[y0:y1, x0:x1] = True

    if protect_polys:
        for pts in protect_polys:
            interior_keep |= poly_mask(pts, feather=0.0) > 0.5

    forced_holes = np.zeros((H, W), dtype=bool)
    if forced_hole_polys:
        for pts in forced_hole_polys:
            forced_holes |= poly_mask(pts, feather=0.0) > 0.5

    n_lbl, lbl, stats, _ = cv2.connectedComponentsWithStats(is_bg_cand, connectivity=4)
    for idx in range(1, n_lbl):
        area = stats[idx, cv2.CC_STAT_AREA]
        if area < 24:
            continue
        comp_mask = lbl == idx
        if np.any(bg_mask & comp_mask):
            continue
        in_forced_hole = np.mean(forced_holes[comp_mask]) > 0.35
        if not in_forced_hole and np.mean(interior_keep[comp_mask]) > 0.35:
            continue
        px = bgr[comp_mask]
        if np.mean(np.min(px, axis=1) >= 249) >= 0.06:
            bg_mask |= comp_mask

    fg_hard = (~bg_mask).astype(np.float32)

    k3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    fg_erode = cv2.erode(fg_hard, k3, iterations=1)
    fg_dilate = cv2.dilate(fg_hard, k3, iterations=1)
    band = (fg_dilate > 0.5) & (fg_erode < 0.5)

    min_c = np.min(bgr.astype(np.float32), axis=2)
    alpha = fg_hard.copy()
    edge_alpha = np.clip((255.0 - min_c) / 48.0, 0.0, 1.0)
    alpha[band] = np.maximum(alpha[band] * 0.25, edge_alpha[band])
    alpha[bg_mask & (~band)] = 0.0
    alpha = cv2.GaussianBlur(alpha, (3, 3), 0.65)
    alpha[bg_mask & (~band)] = 0.0
    alpha[fg_erode > 0.99] = 1.0

    bgr_f = bgr.astype(np.float32)
    a_safe = np.maximum(alpha[:, :, None], 0.08)
    decontam = np.clip((bgr_f - (1.0 - alpha[:, :, None]) * 255.0) / a_safe, 0.0, 255.0)
    semi = (alpha > 0.01) & (alpha < 0.96)
    out_bgr = bgr_f.copy()
    out_bgr[semi] = decontam[semi]

    return np.dstack([
        out_bgr[:, :, 2],
        out_bgr[:, :, 1],
        out_bgr[:, :, 0],
        np.clip(alpha * 255.0, 0.0, 255.0),
    ]).astype(np.uint8)


def extract_eye_parts_generic(
    idle_rgba: np.ndarray,
    specs: List[Tuple[str, float, float, float, float, Tuple[int, int, int, int]]],
    lids_poly: List[Tuple[int, int]],
    oval_rx_scale: float = 1.48,
    oval_ry_scale: float = 0.78,
) -> Dict[str, np.ndarray]:
    """
    Decompose left and right heterochromia irises + clean shaded sclera behind them
    while preserving crisp upper lashes and bangs inside `eye_lids_mask`.
    """
    rgb = idle_rgba[:, :, :3]
    hsv = cv2.cvtColor(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), cv2.COLOR_BGR2HSV)
    head_with_sclera = idle_rgba.copy()
    sclera_holes = np.zeros((H, W), dtype=np.float32)
    irises = {}

    for side, cx, cy, rx, ry, (wx0, wy0, wx1, wy1) in specs:
        iris_layer = np.zeros((H, W, 4), dtype=np.uint8)
        yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
        dist = np.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2)
        iris_alpha = np.clip((1.06 - dist) / 0.14, 0.0, 1.0)
        lash_cut = (yy < cy - ry * 0.45) & (hsv[:, :, 2] < 80)
        iris_alpha[lash_cut] = 0.0

        iris_rgb = rgb.copy()
        top_anchor_y = int(round(cy - ry * 0.36))
        for dy in range(1, 6):
            y_dst = max(0, top_anchor_y - dy)
            y_src = min(H - 1, top_anchor_y + 1)
            for x in range(max(0, int(cx - rx)), min(W, int(cx + rx + 1))):
                if abs(x - cx) < rx * 0.86:
                    iris_rgb[y_dst, x] = iris_rgb[y_src, x]
                    d_ext = np.sqrt(((x - cx) / rx) ** 2 + ((y_dst - (cy - 1.5)) / ry) ** 2)
                    iris_alpha[y_dst, x] = max(
                        iris_alpha[y_dst, x],
                        float(np.clip((1.05 - d_ext) / 0.14, 0.0, 1.0)),
                    )

        iris_layer[:, :, :3] = iris_rgb
        iris_layer[:, :, 3] = np.clip(iris_alpha * 255.0, 0.0, 255.0).astype(np.uint8)
        irises[f"eye_iris_{side}"] = iris_layer

        roi_hsv = hsv[wy0:wy1, wx0:wx1]
        roi_rgb = rgb[wy0:wy1, wx0:wx1]
        ry_grid, rx_grid = np.mgrid[wy0:wy1, wx0:wx1].astype(np.float32)
        eye_oval = (
            np.sqrt(((rx_grid - cx) / (rx * oval_rx_scale)) ** 2 + ((ry_grid - (cy + 0.5)) / (ry * oval_ry_scale)) ** 2)
            <= 1.0
        )
        not_lash_or_hair = (roi_hsv[:, :, 2] > 76) & (
            ~(roi_rgb[:, :, 2].astype(int) - roi_rgb[:, :, 0].astype(int) > 12)
        )
        iris_replace = eye_oval & not_lash_or_hair & (
            np.sqrt(((rx_grid - cx) / (rx * 1.08)) ** 2 + ((ry_grid - cy) / (ry * 1.02)) ** 2) <= 1.0
        )
        for y in range(wy0, wy1):
            t_y = np.clip((y - (cy - ry * 0.72)) / (ry * 1.44), 0.0, 1.0)
            scl_r = int(round(226 + 28 * t_y))
            scl_g = int(round(218 + 35 * t_y))
            scl_b = int(round(232 + 22 * t_y))
            for x in range(wx0, wx1):
                if iris_replace[y - wy0, x - wx0]:
                    head_with_sclera[y, x, 0] = scl_r
                    head_with_sclera[y, x, 1] = scl_g
                    head_with_sclera[y, x, 2] = scl_b

        win = np.zeros((H, W), dtype=np.float32)
        win[wy0:wy1, wx0:wx1] = (eye_oval & not_lash_or_hair).astype(np.float32)
        win = cv2.erode(win, np.ones((2, 2), np.uint8), iterations=1)
        win = cv2.GaussianBlur(win, (3, 3), 0.65)
        sclera_holes = np.maximum(sclera_holes, win)

    lids_ring = poly_mask(lids_poly, feather=5.0)
    eye_lids_mask = head_with_sclera.copy()
    lids_alpha = (eye_lids_mask[:, :, 3].astype(np.float32) / 255.0) * lids_ring * (1.0 - sclera_holes)
    eye_lids_mask[:, :, 3] = np.clip(lids_alpha * 255.0, 0.0, 255.0).astype(np.uint8)

    return {
        "head_with_sclera": head_with_sclera,
        "eye_iris_L": irises["eye_iris_L"],
        "eye_iris_R": irises["eye_iris_R"],
        "eye_lids_mask": eye_lids_mask,
    }


def extract_chair_layers(scratch: Path) -> Tuple[Dict[str, np.ndarray], np.ndarray]:
    """
    Extract 20 cleanly separated Live2D ArtMesh layers from the 3/4 left-facing
    seated cat-girl + starry esports gaming chair master illustrations.
    """
    idle_bgr = load_aligned_bgr(scratch, "idle", prefix="master_chair_")
    lt_bgr = load_aligned_bgr(scratch, "left_tap", prefix="master_chair_")
    rt_bgr = load_aligned_bgr(scratch, "right_tap", prefix="master_chair_")
    bh_bgr = load_aligned_bgr(scratch, "both_happy", prefix="master_chair_")
    bl_bgr = load_aligned_bgr(scratch, "blink", prefix="master_chair_")

    # Protect legitimate interior white parts (eyes, bodice, skirt, leg warmers, chair white leather, keyboard)
    chair_protect = [
        [(430, 185), (565, 185), (565, 250), (430, 250)],  # face / sclera
        [(440, 270), (575, 270), (610, 560), (370, 560)],  # bodice / sleeves / cuffs / skirt
        [(96, 496), (242, 482), (388, 512), (388, 558), (256, 566), (96, 530)],  # keyboard + desk surface
        [(280, 695), (545, 695), (545, 895), (280, 895)],  # white leg warmers
        [(630, 155), (860, 155), (860, 685), (545, 685)],  # gaming chair white headrest & stripes
    ]
    # Explicitly clear background pockets enclosed between legs, desk stand frame, armrest, hair/waist, and chair casters
    chair_holes = [
        [(165, 558), (280, 558), (285, 920), (145, 955)],  # behind/around desk stand post
        [(362, 705), (455, 705), (465, 892), (350, 892)],  # gap between calves
        [(545, 685), (675, 685), (675, 825), (530, 825)],  # under seat beside right coat tail
        [(475, 800), (835, 800), (835, 965), (475, 965)],  # gaps between 5-star caster legs
        [(622, 518), (795, 518), (795, 622), (622, 622)],  # enclosed gap under pink armrest & chair strut beside coat tail
        [(315, 395), (412, 395), (412, 540), (315, 540)],  # enclosed gaps between left hair curls, sleeve & waist
        [(265, 458), (402, 458), (402, 514), (265, 492)],  # white wedge right of slanted keyboard top
    ]
    boxes = [(390, 175, 845, 685), (120, 470, 400, 560), (280, 695, 545, 895)]

    idle_rgba = extract_foreground_rgba(idle_bgr, boxes, chair_holes, chair_protect)
    lt_rgba = extract_foreground_rgba(lt_bgr, boxes, chair_holes, chair_protect)
    rt_rgba = extract_foreground_rgba(rt_bgr, boxes, chair_holes, chair_protect)
    bh_rgba = extract_foreground_rgba(bh_bgr, boxes, chair_holes, chair_protect)
    bl_rgba = extract_foreground_rgba(bl_bgr, boxes, chair_holes, chair_protect)

    # Restore clean torso waist/skirt behind the idle hovering near hand from right_tap (where near hand moved left!)
    clean_base = idle_rgba.copy()
    waist_restore = poly_mask([(424, 424), (532, 424), (532, 520), (424, 520)], feather=4.0)
    w_a = waist_restore[:, :, None]
    clean_base = np.clip(
        clean_base.astype(np.float32) * (1.0 - w_a) + rt_rgba.astype(np.float32) * w_a,
        0,
        255,
    ).astype(np.uint8)

    # 1. Chair Back (starry backrest + pillow + bolsters behind hair; cleanly inpainted behind hair contour!)
    m_chair_top = poly_mask([
        (586, 66), (898, 66), (898, 565), (765, 565), (725, 440), (620, 320), (586, 180),
    ], feather=5.0)
    # Interior region of backrest overlapped by lavender-pink back hair strands
    hair_on_chair = (
        poly_mask([(592, 145), (788, 145), (812, 470), (770, 558), (620, 480)], feather=1.0) > 0.45
    ) & (clean_base[:, :, 3] > 30)
    b_cb, g_cb, r_cb = (
        clean_base[:, :, 2].astype(int),
        clean_base[:, :, 1].astype(int),
        clean_base[:, :, 0].astype(int),
    )
    # Back hair is bright lavender/pink/periwinkle (high brightness + pink/blue tint), while chair back is deep navy
    is_lavender_hair_on_chair = hair_on_chair & (
        ((b_cb > 155) & (r_cb > 135)) | ((r_cb > 175) & (b_cb > 180) & ((r_cb - g_cb) > 8))
    )
    chair_inpaint_mask = cv2.dilate(is_lavender_hair_on_chair.astype(np.uint8) * 255, np.ones((9, 9), np.uint8))
    # Never alter crisp white leather headrest/stripe right side
    chair_inpaint_mask &= (poly_mask([(600, 120), (785, 120), (806, 550), (630, 520)], feather=0.0) > 0.5).astype(np.uint8) * 255

    chair_back_rgba = clean_base.copy()
    cb_bgr = cv2.cvtColor(chair_back_rgba[:, :, :3], cv2.COLOR_RGB2BGR)
    cb_inpainted = cv2.inpaint(cb_bgr, chair_inpaint_mask, 16, cv2.INPAINT_TELEA)
    chair_back_rgba[:, :, :3] = cv2.cvtColor(cb_inpainted, cv2.COLOR_BGR2RGB)
    chair_back_rgba[:, :, 3] = np.clip(chair_back_rgba[:, :, 3].astype(np.float32) * m_chair_top, 0, 255).astype(np.uint8)

    # 2. Fluffy Tail (viewer-right curling out from behind chair, cleanly excluding armrest mount)
    m_tail = poly_mask([
        (742, 588), (945, 588), (945, 845), (742, 845),
    ], feather=4.0) * (1.0 - poly_mask([(695, 465), (788, 465), (782, 646), (695, 646)], feather=3.5))
    tail_rgba = clean_base.copy()
    tail_rgba[:, :, 3] = np.clip(tail_rgba[:, :, 3].astype(np.float32) * m_tail, 0, 255).astype(np.uint8)

    # 3. Back Hair (flowing periwinkle-pink curls framing back & sides without hard top cut)
    m_hair_back_zone = poly_mask([
        (292, 185), (425, 168), (575, 168), (795, 225), (822, 575), (675, 595), (615, 450),
        (430, 445), (370, 585), (275, 585), (292, 320),
    ], feather=8.0)
    m_hb_cut_center = poly_mask([
        (415, 155), (570, 155), (612, 345), (620, 455), (395, 455), (402, 345),
    ], feather=8.0)
    m_hb_cut_armrest = poly_mask([(620, 468), (828, 468), (828, 600), (620, 600)], feather=4.0)
    m_hb_cut_kb = poly_mask([(110, 474), (392, 474), (392, 566), (110, 566)], feather=3.0)
    r_hl = clean_base[:, :, 0].astype(np.float32)
    b_hl = clean_base[:, :, 2].astype(np.float32)
    is_hair_tone = (b_hl > 115) & ((r_hl > 105) | (b_hl - r_hl < 65))
    hair_tone_soft = cv2.GaussianBlur(
        cv2.dilate(is_hair_tone.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(np.float32),
        (5, 5),
        1.0,
    )
    m_hair_back = (
        m_hair_back_zone
        * (1.0 - m_hb_cut_center)
        * (1.0 - m_hb_cut_armrest)
        * (1.0 - m_hb_cut_kb)
        * hair_tone_soft
    )
    hair_back_rgba = clean_base.copy()
    hair_back_rgba[:, :, 3] = np.clip(hair_back_rgba[:, :, 3].astype(np.float32) * m_hair_back, 0, 255).astype(np.uint8)

    # 4. Seated Torso + Skirt + Legs + Chair Base + Armrest + Coat Tails
    m_torso_cut_back = poly_mask([(605, 65), (900, 65), (900, 474), (725, 465), (618, 320)], feather=5.0)
    m_torso_cut_tail = cv2.GaussianBlur(cv2.erode((m_tail > 0.5).astype(np.float32), np.ones((7, 7), np.uint8)), (5, 5), 1.2)
    m_torso_cut_head = poly_mask([(400, 35), (602, 35), (585, 252), (512, 266), (432, 252), (400, 190)], feather=6.0)
    m_torso_cut_kb = poly_mask([(85, 474), (392, 474), (392, 560), (260, 562), (242, 1012), (85, 1012)], feather=4.0)
    m_torso_cut_arm_l = poly_mask([(215, 420), (350, 420), (350, 492), (215, 492)], feather=4.0)
    m_torso = (
        (1.0 - m_torso_cut_back)
        * (1.0 - m_torso_cut_tail)
        * (1.0 - m_torso_cut_head)
        * (1.0 - m_torso_cut_kb)
        * (1.0 - m_torso_cut_arm_l)
    )
    torso_rgba = clean_base.copy()
    torso_rgba[:, :, 3] = np.clip(torso_rgba[:, :, 3].astype(np.float32) * m_torso, 0, 255).astype(np.uint8)

    # 5. Head Base + Heterochromia Irises (measured directly on landmark_debug.png)
    eye_specs = [
        ("L", 475.5, 214.5, 10.2, 10.4, (455, 198, 494, 230)),
        ("R", 531.0, 211.8, 11.4, 11.4, (510, 195, 552, 230)),
    ]
    eye_parts = extract_eye_parts_generic(
        clean_base,
        eye_specs,
        lids_poly=[(434, 184), (566, 184), (566, 244), (434, 244)],
        oval_rx_scale=1.55,
        oval_ry_scale=0.84,
    )
    head_src = eye_parts["head_with_sclera"]
    m_head = poly_mask([
        (388, 56), (620, 56), (620, 232), (558, 266), (510, 272), (460, 262), (388, 224),
    ], feather=6.0)
    m_ears_cut = poly_mask([(396, 56), (484, 56), (464, 134), (402, 134)], feather=5.0)
    m_ears_cut = np.maximum(m_ears_cut, poly_mask([(514, 36), (596, 36), (582, 130), (522, 136)], feather=5.0))
    m_ears_cut = np.maximum(m_ears_cut, poly_mask([(466, 32), (534, 32), (526, 98), (470, 98)], feather=4.0))
    head_base_rgba = head_src.copy()
    head_base_rgba[:, :, 3] = np.clip(
        head_base_rgba[:, :, 3].astype(np.float32) * m_head * (1.0 - m_ears_cut),
        0,
        255,
    ).astype(np.uint8)

    # 6. Ears & Ahoge
    m_ahoge = poly_mask([(466, 32), (536, 32), (532, 108), (466, 108)], feather=4.0)
    m_ear_l = poly_mask([(396, 56), (485, 56), (472, 148), (396, 148)], feather=4.0)
    # Stop ear_right cleanly above the 4-point star hairpin center at y=162
    m_ear_r = poly_mask([(512, 36), (596, 36), (586, 134), (512, 144)], feather=4.0)

    ahoge_rgba = clean_base.copy()
    ahoge_rgba[:, :, 3] = np.clip(ahoge_rgba[:, :, 3].astype(np.float32) * m_ahoge, 0, 255).astype(np.uint8)
    ear_l_rgba = clean_base.copy()
    ear_l_rgba[:, :, 3] = np.clip(ear_l_rgba[:, :, 3].astype(np.float32) * m_ear_l, 0, 255).astype(np.uint8)
    ear_r_rgba = clean_base.copy()
    ear_r_rgba[:, :, 3] = np.clip(ear_r_rgba[:, :, 3].astype(np.float32) * m_ear_r, 0, 255).astype(np.uint8)

    # 7. Front Shoulder Hair Locks (strictly chroma-filtered to avoid lifting skin/collar)
    r_c = clean_base[:, :, 0].astype(np.float32)
    g_c = clean_base[:, :, 1].astype(np.float32)
    b_c = clean_base[:, :, 2].astype(np.float32)
    a_c = clean_base[:, :, 3] > 20
    is_warm_skin = (r_c - b_c > 14.0) & (r_c > 155.0)
    is_navy_cloth = (np.maximum(np.maximum(r_c, g_c), b_c) < 100.0) & (b_c - r_c < 42.0)
    is_hair_front = a_c & (~is_warm_skin) & (~is_navy_cloth)
    hair_front_soft = cv2.GaussianBlur(
        cv2.dilate(is_hair_front.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(np.float32),
        (3, 3),
        0.7,
    )
    m_lock_l = np.clip(poly_mask([(386, 222), (456, 222), (446, 385), (380, 412)], feather=4.0) * hair_front_soft, 0.0, 1.0)
    m_lock_r = np.clip(poly_mask([(540, 220), (618, 220), (622, 415), (552, 390)], feather=4.0) * hair_front_soft, 0.0, 1.0)
    lock_l_rgba = clean_base.copy()
    lock_l_rgba[:, :, 3] = np.clip(lock_l_rgba[:, :, 3].astype(np.float32) * m_lock_l, 0, 255).astype(np.uint8)
    lock_r_rgba = clean_base.copy()
    lock_r_rgba[:, :, 3] = np.clip(lock_r_rgba[:, :, 3].astype(np.float32) * m_lock_r, 0, 255).astype(np.uint8)

    # 8. Blink & Happy Expression Patches (strictly interior face so bangs outline is preserved)
    m_blink = poly_mask([(446, 198), (558, 196), (558, 232), (446, 232)], feather=5.0)
    eyes_blink_rgba = bl_rgba.copy()
    eyes_blink_rgba[:, :, 3] = np.clip(eyes_blink_rgba[:, :, 3].astype(np.float32) * m_blink, 0, 255).astype(np.uint8)

    m_happy = poly_mask([(446, 196), (562, 194), (562, 260), (446, 260)], feather=6.0)
    face_happy_rgba = bh_rgba.copy()
    face_happy_rgba[:, :, 3] = np.clip(face_happy_rgba[:, :, 3].astype(np.float32) * m_happy, 0, 255).astype(np.uint8)

    # 9. Foreground Keyboard + Desk Stand (tilted top contour strictly excludes idle hovering far fingers!)
    m_kb = poly_mask([
        (128, 483), (255, 486), (392, 508), (392, 560), (262, 562), (242, 1012), (85, 1012), (85, 495),
    ], feather=2.0)
    keyboard_fg = clean_base.copy()
    keyboard_fg[:, :, 3] = np.clip(keyboard_fg[:, :, 3].astype(np.float32) * m_kb, 0, 255).astype(np.uint8)

    # 10. Left (far) & Right (near) Arm/Hand Overlays (isolated & seam-free!)
    m_arm_l_idle = poly_mask([(218, 412), (376, 412), (376, 488), (218, 488)], feather=4.5)
    m_arm_l_tap = poly_mask([(172, 410), (376, 410), (376, 536), (172, 536)], feather=4.5)
    arm_left_idle = idle_rgba.copy()
    arm_left_idle[:, :, 3] = np.clip(arm_left_idle[:, :, 3].astype(np.float32) * m_arm_l_idle, 0, 255).astype(np.uint8)
    arm_left_tap = lt_rgba.copy()
    arm_left_tap[:, :, 3] = np.clip(arm_left_tap[:, :, 3].astype(np.float32) * m_arm_l_tap, 0, 255).astype(np.uint8)

    # Near arm + hand: feathered organically below upper-elbow cuff (y >= 422), keeping chest & far hand clean!
    m_arm_r_idle = poly_mask([(396, 422), (585, 422), (610, 538), (396, 538)], feather=8.0)
    m_arm_r_tap_body = poly_mask([(310, 422), (595, 422), (610, 542), (310, 542)], feather=8.0)
    m_arm_r_glow = poly_mask([(268, 484), (382, 484), (382, 546), (268, 546)], feather=6.0)
    diff_rt = np.mean(np.abs(rt_rgba[:, :, :3].astype(np.float32) - idle_rgba[:, :, :3].astype(np.float32)), axis=2)
    changed_rt = (diff_rt > 24.0) & (m_arm_r_tap_body > 0.35)
    m_arm_r_tap = np.clip(np.maximum(m_arm_r_glow, np.maximum(m_arm_r_idle * 0.92, changed_rt.astype(np.float32))), 0.0, 1.0)
    m_arm_r_tap = cv2.GaussianBlur(m_arm_r_tap, (7, 7), 1.4) * poly_mask([(262, 416), (612, 416), (612, 548), (262, 548)], feather=7.0)

    arm_right_idle = idle_rgba.copy()
    arm_right_idle[:, :, 3] = np.clip(arm_right_idle[:, :, 3].astype(np.float32) * m_arm_r_idle, 0, 255).astype(np.uint8)
    arm_right_tap = rt_rgba.copy()
    arm_right_tap[:, :, 3] = np.clip(arm_right_tap[:, :, 3].astype(np.float32) * m_arm_r_tap, 0, 255).astype(np.uint8)

    layers = {
        "chair_back": chair_back_rgba,
        "tail": tail_rgba,
        "hair_back": hair_back_rgba,
        "torso_body": torso_rgba,
        "head_base": head_base_rgba,
        "eye_iris_L": eye_parts["eye_iris_L"],
        "eye_iris_R": eye_parts["eye_iris_R"],
        "eye_lids_mask": eye_parts["eye_lids_mask"],
        "eyes_blink": eyes_blink_rgba,
        "face_happy": face_happy_rgba,
        "ear_left": ear_l_rgba,
        "ear_right": ear_r_rgba,
        "ahoge": ahoge_rgba,
        "hair_lock_left": lock_l_rgba,
        "hair_lock_right": lock_r_rgba,
        "keyboard_fg": keyboard_fg,
        "arm_left_idle": arm_left_idle,
        "arm_left_tap": arm_left_tap,
        "arm_right_idle": arm_right_idle,
        "arm_right_tap": arm_right_tap,
    }
    return layers, clean_base


def _shift_cyan_to_rose_pink(rgba: np.ndarray) -> np.ndarray:
    """Hue-shift ONLY bright cyan glow pixels (H ~ 76..114, S > 36, V > 155) to soft rose-pink."""
    out = rgba.copy()
    rgb = out[:, :, :3]
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    h = hsv[:, :, 0]
    s = hsv[:, :, 1]
    v = hsv[:, :, 2]
    yy = np.mgrid[0:H, 0:W][0]
    mask = (yy >= 725) & (h >= 76) & (h <= 114) & (s > 36) & (v > 155) & (out[:, :, 3] > 8)
    if np.any(mask):
        # Map cyan (76..114) smoothly into soft rose-pink (154..172 in OpenCV 0..179 HSV)
        h_f = h.astype(np.float32)
        shifted_h = np.clip(163.0 + (h_f - 95.0) * 0.45, 152.0, 174.0).astype(np.uint8)
        hsv_new = hsv.copy()
        hsv_new[:, :, 0] = np.where(mask, shifted_h, h)
        hsv_new[:, :, 1] = np.where(mask, np.clip(s.astype(np.float32) * 0.92, 0, 255).astype(np.uint8), s)
        rgb_shifted = cv2.cvtColor(hsv_new, cv2.COLOR_HSV2RGB)
        out[mask, :3] = rgb_shifted[mask]
    return out


def _keep_largest_components(rgba: np.ndarray, min_area: int = 400) -> np.ndarray:
    """Remove tiny disconnected speckle components from an extracted RGBA layer."""
    out = rgba.copy()
    fg = (out[:, :, 3] > 12).astype(np.uint8)
    n_lbl, lbl, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
    for idx in range(1, n_lbl):
        if stats[idx, cv2.CC_STAT_AREA] < min_area:
            out[lbl == idx, 3] = 0
    return out


def _build_peek_hand_from_idle(
    idle_rgba: np.ndarray,
    idle_bgr: np.ndarray,
    desk_ref_bgr: np.ndarray,
    side: str,
    skin: str,
) -> Tuple[np.ndarray, List[float]]:
    """
    Extract real painted hand/fingers + wrist ruffle from idle_rgba's outer-left or outer-right hand
    with zero interior holes or desk-mat halos, and place it along the squeezed-peek bottom rim.
    """
    yy, xx = np.mgrid[0:H, 0:W]
    r = idle_rgba[:, :, 0].astype(np.float32)
    g = idle_rgba[:, :, 1].astype(np.float32)
    b = idle_rgba[:, :, 2].astype(np.float32)
    hsv = cv2.cvtColor(idle_rgba[:, :, :3], cv2.COLOR_RGB2HSV)

    is_dark_cuff = (np.maximum(np.maximum(r, g), b) < 115.0) & (r - b < 25.0) & (yy < 758)
    is_gold_trim = (r > 155.0) & (g > 125.0) & (b < 145.0) & (r - b > 35.0) & (yy < 758)

    if side == "L":
        roi = poly_mask(
            [(145, 706), (222, 696), (256, 738), (256, 814), (145, 814)],
            feather=3.0,
        )
        cuff_cut_y = 720 if skin == "academy" else 706
        above_ruffle = (yy < cuff_cut_y) & (xx > 186)
        cx_dst, rot_deg = 320, -34.0
    else:
        roi = poly_mask(
            [(768, 738), (802, 696), (879, 706), (879, 814), (768, 814)],
            feather=3.0,
        )
        cuff_cut_y = 720 if skin == "academy" else 706
        above_ruffle = (yy < cuff_cut_y) & (xx < 838)
        cx_dst, rot_deg = 704, 34.0

    is_peach_skin = (r > 175.0) & (g > 128.0) & (b > 118.0) & ((r - b) >= 8.0)
    is_white_ruffle = (r > 182.0) & (g > 178.0) & (b > 188.0) & (hsv[:, :, 1] < 44) & (yy < 758)
    is_dark_ink = np.max(idle_rgba[:, :, :3], axis=2) < 118

    core = (is_peach_skin | is_white_ruffle) & (roi > 0.35) & (~is_dark_cuff) & (~is_gold_trim) & (~above_ruffle)
    near_core = cv2.dilate(core.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
    keep_bin = core | (near_core & is_dark_ink & (roi > 0.25) & (~is_dark_cuff) & (~above_ruffle))
    # Close tiny 1-2px gaps along finger boundaries cleanly
    keep_bin = cv2.morphologyEx(keep_bin.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)) > 0
    keep_soft = cv2.GaussianBlur(keep_bin.astype(np.float32), (3, 3), 0.55)

    hand_rgba = idle_rgba.copy()
    hand_rgba[:, :, 3] = np.clip(hand_rgba[:, :, 3].astype(np.float32) * keep_soft * roi, 0, 255).astype(np.uint8)
    hand_rgba = _fill_interior_holes(hand_rgba, max_hole_area=5000)
    hand_rgba = _strip_cyan_fringe(hand_rgba, hard_strip=True)
    hand_rgba = _keep_single_largest(hand_rgba)
    hand_rgba = apply_edge_color_bleed(hand_rgba, radius=6, fringe_clean=True)

    ys, xs = np.where(hand_rgba[:, :, 3] > 12)
    if len(xs) == 0:
        return np.zeros((H, W, 4), dtype=np.uint8), [float(cx_dst), 378.0]

    crop = hand_rgba[int(ys.min()):int(ys.max()) + 1, int(xs.min()):int(xs.max()) + 1]
    crop = crop[::-1, :, :].copy()
    scale_f = 0.76
    nw = max(16, int(round(crop.shape[1] * scale_f)))
    nh = max(16, int(round(crop.shape[0] * scale_f)))
    im = Image.fromarray(crop, mode="RGBA").resize((nw, nh), Image.Resampling.LANCZOS)
    im = im.rotate(rot_deg, resample=Image.Resampling.BICUBIC, expand=True)

    canvas = np.zeros((H, W, 4), dtype=np.uint8)
    rw, rh = im.size
    px0 = int(round(cx_dst - rw * 0.5))
    py0 = int(round(396 - rh))
    x0, y0 = max(0, px0), max(0, py0)
    x1, y1 = min(W, px0 + rw), min(H, py0 + rh)
    if x1 > x0 and y1 > y0:
        sub = np.array(im)[(y0 - py0):(y1 - py0), (x0 - px0):(x1 - px0)]
        canvas[y0:y1, x0:x1] = sub
    canvas = _fill_interior_holes(canvas, max_hole_area=4000)
    canvas = _strip_cyan_fringe(canvas, hard_strip=True)
    canvas = _keep_single_largest(canvas)
    pivot = [float(cx_dst), 380.0]
    return canvas, pivot


def extract_chibi_layers(
    scratch: Path, skin: str = "modest"
) -> Tuple[Dict[str, np.ndarray], np.ndarray, Dict[str, List[float]]]:
    """Extract clean v4 Hi-DPI Live2D layers for 'modest' or 'academy' front-facing starry-desk rig."""
    if skin == "academy":
        idle_bgr = load_aligned_bgr(scratch, "academy_idle", prefix="master_chibi_v4_")
        lt_bgr = load_aligned_bgr(scratch, "academy_left_tap", prefix="master_chibi_v4_")
        rt_bgr = load_aligned_bgr(scratch, "modest_right_tap", prefix="master_chibi_v4_")
        reach_bgr = None
    else:
        idle_bgr = load_aligned_bgr(scratch, "modest_idle", prefix="master_chibi_v4_")
        lt_bgr = load_aligned_bgr(scratch, "modest_left_tap", prefix="master_chibi_v4_")
        rt_bgr = load_aligned_bgr(scratch, "modest_right_tap", prefix="master_chibi_v4_")
        reach_bgr = load_aligned_bgr(scratch, "modest_reach_left", prefix="master_chibi_v4_")
    bh_bgr = load_aligned_bgr(scratch, "both_happy", prefix="master_chibi_v4_")
    bl_bgr = load_aligned_bgr(scratch, "blink", prefix="master_chibi_v4_")

    chibi_protect = [
        [(300, 58), (725, 58), (725, 420), (300, 420)],  # ear fluff, sclera, face, star hairpin
        [(230, 258), (334, 258), (334, 488), (230, 488)],  # left chair bolster
        [(690, 258), (794, 258), (794, 488), (690, 488)],  # right chair bolster
        [(348, 418), (678, 418), (678, 766), (348, 766)],  # bodice/blouse, ruffles, waist, skirt
        [(172, 678), (296, 678), (296, 764), (172, 764)],  # left idle cuff
        [(732, 678), (852, 678), (852, 764), (732, 764)],  # right idle cuff
        [(272, 678), (426, 678), (426, 764), (272, 764)],  # left tap cuff
        [(598, 678), (742, 678), (742, 764), (598, 764)],  # right tap cuff
        [(12, 754), (1012, 754), (1012, 998), (12, 998)],  # starry front desk & pastel keyboard
    ]
    base_holes = [
        [(244, 630), (264, 630), (264, 664), (244, 664)],  # pocket between left hair curl & chair
        [(406, 760), (426, 760), (426, 778), (406, 778)],  # left hip/desk rim gap
        [(604, 760), (620, 760), (620, 778), (604, 778)],  # right hip/desk rim gap
        [(765, 628), (832, 628), (832, 674), (765, 674)],  # pocket between right hair curl, armrest & tail
    ]
    idle_holes = base_holes + [
        [(264, 735), (288, 735), (288, 762), (264, 762)],
        [(738, 735), (766, 735), (766, 762), (738, 762)],
    ]
    lt_holes = base_holes + [
        [(220, 630), (274, 630), (274, 762), (220, 762)],
    ]
    rt_holes = base_holes + [
        [(780, 745), (812, 745), (812, 762), (780, 762)],
        [(738, 735), (766, 735), (766, 762), (738, 762)],
    ]
    boxes = [
        (300, 70, 725, 420),
        (232, 260, 792, 680),
        (355, 415, 670, 770),
        (14, 754, 1010, 996),
        (110, 670, 300, 825),
        (725, 670, 915, 825),
    ]

    idle_rgba = extract_foreground_rgba(idle_bgr, boxes, idle_holes, chibi_protect)
    lt_rgba = extract_foreground_rgba(lt_bgr, boxes, lt_holes, chibi_protect)
    rt_rgba = extract_foreground_rgba(rt_bgr, boxes, rt_holes, chibi_protect)
    bh_rgba = extract_foreground_rgba(bh_bgr, boxes, idle_holes, chibi_protect)
    bl_rgba = extract_foreground_rgba(bl_bgr, boxes, idle_holes, chibi_protect)

    reach_rgba = None
    if reach_bgr is not None:
        reach_protect = chibi_protect + [
            [(100, 365), (412, 365), (412, 675), (100, 675)],  # lifted left arm + hand + shoulder ruffle
        ]
        reach_holes = base_holes + [
            [(140, 646), (242, 646), (242, 674), (140, 674)],  # pocket above left armrest under raised cuff
        ]
        reach_boxes = boxes + [(102, 370, 412, 675)]
        reach_rgba = extract_foreground_rgba(reach_bgr, reach_boxes, reach_holes, reach_protect)

    # Clean Dual-Arm Restoration (clean_base):
    # Restore outer-left desk/armrest from lt_rgba (and reach_rgba when available for cleanest armrest)
    # and outer-right constellation desk/armrest from rt_rgba (unmirrored!),
    # then bridge the two narrow straight top-rim overlaps cleanly from idle's flat desk rim.
    clean_base = idle_rgba.copy()
    m_restore_l = poly_mask([(75, 655), (216, 655), (216, 845), (75, 845)], feather=2.0)[:, :, None]
    clean_base = np.clip(
        clean_base.astype(np.float32) * (1.0 - m_restore_l) + lt_rgba.astype(np.float32) * m_restore_l,
        0,
        255,
    ).astype(np.uint8)

    m_restore_r = poly_mask([(766, 655), (945, 655), (945, 845), (766, 845)], feather=2.0)[:, :, None]
    clean_base = np.clip(
        clean_base.astype(np.float32) * (1.0 - m_restore_r) + rt_rgba.astype(np.float32) * m_restore_r,
        0,
        255,
    ).astype(np.uint8)

    rim_blend_l = np.ones((28, 50, 1), dtype=np.float32)
    rim_blend_l[:, :4, 0] = np.linspace(0.2, 1.0, 4)
    rim_blend_l[:, -4:, 0] = np.linspace(1.0, 0.2, 4)
    clean_base[758:786, 216:266] = np.clip(
        clean_base[758:786, 216:266].astype(np.float32) * (1.0 - rim_blend_l)
        + idle_rgba[758:786, 272:322].astype(np.float32) * rim_blend_l,
        0,
        255,
    ).astype(np.uint8)
    mat_blend_l = np.ones((34, 42, 1), dtype=np.float32)
    mat_blend_l[:, :4, 0] = np.linspace(0.2, 1.0, 4)
    mat_blend_l[:, -4:, 0] = np.linspace(1.0, 0.2, 4)
    clean_base[784:818, 214:256] = np.clip(
        clean_base[784:818, 214:256].astype(np.float32) * (1.0 - mat_blend_l)
        + lt_rgba[784:818, 172:214][:, ::-1].astype(np.float32) * mat_blend_l,
        0,
        255,
    ).astype(np.uint8)
    rim_blend_r = np.ones((28, 26, 1), dtype=np.float32)
    rim_blend_r[:, :4, 0] = np.linspace(0.2, 1.0, 4)
    rim_blend_r[:, -4:, 0] = np.linspace(1.0, 0.2, 4)
    clean_base[758:786, 742:768] = np.clip(
        clean_base[758:786, 742:768].astype(np.float32) * (1.0 - rim_blend_r)
        + idle_rgba[758:786, 704:730].astype(np.float32) * rim_blend_r,
        0,
        255,
    ).astype(np.uint8)
    mat_blend_r = np.ones((30, 26, 1), dtype=np.float32)
    mat_blend_r[:, :4, 0] = np.linspace(0.2, 1.0, 4)
    mat_blend_r[:, -4:, 0] = np.linspace(1.0, 0.2, 4)
    clean_base[786:816, 742:768] = np.clip(
        clean_base[786:816, 742:768].astype(np.float32) * (1.0 - mat_blend_r)
        + rt_rgba[786:816, 768:794][:, ::-1].astype(np.float32) * mat_blend_r,
        0,
        255,
    ).astype(np.uint8)

    # Desk-clean BGR reference (without idle outer hands) for crisp peek_hand extraction
    clean_desk_bgr = idle_bgr.copy()
    clean_desk_bgr[:, :272] = lt_bgr[:, :272]
    clean_desk_bgr[:, 754:] = rt_bgr[:, 754:]

    # 1. Chair Back (symmetric centered starry backrest + clean bolsters + clean armrests, ZERO tail stub or cuff!)
    arm_l_src = reach_rgba if reach_rgba is not None else lt_rgba
    chair_back_rgba = clean_base.copy()
    # Use clean cuff-free left armrest from reach_rgba/lt_rgba & clean right armrest from rt_rgba
    m_armrest_l = poly_mask([(140, 668), (272, 668), (272, 758), (140, 758)], feather=1.5)[:, :, None]
    chair_back_rgba = np.clip(
        chair_back_rgba.astype(np.float32) * (1.0 - m_armrest_l) + arm_l_src.astype(np.float32) * m_armrest_l,
        0,
        255,
    ).astype(np.uint8)
    m_armrest_r = poly_mask([(756, 668), (854, 668), (854, 758), (756, 758)], feather=1.5)[:, :, None]
    chair_back_rgba = np.clip(
        chair_back_rgba.astype(np.float32) * (1.0 - m_armrest_r) + rt_rgba.astype(np.float32) * m_armrest_r,
        0,
        255,
    ).astype(np.uint8)

    # Chair Back contour (clean bolsters up to x=806, ZERO rectangular cutouts on chair side or stem!)
    m_chair_top = (
        poly_mask(
            [
                (400, 70), (624, 70), (705, 165), (755, 230), (796, 300), (814, 375), (810, 440),
                (788, 505), (750, 565), (730, 665), (752, 672), (826, 674), (842, 690), (846, 718), (846, 758),
                (144, 758), (144, 715), (156, 686), (178, 672), (262, 670), (294, 665),
                (278, 560), (246, 465), (226, 370), (248, 290), (274, 230), (319, 165),
            ],
            feather=3.0,
        )
        * (1.0 - poly_mask([(336, 54), (446, 54), (446, 98), (336, 98)], feather=3.0))
        * (1.0 - poly_mask([(578, 54), (688, 54), (688, 98), (578, 98)], feather=3.0))
        * (1.0 - poly_mask([(215, 585), (282, 585), (274, 668), (195, 668)], feather=2.5))
    )

    # Inpaint ONLY saturated lavender/pink hair strands overlapping white bolsters (never cool white bolster shading!)
    r_cb = chair_back_rgba[:, :, 0].astype(int)
    g_cb = chair_back_rgba[:, :, 1].astype(int)
    b_cb = chair_back_rgba[:, :, 2].astype(int)
    cb_hsv_in = cv2.cvtColor(chair_back_rgba[:, :, :3], cv2.COLOR_RGB2HSV)
    on_bolster_l = poly_mask([(294, 395), (340, 395), (340, 505), (294, 505)], feather=0.0) > 0.5
    on_bolster_r = poly_mask([(684, 260), (784, 260), (784, 505), (684, 505)], feather=0.0) > 0.5
    is_gold_star = (r_cb > 185) & (g_cb > 165) & (b_cb < 160) & (r_cb - b_cb > 30)
    is_dark_rim = (r_cb < 90) & (g_cb < 90) & (b_cb < 118)
    is_lavender_hair = (
        (b_cb > 125)
        & (r_cb > 112)
        & ((b_cb - g_cb) > 18)
        & (cb_hsv_in[:, :, 1] >= 48)
        & (~is_gold_star)
        & (~is_dark_rim)
    )
    bolster_inpaint = ((on_bolster_l | on_bolster_r) & is_lavender_hair).astype(np.uint8) * 255
    bolster_inpaint = cv2.dilate(bolster_inpaint, np.ones((5, 5), np.uint8)) & ((~is_dark_rim).astype(np.uint8) * 255)
    cb_bgr = cv2.cvtColor(chair_back_rgba[:, :, :3], cv2.COLOR_RGB2BGR)
    cb_inpainted = cv2.inpaint(cb_bgr, bolster_inpaint, 9, cv2.INPAINT_TELEA)
    chair_back_rgba[:, :, :3] = cv2.cvtColor(cb_inpainted, cv2.COLOR_BGR2RGB)

    # Fill occluded backrest region behind head/hair/torso cleanly with cosmic chair indigo (#242850)
    m_chair_center = poly_mask(
        [(334, 102), (690, 102), (714, 265), (722, 520), (736, 565), (722, 668), (712, 756),
         (312, 756), (306, 668), (294, 565), (304, 520), (310, 265)],
        feather=4.0,
    )[:, :, None]
    chair_navy = np.full((H, W, 4), (36, 40, 80, 255), dtype=np.float32)
    chair_back_rgba = np.clip(
        chair_back_rgba.astype(np.float32) * (1.0 - m_chair_center) + chair_navy * m_chair_center,
        0,
        255,
    ).astype(np.uint8)
    chair_back_rgba[:, :, 3] = np.clip(
        chair_back_rgba[:, :, 3].astype(np.float32) * m_chair_top, 0, 255
    ).astype(np.uint8)
    # Remove stray studio-white & cuff-lavender pixels in the open gaps between armrests and chair sides
    cb_hsv = cv2.cvtColor(chair_back_rgba[:, :, :3], cv2.COLOR_RGB2HSV)
    in_bolster_white = poly_mask([(250, 305), (332, 305), (332, 465), (250, 465)], feather=0.0) > 0.5
    in_bolster_white |= poly_mask([(692, 305), (776, 305), (776, 465), (692, 465)], feather=0.0) > 0.5
    cb_stray_white = (
        (chair_back_rgba[:, :, 0] > 234)
        & (chair_back_rgba[:, :, 1] > 234)
        & (chair_back_rgba[:, :, 2] > 234)
        & (cb_hsv[:, :, 1] < 20)
        & (~in_bolster_white)
    )
    chair_back_rgba[cb_stray_white, 3] = 0
    in_armrest_gap = (
        (poly_mask([(263, 668), (308, 668), (308, 718), (263, 718)], feather=0.0) > 0.5)
        | (poly_mask([(716, 668), (762, 668), (762, 718), (716, 718)], feather=0.0) > 0.5)
    )
    is_cuff_or_hair = (chair_back_rgba[:, :, 0] > 115) & (chair_back_rgba[:, :, 2] > 120)
    chair_back_rgba[in_armrest_gap & is_cuff_or_hair, 3] = 0
    chair_back_rgba = _keep_largest_components(chair_back_rgba, min_area=300)

    # 2. Fluffy Cat Tail (smooth curved contour along hair gap & right armrest, ZERO hair slivers or armrest corners!)
    m_tail = poly_mask(
        [
            (796, 452), (988, 452), (988, 752), (830, 752),
            (848, 738), (854, 718), (848, 694), (836, 676),
            (826, 668), (830, 620), (818, 560), (804, 520),
        ],
        feather=2.5,
    )
    tail_rgba = clean_base.copy()
    tail_rgba[:, :, 3] = np.clip(tail_rgba[:, :, 3].astype(np.float32) * m_tail, 0, 255).astype(np.uint8)
    tail_hsv = cv2.cvtColor(tail_rgba[:, :, :3], cv2.COLOR_RGB2HSV)
    tail_white = (
        (tail_rgba[:, :, 0] > 235)
        & (tail_rgba[:, :, 1] > 235)
        & (tail_rgba[:, :, 2] > 235)
        & (tail_hsv[:, :, 1] < 20)
    )
    tail_rgba[tail_white, 3] = 0
    # Exclude dark charcoal armrest border along the inner root curve (x=820..856, y=670..754)
    yy_t, xx_t = np.mgrid[0:H, 0:W]
    t_rgb = tail_rgba[:, :, :3].astype(np.float32)
    is_armrest_root = (
        (yy_t >= 670)
        & (xx_t <= 855)
        & (np.max(t_rgb, axis=2) < 96.0)
        & ((t_rgb[:, :, 2] - t_rgb[:, :, 0]) < 26.0)
    )
    tail_rgba[is_armrest_root, 3] = 0
    tail_rgba = _keep_largest_components(tail_rgba, min_area=500)

    # 3. Flowing Back Hair (symmetrical wavy lavender-pink curls behind shoulders & lifted reach arm!)
    r_hl = clean_base[:, :, 0].astype(np.float32)
    g_hl = clean_base[:, :, 1].astype(np.float32)
    b_hl = clean_base[:, :, 2].astype(np.float32)
    cb_hsv_full = cv2.cvtColor(clean_base[:, :, :3], cv2.COLOR_RGB2HSV)
    is_white_chair = (r_hl > 180.0) & (g_hl > 178.0) & (b_hl > 188.0) & (cb_hsv_full[:, :, 1] < 40)
    is_dark_sleeve = (np.maximum(np.maximum(r_hl, g_hl), b_hl) < 112.0) & ((b_hl - g_hl) < 24.0)
    is_hair_tone = (
        (b_hl > 120)
        & ((r_hl > 112) | ((b_hl - r_hl) < 70))
        & ((b_hl - g_hl) > 16)
        & (cb_hsv_full[:, :, 1] >= 44)
        & (~is_white_chair)
        & (~is_dark_sleeve)
    )
    hair_tone_soft = cv2.GaussianBlur(
        cv2.dilate(is_hair_tone.astype(np.uint8), np.ones((2, 2), np.uint8)).astype(np.float32),
        (3, 3),
        0.7,
    ) * (1.0 - is_dark_sleeve.astype(np.float32) * 0.85)
    m_hb = (
        poly_mask(
            [
                (218, 264), (420, 264), (604, 264), (806, 264), (806, 682),
                (645, 682), (618, 465), (406, 465), (378, 682), (218, 682),
            ],
            feather=6.0,
        )
        * (1.0 - poly_mask([(422, 220), (602, 220), (594, 412), (430, 412)], feather=6.0))
        * (1.0 - poly_mask([(230, 260), (294, 260), (294, 480), (230, 480)], feather=3.0))
        * (1.0 - poly_mask([(730, 260), (794, 260), (794, 480), (730, 480)], feather=3.0))
        * hair_tone_soft
    )
    hair_back_rgba = clean_base.copy()
    hair_back_rgba[:, :, 3] = np.clip(hair_back_rgba[:, :, 3].astype(np.float32) * m_hb, 0, 255).astype(np.uint8)
    # Restore occluded lower-left back hair curl behind lifted arm from reach_rgba when available
    if reach_rgba is not None:
        rr = reach_rgba[:, :, 0].astype(np.float32)
        rg = reach_rgba[:, :, 1].astype(np.float32)
        rb = reach_rgba[:, :, 2].astype(np.float32)
        rhsv = cv2.cvtColor(reach_rgba[:, :, :3], cv2.COLOR_RGB2HSV)
        reach_hair = (
            (rb > 120)
            & (rr > 110)
            & ((rb - rg) > 16)
            & (rhsv[:, :, 1] >= 44)
            & (reach_rgba[:, :, 3] > 20)
            & (np.maximum(np.maximum(rr, rg), rb) >= 102.0)
        )
        reach_hair_zone = (
            poly_mask([(225, 608), (370, 608), (370, 705), (225, 705)], feather=3.0)
            * cv2.GaussianBlur(cv2.dilate(reach_hair.astype(np.uint8), np.ones((2, 2), np.uint8)).astype(np.float32), (3, 3), 0.6)
        )
        need_patch = (hair_back_rgba[:, :, 3].astype(np.float32) / 255.0 < 0.25) & (reach_hair_zone > 0.25)
        hair_back_rgba[need_patch] = reach_rgba[need_patch]
        hair_back_rgba[need_patch, 3] = np.clip(reach_hair_zone[need_patch] * 255.0, 0, 255).astype(np.uint8)
    hair_back_rgba = _keep_largest_components(hair_back_rgba, min_area=180)

    # 4. Seated Torso + Neck (solid alpha=255 neck extending above chin y=428, ZERO double-chin!)
    m_torso_neck = poly_mask([(476, 390), (548, 390), (562, 444), (462, 444)], feather=2.5)
    m_torso_body = poly_mask(
        [(366, 432), (658, 432), (668, 560), (642, 665), (656, 778), (368, 778), (382, 665), (356, 560)],
        feather=4.0,
    )
    m_torso = np.clip(np.maximum(m_torso_neck, m_torso_body), 0.0, 1.0)
    r_tb = clean_base[:, :, 0].astype(np.float32)
    g_tb = clean_base[:, :, 1].astype(np.float32)
    b_tb = clean_base[:, :, 2].astype(np.float32)
    hair_on_shoulder = (
        (poly_mask([(352, 432), (408, 432), (392, 665), (352, 665)], feather=2.0) > 0.4)
        | (poly_mask([(616, 432), (672, 432), (672, 665), (632, 665)], feather=2.0) > 0.4)
    ) & (b_tb > 145) & (r_tb > 130) & ((b_tb - g_tb) > 16)
    m_torso *= 1.0 - cv2.GaussianBlur(hair_on_shoulder.astype(np.float32), (3, 3), 0.7)
    torso_rgba = clean_base.copy()
    # Replace dark chin-outline band at y=422..433 on torso_body neck strip with true neck skin from y=432..442
    neck_skin = np.median(torso_rgba[432:442, 496:528, :3].reshape(-1, 3), axis=0).astype(np.uint8)
    torso_rgba[396:433, 480:544, :3] = neck_skin
    torso_rgba[:, :, 3] = np.clip(torso_rgba[:, :, 3].astype(np.float32) * m_torso, 0, 255).astype(np.uint8)
    torso_rgba[396:452, 490:534, 3] = 255

    # 5. Head Base + Heterochromia Irises (preserve full chin outline at y=428..430!)
    eye_specs = [
        ("L", 453.5, 328.2, 19.5, 21.2, (416, 300, 486, 354)),
        ("R", 568.5, 328.2, 19.5, 21.2, (536, 300, 606, 354)),
    ]
    eye_parts = extract_eye_parts_generic(
        clean_base,
        eye_specs,
        lids_poly=[(408, 288), (614, 288), (614, 356), (408, 356)],
        oval_rx_scale=1.54,
        oval_ry_scale=0.80,
    )
    head_src = eye_parts["head_with_sclera"]
    m_head = poly_mask(
        [
            (318, 94), (706, 94), (734, 232), (710, 315), (618, 392),
            (554, 426), (528, 433), (496, 433), (470, 426), (406, 392), (314, 315), (290, 232),
        ],
        feather=4.0,
    )
    m_head_cuts = np.maximum(
        poly_mask([(336, 54), (464, 54), (456, 166), (336, 178)], feather=4.5),
        poly_mask([(560, 54), (688, 54), (688, 162), (648, 152), (620, 174), (566, 166)], feather=4.5),
    )
    m_head_cuts = np.maximum(
        m_head_cuts,
        poly_mask([(468, 36), (564, 36), (564, 102), (468, 102)], feather=3.5),
    )
    head_base_rgba = head_src.copy()
    head_base_rgba[:, :, 3] = np.clip(
        head_base_rgba[:, :, 3].astype(np.float32) * m_head * (1.0 - m_head_cuts), 0, 255
    ).astype(np.uint8)

    # 6. Cat Ears & Ahoge (strip horizontal chair-headrest rim from ahoge)
    ahoge_rgba = clean_base.copy()
    ahoge_rgba[:, :, 3] = np.clip(
        ahoge_rgba[:, :, 3].astype(np.float32)
        * poly_mask([(468, 36), (564, 36), (564, 112), (468, 112)], feather=3.5),
        0,
        255,
    ).astype(np.uint8)
    ahoge_rgba = _strip_chair_from_ahoge_1k(ahoge_rgba)
    ear_l_rgba = clean_base.copy()
    ear_l_rgba[:, :, 3] = np.clip(
        ear_l_rgba[:, :, 3].astype(np.float32)
        * poly_mask([(336, 54), (466, 54), (460, 184), (336, 188)], feather=4.0),
        0,
        255,
    ).astype(np.uint8)
    ear_r_rgba = clean_base.copy()
    ear_r_rgba[:, :, 3] = np.clip(
        ear_r_rgba[:, :, 3].astype(np.float32)
        * poly_mask([(558, 54), (688, 54), (688, 186), (564, 182)], feather=4.0),
        0,
        255,
    ).astype(np.uint8)

    # 7. Front Shoulder Framing Curls (strictly chroma-filtered to avoid skin, navy bodice, or white ruffles/blouse)
    r_c = clean_base[:, :, 0].astype(np.float32)
    g_c = clean_base[:, :, 1].astype(np.float32)
    b_c = clean_base[:, :, 2].astype(np.float32)
    is_warm_skin = (r_c - b_c > 12.0) & (r_c > 155.0)
    is_navy_cloth = (np.maximum(np.maximum(r_c, g_c), b_c) < 118.0) & (b_c - r_c < 45.0)
    is_white_ruffle = (r_c > 175.0) & (g_c > 175.0) & (b_c > 185.0) & (cb_hsv_full[:, :, 1] < 44)
    is_lavender_front = (b_c > 118.0) & ((b_c - g_c) > 16.0) & (cb_hsv_full[:, :, 1] >= 46)
    is_hair_front = (
        (clean_base[:, :, 3] > 20)
        & is_lavender_front
        & (~is_warm_skin)
        & (~is_navy_cloth)
        & (~is_white_ruffle)
    )
    hair_front_soft = cv2.GaussianBlur(
        cv2.dilate(is_hair_front.astype(np.uint8), np.ones((2, 2), np.uint8)).astype(np.float32),
        (3, 3),
        0.6,
    ) * (1.0 - is_navy_cloth.astype(np.float32) * 0.85)
    lock_l_poly = (
        [(314, 290), (424, 290), (402, 628), (354, 628), (350, 480), (310, 470)]
        if skin == "academy"
        else [(314, 290), (424, 290), (402, 628), (308, 628)]
    )
    lock_l_rgba = clean_base.copy()
    lock_l_rgba[:, :, 3] = np.clip(
        lock_l_rgba[:, :, 3].astype(np.float32)
        * np.clip(poly_mask(lock_l_poly, feather=4.0) * hair_front_soft, 0.0, 1.0),
        0,
        255,
    ).astype(np.uint8)
    lock_l_rgba = _keep_largest_components(lock_l_rgba, min_area=180)
    lock_r_poly = (
        [(600, 290), (710, 290), (714, 470), (674, 480), (670, 628), (622, 628)]
        if skin == "academy"
        else [(600, 290), (710, 290), (716, 628), (622, 628)]
    )
    lock_r_rgba = clean_base.copy()
    lock_r_rgba[:, :, 3] = np.clip(
        lock_r_rgba[:, :, 3].astype(np.float32)
        * np.clip(poly_mask(lock_r_poly, feather=4.0) * hair_front_soft, 0.0, 1.0),
        0,
        255,
    ).astype(np.uint8)
    lock_r_rgba = _keep_largest_components(lock_r_rgba, min_area=180)

    # 8. Blink & Happy Expression Patches
    m_blink = np.maximum(
        poly_mask([(408, 290), (492, 290), (492, 354), (408, 354)], feather=4.5),
        poly_mask([(532, 290), (616, 290), (616, 354), (532, 354)], feather=4.5),
    )
    eyes_blink_rgba = bl_rgba.copy()
    eyes_blink_rgba[:, :, 3] = np.clip(
        eyes_blink_rgba[:, :, 3].astype(np.float32) * m_blink, 0, 255
    ).astype(np.uint8)

    m_happy = np.maximum(
        np.maximum(
            poly_mask([(408, 290), (490, 290), (490, 366), (408, 366)], feather=4.5),
            poly_mask([(534, 290), (616, 290), (616, 366), (534, 366)], feather=4.5),
        ),
        poly_mask([(430, 346), (594, 346), (594, 410), (430, 410)], feather=5.0),
    )
    face_happy_rgba = bh_rgba.copy()
    face_happy_rgba[:, :, 3] = np.clip(
        face_happy_rgba[:, :, 3].astype(np.float32) * m_happy, 0, 255
    ).astype(np.uint8)

    # 9. Foreground Starry Cosmic Desk + Horizontal 65% Pastel Keyboard (zero hand pixels!)
    m_kb = poly_mask(
        [
            (112, 759), (912, 759), (944, 786), (1012, 952),
            (1008, 996), (16, 996), (12, 952), (80, 786),
        ],
        feather=1.5,
    )
    keyboard_fg = clean_base.copy()
    keyboard_fg[:, :, 3] = np.clip(keyboard_fg[:, :, 3].astype(np.float32) * m_kb, 0, 255).astype(np.uint8)

    # 10. Idle Arms + Tapping Arms (+ Reach Arms for modest + Peek Hands for both)
    is_lavender_curl = (b_c > 125.0) & (r_c > 120.0) & ((b_c - g_c) > 14.0)
    curl_cut = 1.0 - cv2.GaussianBlur(
        (is_lavender_curl & (np.mgrid[0:H, 0:W][0] < 660)).astype(np.float32), (3, 3), 0.7
    )

    m_arm_l_idle = (
        poly_mask(
            [
                (332, 558), (394, 558), (392, 650), (350, 725), (275, 760),
                (260, 822), (105, 822), (105, 742), (185, 672), (285, 595),
            ],
            feather=4.5,
        )
        * curl_cut
        * (1.0 - poly_mask([(372, 565), (450, 565), (450, 765), (368, 765)], feather=3.5))
    )
    arm_left_idle = idle_rgba.copy()
    arm_left_idle[:, :, 3] = np.clip(arm_left_idle[:, :, 3].astype(np.float32) * m_arm_l_idle, 0, 255).astype(np.uint8)

    m_arm_r_idle = (
        poly_mask(
            [
                (630, 558), (692, 558), (739, 595), (839, 672), (919, 742),
                (919, 822), (764, 822), (749, 760), (674, 725), (632, 650),
            ],
            feather=4.5,
        )
        * curl_cut
        * (1.0 - poly_mask([(574, 565), (656, 565), (656, 765), (574, 765)], feather=3.5))
    )
    arm_right_idle = idle_rgba.copy()
    arm_right_idle[:, :, 3] = np.clip(arm_right_idle[:, :, 3].astype(np.float32) * m_arm_r_idle, 0, 255).astype(np.uint8)

    # Left tapping arm + cyan key glow (diff-guided against idle_bgr)
    diff_lt = np.mean(np.abs(lt_bgr.astype(np.float32) - idle_bgr.astype(np.float32)), axis=2)
    lt_glow_diff = cv2.GaussianBlur(np.clip((diff_lt - 14.0) / 42.0, 0.0, 1.0), (7, 7), 1.5)
    lt_r, lt_g, lt_b = lt_rgba[:, :, 0].astype(np.float32), lt_rgba[:, :, 1].astype(np.float32), lt_rgba[:, :, 2].astype(np.float32)
    lt_hsv = cv2.cvtColor(lt_rgba[:, :, :3], cv2.COLOR_RGB2HSV)
    yy_lt, xx_lt = np.mgrid[0:H, 0:W]
    lt_hair_roi = ((xx_lt < 306) | (xx_lt > 362)) if skin == "academy" else True
    lt_curl_cut = 1.0 - cv2.GaussianBlur(
        ((lt_b > 125.0) & (lt_r > 120.0) & ((lt_b - lt_g) > 16.0) & (lt_hsv[:, :, 1] >= 44) & (yy_lt < 650) & lt_hair_roi).astype(np.float32),
        (3, 3),
        0.7,
    )
    lt_poly = (
        [(340, 556), (404, 556), (402, 635), (412, 725), (432, 872), (288, 872), (284, 765), (276, 705), (294, 635)]
        if skin == "academy"
        else [(348, 544), (416, 544), (402, 635), (425, 725), (432, 872), (288, 872), (235, 765), (275, 640)]
    )
    m_lt_solid = poly_mask(lt_poly, feather=4.5) * lt_curl_cut
    m_lt_kb_glow = poly_mask([(228, 738), (504, 738), (504, 918), (228, 918)], feather=8.0) * lt_glow_diff
    m_arm_l_tap = np.clip(np.maximum(m_lt_solid, m_lt_kb_glow), 0.0, 1.0)
    arm_left_tap = lt_rgba.copy()
    arm_left_tap[:, :, 3] = np.clip(arm_left_tap[:, :, 3].astype(np.float32) * m_arm_l_tap, 0, 255).astype(np.uint8)

    if skin == "academy":
        # Synthesize symmetric academy right tap by mirroring around x=511.5 and hue-shifting bright cyan glow to soft rose-pink
        arm_right_tap = _shift_cyan_to_rose_pink(arm_left_tap[:, ::-1, :].copy())
    else:
        diff_rt = np.mean(np.abs(rt_bgr.astype(np.float32) - idle_bgr.astype(np.float32)), axis=2)
        rt_glow_diff = cv2.GaussianBlur(np.clip((diff_rt - 14.0) / 42.0, 0.0, 1.0), (7, 7), 1.5)
        rt_r, rt_g, rt_b = rt_rgba[:, :, 0].astype(np.float32), rt_rgba[:, :, 1].astype(np.float32), rt_rgba[:, :, 2].astype(np.float32)
        rt_curl_cut = 1.0 - cv2.GaussianBlur(
            ((rt_b > 125.0) & (rt_r > 120.0) & ((rt_b - rt_g) > 14.0) & (np.mgrid[0:H, 0:W][0] < 650)).astype(np.float32),
            (3, 3),
            0.7,
        )
        m_rt_solid = (
            poly_mask(
                [(608, 544), (676, 544), (748, 640), (742, 765), (722, 872), (590, 872), (602, 725), (622, 635)],
                feather=4.5,
            )
            * rt_curl_cut
        )
        m_rt_kb_glow = poly_mask([(540, 754), (772, 754), (772, 902), (540, 902)], feather=8.0) * rt_glow_diff
        m_arm_r_tap = np.clip(np.maximum(m_rt_solid, m_rt_kb_glow), 0.0, 1.0)
        arm_right_tap = rt_rgba.copy()
        arm_right_tap[:, :, 3] = np.clip(arm_right_tap[:, :, 3].astype(np.float32) * m_arm_r_tap, 0, 255).astype(np.uint8)

    # Real painted squeezed-peek paws (both skins)
    peek_hand_L, peek_pv_L = _build_peek_hand_from_idle(idle_rgba, idle_bgr, clean_desk_bgr, "L", skin)
    peek_hand_R, peek_pv_R = _build_peek_hand_from_idle(idle_rgba, idle_bgr, clean_desk_bgr, "R", skin)
    extra_pivots: Dict[str, List[float]] = {
        "peek_hand_L": peek_pv_L,
        "peek_hand_R": peek_pv_R,
    }

    layers: Dict[str, np.ndarray] = {
        "chair_back": chair_back_rgba,
        "tail": tail_rgba,
        "hair_back": hair_back_rgba,
        "torso_body": torso_rgba,
        "head_base": head_base_rgba,
        "eye_iris_L": eye_parts["eye_iris_L"],
        "eye_iris_R": eye_parts["eye_iris_R"],
        "eye_lids_mask": eye_parts["eye_lids_mask"],
        "eyes_blink": eyes_blink_rgba,
        "face_happy": face_happy_rgba,
        "ear_left": ear_l_rgba,
        "ear_right": ear_r_rgba,
        "ahoge": ahoge_rgba,
        "hair_lock_left": lock_l_rgba,
        "hair_lock_right": lock_r_rgba,
        "keyboard_fg": keyboard_fg,
        "arm_left_idle": arm_left_idle,
        "arm_left_tap": arm_left_tap,
        "arm_right_idle": arm_right_idle,
        "arm_right_tap": arm_right_tap,
        "peek_hand_L": peek_hand_L,
        "peek_hand_R": peek_hand_R,
    }

    # Real painted cursor-chase reach arms (modest only; academy uses overlay_v8's real-sleeve tilt fallback)
    if skin == "modest" and reach_rgba is not None:
        rr = reach_rgba[:, :, 0].astype(np.float32)
        rg = reach_rgba[:, :, 1].astype(np.float32)
        rb = reach_rgba[:, :, 2].astype(np.float32)
        yy, xx = np.mgrid[0:H, 0:W]
        is_rl_hair = (rb > 125.0) & (rr > 118.0) & ((rb - rg) > 12.0)
        rl_hair_cut = 1.0 - cv2.GaussianBlur(
            (is_rl_hair & (((xx > 362) & (yy < 620)) | ((xx > 218) & (yy > 618)) | ((xx > 282) & (yy < 528)))).astype(np.float32),
            (3, 3),
            0.7,
        )
        m_reach_l = (
            poly_mask(
                [
                    (100, 420), (144, 392), (186, 384), (218, 376), (254, 444), (294, 514),
                    (334, 506), (376, 498), (366, 545), (358, 590), (336, 620),
                    (288, 648), (235, 652), (145, 640), (142, 540), (132, 470), (100, 442),
                ],
                feather=4.5,
            )
            * rl_hair_cut
        )
        arm_left_reach = reach_rgba.copy()
        arm_left_reach[:, :, 3] = np.clip(arm_left_reach[:, :, 3].astype(np.float32) * m_reach_l, 0, 255).astype(np.uint8)
        arm_left_reach = _keep_largest_components(arm_left_reach, min_area=500)
        arm_right_reach = arm_left_reach[:, ::-1, :].copy()
        layers["arm_left_reach"] = arm_left_reach
        layers["arm_right_reach"] = arm_right_reach
        extra_pivots["arm_left_reach"] = [400, 526]
        extra_pivots["arm_right_reach"] = [624, 526]

    return layers, clean_base, extra_pivots


# ---------------------------------------------------------------------------
# v5 2048px HiDPI ArtMesh Synthesis & Clean Backfill Pipeline (modest skin)
# ---------------------------------------------------------------------------

def _draw_4pt_star_aa(
    canvas: np.ndarray,
    cx: float,
    cy: float,
    r_outer: float,
    r_inner: float,
    fill_rgb: Tuple[int, int, int],
    alpha_val: int = 255,
    outline_rgb: Optional[Tuple[int, int, int]] = None,
    outline_w: float = 0.0,
) -> None:
    """Render an anti-aliased concave 4-point star onto an RGBA canvas."""
    pad = int(np.ceil(r_outer + outline_w + 4))
    h, w = canvas.shape[:2]
    x0, y0 = max(0, int(cx) - pad), max(0, int(cy) - pad)
    x1, y1 = min(w, int(cx) + pad + 1), min(h, int(cy) + pad + 1)
    if x1 <= x0 or y1 <= y0:
        return
    # Build 8-point star polygon with curved pinched waist via 24 segments
    pts = []
    for k in range(4):
        a0 = k * (np.pi * 0.5) - np.pi * 0.5
        a_mid = a0 + np.pi * 0.25
        a1 = a0 + np.pi * 0.5
        p0 = np.array([cx + np.cos(a0) * r_outer, cy + np.sin(a0) * r_outer])
        pm = np.array([cx + np.cos(a_mid) * r_inner, cy + np.sin(a_mid) * r_inner])
        p1 = np.array([cx + np.cos(a1) * r_outer, cy + np.sin(a1) * r_outer])
        for t in np.linspace(0.0, 1.0, 7, endpoint=False):
            q = (1 - t) ** 2 * p0 + 2 * (1 - t) * t * pm + t ** 2 * p1
            pts.append(q)
    poly = np.array(pts, dtype=np.float32)

    ss = 4
    sw, sh = (x1 - x0) * ss, (y1 - y0) * ss
    mask_ss = np.zeros((sh, sw), dtype=np.uint8)
    poly_ss = np.round((poly - np.array([x0, y0])) * ss).astype(np.int32)
    cv2.fillPoly(mask_ss, [poly_ss], 255, lineType=cv2.LINE_AA)
    if outline_rgb is not None and outline_w > 0.0:
        out_ss = np.zeros((sh, sw), dtype=np.uint8)
        cv2.polylines(out_ss, [poly_ss], True, 255, thickness=max(1, int(round(outline_w * ss))), lineType=cv2.LINE_AA)
        out_cov = cv2.resize(out_ss, (x1 - x0, y1 - y0), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    else:
        out_cov = None

    cov = cv2.resize(mask_ss, (x1 - x0, y1 - y0), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    patch = np.zeros((y1 - y0, x1 - x0, 4), dtype=np.uint8)
    patch[:, :, :3] = np.array(fill_rgb, dtype=np.uint8)
    patch[:, :, 3] = np.clip(cov * float(alpha_val), 0, 255).astype(np.uint8)
    if out_cov is not None and outline_rgb is not None:
        op = np.zeros_like(patch)
        op[:, :, :3] = np.array(outline_rgb, dtype=np.uint8)
        op[:, :, 3] = np.clip(out_cov * float(alpha_val), 0, 255).astype(np.uint8)
        patch = alpha_over(patch, op)
    canvas[y0:y1, x0:x1] = alpha_over(canvas[y0:y1, x0:x1], patch)


def _draw_capsule_polyline(
    canvas: np.ndarray,
    pts: List[Tuple[float, float]],
    radius: float,
    color: Tuple[int, int, int, int],
) -> None:
    """Draw a smooth anti-aliased capsule stroke at 4x supersampling."""
    arr = np.array(pts, dtype=np.float32)
    pad = int(np.ceil(radius + 4))
    h, w = canvas.shape[:2]
    x0 = max(0, int(np.floor(arr[:, 0].min())) - pad)
    y0 = max(0, int(np.floor(arr[:, 1].min())) - pad)
    x1 = min(w, int(np.ceil(arr[:, 0].max())) + pad + 1)
    y1 = min(h, int(np.ceil(arr[:, 1].max())) + pad + 1)
    if x1 <= x0 or y1 <= y0:
        return
    ss = 4
    m_ss = np.zeros(((y1 - y0) * ss, (x1 - x0) * ss), dtype=np.uint8)
    pts_ss = np.round((arr - np.array([x0, y0])) * ss).astype(np.int32)
    thick = max(1, int(round(radius * 2.0 * ss)))
    if len(pts_ss) == 1:
        cv2.circle(m_ss, tuple(pts_ss[0]), max(1, int(round(radius * ss))), 255, -1, lineType=cv2.LINE_AA)
    else:
        cv2.polylines(m_ss, [pts_ss], False, 255, thickness=thick, lineType=cv2.LINE_AA)
    cov = cv2.resize(m_ss, (x1 - x0, y1 - y0), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    patch = np.zeros((y1 - y0, x1 - x0, 4), dtype=np.uint8)
    patch[:, :, :3] = np.array(color[:3], dtype=np.uint8)
    patch[:, :, 3] = np.clip(cov * float(color[3]), 0, 255).astype(np.uint8)
    canvas[y0:y1, x0:x1] = alpha_over(canvas[y0:y1, x0:x1], patch)


def _bezier_quad(p0: Tuple[float, float], p1: Tuple[float, float], p2: Tuple[float, float], n: int = 24) -> List[Tuple[float, float]]:
    ts = np.linspace(0.0, 1.0, n)
    a0, a1, a2 = np.array(p0, dtype=np.float32), np.array(p1, dtype=np.float32), np.array(p2, dtype=np.float32)
    pts = [((1 - t) ** 2 * a0 + 2 * (1 - t) * t * a1 + t ** 2 * a2) for t in ts]
    return [(float(p[0]), float(p[1])) for p in pts]


def _bezier_cubic(
    p0: Tuple[float, float],
    p1: Tuple[float, float],
    p2: Tuple[float, float],
    p3: Tuple[float, float],
    n: int = 32,
) -> List[Tuple[float, float]]:
    ts = np.linspace(0.0, 1.0, n)
    a0, a1, a2, a3 = [np.array(p, dtype=np.float32) for p in (p0, p1, p2, p3)]
    pts = [
        ((1 - t) ** 3 * a0 + 3 * (1 - t) ** 2 * t * a1 + 3 * (1 - t) * t ** 2 * a2 + t ** 3 * a3)
        for t in ts
    ]
    return [(float(p[0]), float(p[1])) for p in pts]


def _paint_clean_chair_back_v5(
    clean_base: np.ndarray,
    reach_rgba: Optional[np.ndarray],
    lt_rgba: np.ndarray,
    rt_rgba: np.ndarray,
) -> np.ndarray:
    """
    Build clean 2048x2048 chair_back with:
      - Symmetrical curved white-and-gold side bolsters & clean armrests (zero hair scraps or horizontal bands)
      - Curved inner bolster-contour blend (zero vertical seams on diamond quilting)
      - Shaded indigo velvet interior (#1a1e3e..#2a3164), bolster-contact AO, sculpted headrest
        cushion w/ lavender piping, diamond quilting stitches, and gold-lavender 4-point star emblem
      - Crisp dark outer ink rim & 8px nearest-opaque edge bleed (zero light fringe on #0e1120).
    """
    H2, W2 = 2048, 2048
    yy, xx = np.mgrid[0:H2, 0:W2].astype(np.float32)

    # 1. Symmetrical procedurally shaded 2k dark-indigo padded armrests + support brackets (connected cc=1, rounded bases!)
    arms_2k = np.zeros((H2, W2, 4), dtype=np.uint8)
    arm_ink = (28, 22, 62, 255)
    # Left armrest vertical post & padded bar connected solidly behind bolster
    bracket_l = [(512.0, 1420.0), (700.0, 1416.0), (700.0, 1506.0), (512.0, 1510.0)]
    post_l = [(492.0, 1408.0), (552.0, 1408.0), (552.0, 1506.0), (542.0, 1514.0), (502.0, 1514.0), (492.0, 1506.0)]
    pad_l = (
        _bezier_quad((314.0, 1438.0), (395.0, 1378.0), (534.0, 1376.0), 14)
        + _bezier_quad((534.0, 1376.0), (560.0, 1378.0), (558.0, 1416.0), 8)
        + _bezier_quad((558.0, 1416.0), (474.0, 1438.0), (422.0, 1496.0), 12)
        + [(414.0, 1510.0), (402.0, 1516.0), (308.0, 1516.0), (298.0, 1504.0), (298.0, 1472.0)]
    )

    def _armrest_rgb(lx: np.ndarray, ly: np.ndarray) -> np.ndarray:
        # Soft dark indigo cushion (#1a1e3e base -> #2c3368 top specular ridge)
        ridge = np.exp(-((ly - 1396.0 - (530.0 - lx) * 0.24) / 20.0) ** 2)
        ty_a = np.clip((ly - 1378.0) / 138.0, 0.0, 1.0)
        base = np.array([42.0, 48.0, 96.0]) * (1.0 - 0.36 * ty_a[:, :, None]) + np.array([22.0, 26.0, 56.0]) * (0.36 * ty_a[:, :, None])
        return base + np.array([24.0, 26.0, 46.0]) * ridge[:, :, None]

    arm_l_2k = np.zeros((H2, W2, 4), dtype=np.uint8)
    _draw_shaded_poly_2k(
        arm_l_2k,
        bracket_l,
        lambda lx, ly: np.broadcast_to(np.array([24.0, 28.0, 58.0]), lx.shape + (3,)).copy(),
        ink_color=arm_ink,
        ink_radius=2.4,
        closed_ink=True,
    )
    _draw_shaded_poly_2k(
        arm_l_2k,
        post_l,
        lambda lx, ly: np.broadcast_to(np.array([28.0, 32.0, 68.0]), lx.shape + (3,)).copy(),
        ink_color=arm_ink,
        ink_radius=2.6,
        closed_ink=True,
    )
    _draw_shaded_poly_2k(arm_l_2k, pad_l, _armrest_rgb, ink_color=arm_ink, ink_radius=2.6, closed_ink=True)
    # Subtle specular rim highlight along top of padded armrest
    _draw_capsule_polyline(
        arm_l_2k,
        _bezier_quad((332.0, 1442.0), (404.0, 1392.0), (522.0, 1392.0), 16),
        2.0,
        (114, 118, 178, 130),
    )
    arm_r_2k = arm_l_2k[:, ::-1, :].copy()
    arms_2k = alpha_over(arm_l_2k, arm_r_2k)

    # 2. Define symmetrical curved chair silhouette & curved inner bolster curves in 2k
    # Left outer bolster wing curve (y: 350 -> 1350 in 2k) and inner bolster seam curve
    t_b = np.linspace(0.0, 1.0, 48)
    # Outer edge: (636,390) -> swells to x=456 at y=740 -> tapers smoothly to (596,1336)
    bol_out_l = []
    bol_in_l = []
    for t in t_b:
        y = 350.0 + t * 1000.0
        # Smooth arch swelling outward around t=0.38 (y~730 = 365 in 1k)
        swell = np.sin(np.pi * (t ** 0.82))
        xo = 656.0 - 208.0 * swell - 40.0 * t
        xi = 674.0 - 52.0 * np.sin(np.pi * t) - 28.0 * t
        bol_out_l.append((float(xo), float(y)))
        bol_in_l.append((float(xi), float(y)))
    bol_out_r = [(2048.0 - x, y) for x, y in bol_out_l]
    bol_in_r = [(2048.0 - x, y) for x, y in bol_in_l]

    # Top crown arch connecting left bolster top (656, 350) to right bolster top (1392, 350)
    crown_pts = [(float(x), float(y)) for x, y in zip(
        np.linspace(656.0, 1392.0, 56),
        172.0 + 178.0 * (np.abs(np.linspace(-1.0, 1.0, 56)) ** 2.25),
    )]
    # Full curved backrest interior polygon extending 18px under bolsters so zero seam gap appears!
    bol_mid_r = [(x + 18.0, y) for (x, y) in bol_in_r]
    bol_mid_l = [(x - 18.0, y) for (x, y) in bol_in_l]
    back_inner_poly = (
        crown_pts
        + bol_mid_r
        + [(1440.0, 1514.0), (608.0, 1514.0)]
        + list(reversed(bol_mid_l))
    )
    m_int = np.zeros((H2, W2), dtype=np.float32)
    cv2.fillPoly(m_int, [np.round(np.array(back_inner_poly)).astype(np.int32)], 1.0)
    m_int_feather = cv2.GaussianBlur(m_int, (9, 9), 2.0)

    # Distance strictly from the CURVED inner bolster contour + bottom edge (zero straight vertical lines!)
    inner_hard = (m_int > 0.5).astype(np.uint8)
    edge_dist = cv2.distanceTransform(inner_hard, cv2.DIST_L2, 5)

    # 3. Shaded Indigo Velvet Interior (#1a1e3e .. #2a3164)
    ty = np.clip((yy - 180.0) / 1330.0, 0.0, 1.0)
    nx = (xx - 1024.0) / 380.0
    ny = (yy - 680.0) / 560.0
    dome = np.exp(-0.65 * (nx ** 2 + 0.55 * ny ** 2))
    base_rgb = np.array([26.0, 30.0, 62.0]) * (0.88 + 0.16 * (1.0 - ty[:, :, None]))
    lit_rgb = np.array([44.0, 51.0, 104.0])
    velvet = base_rgb * (1.0 - 0.85 * dome[:, :, None]) + lit_rgb * (0.85 * dome[:, :, None])

    zenith = np.exp(-((yy - 210.0) / 70.0) ** 2) * np.clip(1.0 - (nx ** 2) * 0.6, 0.0, 1.0)
    velvet += np.array([12.0, 14.0, 26.0]) * zenith[:, :, None]

    # Smooth curved bolster-contact ambient occlusion gradient
    ao_curve = np.clip(edge_dist / 78.0, 0.0, 1.0)
    ao_bottom = np.clip((1514.0 - yy) / 86.0, 0.0, 1.0)
    ao = 0.64 + 0.36 * np.minimum(ao_curve, 0.70 + 0.30 * ao_bottom)
    velvet *= ao[:, :, None]

    # Fine diamond quilting stitches fading smoothly into the curved bolster AO (no vertical cuts!)
    u_d = (xx - 1024.0 + yy) / 88.0
    v_d = (xx - 1024.0 - yy) / 88.0
    du = np.abs(u_d - np.round(u_d)) * 88.0
    dv = np.abs(v_d - np.round(v_d)) * 88.0
    d_stitch = np.minimum(du, dv)
    quilt_zone = (
        np.clip((yy - 445.0) / 56.0, 0.0, 1.0)
        * np.clip((1450.0 - yy) / 64.0, 0.0, 1.0)
        * np.clip((edge_dist - 16.0) / 76.0, 0.0, 1.0)
    )
    crease = np.exp(-((d_stitch - 1.2) / 2.2) ** 2) * quilt_zone
    thread = np.exp(-((d_stitch + 1.4) / 1.4) ** 2) * quilt_zone
    node_d = np.hypot(du, dv)
    tuck = np.exp(-(node_d / 4.2) ** 2) * quilt_zone
    velvet = velvet * (1.0 - 0.24 * crease[:, :, None] - 0.30 * tuck[:, :, None]) + np.array([58.0, 66.0, 128.0]) * (0.28 * thread[:, :, None])

    interior_rgba = np.zeros((H2, W2, 4), dtype=np.uint8)
    interior_rgba[:, :, :3] = np.clip(velvet, 0, 255).astype(np.uint8)
    interior_rgba[:, :, 3] = np.clip(m_int_feather * 255.0, 0, 255).astype(np.uint8)

    # Lower celestial crest on main backrest (centered cx=1024, cy=790)
    crest_layer = np.zeros((H2, W2, 4), dtype=np.uint8)
    _draw_4pt_star_aa(crest_layer, 1024.0, 790.0, 48.0, 13.0, (176, 160, 218), alpha_val=105, outline_rgb=(218, 194, 138), outline_w=1.8)
    _draw_4pt_star_aa(crest_layer, 1024.0, 790.0, 28.0, 8.0, (222, 198, 142), alpha_val=125)
    for sx_off, sy_off, sr in [(-68, -28, 11), (68, -28, 11), (-56, 36, 9), (56, 36, 9)]:
        _draw_4pt_star_aa(crest_layer, 1024.0 + sx_off, 790.0 + sy_off, sr, sr * 0.28, (206, 186, 152), alpha_val=95)
    interior_rgba = alpha_over(interior_rgba, crest_layer)

    # 4. Sculpted Headrest Cushion + Lavender Piping + Centered Gold-Lavender 4-Point Star Emblem
    hr_cx, hr_cy = 1024.0, 326.0
    hr_rx, hr_ry = 228.0, 96.0
    hr_norm = ((np.abs(xx - hr_cx) / hr_rx) ** 2.6 + (np.abs(yy - hr_cy) / hr_ry) ** 2.6) ** (1.0 / 2.6)
    sh_norm = ((np.abs(xx - hr_cx) / (hr_rx + 14.0)) ** 2.6 + (np.abs(yy - (hr_cy + 18.0)) / (hr_ry + 12.0)) ** 2.6) ** (1.0 / 2.6)
    drop_sh = np.clip((1.06 - sh_norm) / 0.16, 0.0, 1.0) * 0.42
    interior_rgba[:, :, :3] = np.clip(interior_rgba[:, :, :3].astype(np.float32) * (1.0 - drop_sh[:, :, None]), 0, 255).astype(np.uint8)

    pillow_alpha = np.clip((1.01 - hr_norm) / 0.025, 0.0, 1.0)
    p_ny = np.clip((yy - (hr_cy - hr_ry)) / (2.0 * hr_ry), 0.0, 1.0)
    p_nx = (xx - hr_cx) / hr_rx
    p_dome = np.exp(-0.55 * (p_nx ** 2 + ((yy - (hr_cy - 14.0)) / (hr_ry * 0.85)) ** 2))
    fold_l = np.exp(-((xx - (hr_cx - 120.0)) / 18.0) ** 2) * np.exp(-((yy - hr_cy) / 62.0) ** 2)
    fold_r = np.exp(-((xx - (hr_cx + 120.0)) / 18.0) ** 2) * np.exp(-((yy - hr_cy) / 62.0) ** 2)
    p_rgb = (
        np.array([29.0, 34.0, 72.0]) * (1.0 - 0.65 * p_dome[:, :, None])
        + np.array([48.0, 56.0, 114.0]) * (0.65 * p_dome[:, :, None])
        - np.array([6.0, 6.0, 12.0]) * (p_ny[:, :, None] + 0.6 * (fold_l + fold_r)[:, :, None])
    )
    pillow = np.zeros((H2, W2, 4), dtype=np.uint8)
    pillow[:, :, :3] = np.clip(p_rgb, 0, 255).astype(np.uint8)
    pillow[:, :, 3] = np.clip(pillow_alpha * 255.0, 0, 255).astype(np.uint8)
    piping_band = np.exp(-((hr_norm - 0.965) / 0.015) ** 2)
    ink_band = np.exp(-((hr_norm - 1.0) / 0.014) ** 2)
    pip_rgba = np.zeros((H2, W2, 4), dtype=np.uint8)
    pip_rgba[:, :, :3] = np.array([154, 142, 212], dtype=np.uint8)
    pip_rgba[:, :, 3] = np.clip(piping_band * 220.0, 0, 255).astype(np.uint8)
    ink_rgba = np.zeros((H2, W2, 4), dtype=np.uint8)
    ink_rgba[:, :, :3] = np.array([28, 22, 62], dtype=np.uint8)
    ink_rgba[:, :, 3] = np.clip(ink_band * 245.0, 0, 255).astype(np.uint8)
    pillow = alpha_over(pillow, pip_rgba)
    pillow = alpha_over(pillow, ink_rgba)
    _draw_4pt_star_aa(pillow, hr_cx, hr_cy, 25.0, 7.2, (214, 188, 134), alpha_val=235, outline_rgb=(134, 122, 192), outline_w=1.8)
    _draw_4pt_star_aa(pillow, hr_cx - 46.0, hr_cy + 2.0, 9.0, 2.6, (166, 154, 218), alpha_val=205)
    _draw_4pt_star_aa(pillow, hr_cx + 46.0, hr_cy + 2.0, 9.0, 2.6, (166, 154, 218), alpha_val=205)
    interior_rgba = alpha_over(interior_rgba, pillow)

    # Top crown lavender piping & crisp dark plum outer rim
    _draw_capsule_polyline(interior_rgba, crown_pts, 4.0, (206, 198, 232, 235))
    _draw_capsule_polyline(interior_rgba, [(x, y - 3.0) for x, y in crown_pts], 2.8, (28, 22, 62, 255))

    # 5. Symmetrical Shaded White-and-Gold Curved Side Bolsters + Lower Indigo Wings (zero hair scraps!)
    bolsters_layer = np.zeros((H2, W2, 4), dtype=np.uint8)
    for is_right, (b_out, b_in) in enumerate([(bol_out_l, bol_in_l), (bol_out_r, bol_in_r)]):
        wing_poly = b_out + list(reversed(b_in))

        def _bolster_rgb(lx: np.ndarray, ly: np.ndarray, side_r: bool = bool(is_right)) -> np.ndarray:
            t_v = np.clip((ly - 350.0) / 1000.0, 0.0, 1.0)
            # Horizontal position across bolster width (~0 outer .. ~1 inner)
            dist_center = np.abs(lx - 1024.0)
            u_lat = np.clip((dist_center - 355.0) / 200.0, 0.0, 1.0)
            # Soft cool-ivory upper/mid bolster cushion transitioning smoothly below y=1040 into deep indigo base
            ivory_hi = np.array([248.0, 246.0, 253.0])
            ivory_sh = np.array([204.0, 198.0, 224.0])
            ivory = ivory_hi * (1.0 - 0.55 * u_lat[:, :, None]) + ivory_sh * (0.55 * u_lat[:, :, None])
            # Soft lower bolster indigo wrap transition (y=960..1180 smooth continuous gradient, no hard band!)
            lower_indigo = np.array([42.0, 46.0, 92.0]) * (1.0 - 0.25 * u_lat[:, :, None])
            wrap_t = np.clip((t_v - 0.58) / 0.22, 0.0, 1.0)
            wrap_s = wrap_t * wrap_t * (3.0 - 2.0 * wrap_t)
            return ivory * (1.0 - wrap_s[:, :, None]) + lower_indigo * wrap_s[:, :, None]

        _draw_shaded_poly_2k(bolsters_layer, wing_poly, _bolster_rgb, ink_color=(28, 22, 62, 255), ink_radius=2.6, closed_ink=True)
        # Subtle gold-champagne piping stripe running inside the bolster curve
        gold_pipe = [
            ((x_o * 0.22 + x_i * 0.78), (y_o * 0.22 + y_i * 0.78))
            for (x_o, y_o), (x_i, y_i) in zip(b_out[4:-8], b_in[4:-8])
        ]
        _draw_capsule_polyline(bolsters_layer, gold_pipe, 2.2, (208, 178, 122, 220))
        # Subtle 4-point star embroidery on bolster cushion
        star_x = 532.0 if not is_right else (2048.0 - 532.0)
        _draw_4pt_star_aa(bolsters_layer, star_x, 735.0, 15.0, 4.4, (214, 186, 130), alpha_val=215, outline_rgb=(132, 118, 180), outline_w=1.2)

    # Lower seat cross-bar tucked strictly inside inner bolster curve (zero boxy flaps sticking out!)
    seat_bar = np.zeros((H2, W2, 4), dtype=np.uint8)
    _draw_shaded_poly_2k(
        seat_bar,
        [(660.0, 1345.0), (1388.0, 1345.0), (1388.0, 1514.0), (660.0, 1514.0)],
        lambda lx, ly: (
            np.array([40.0, 45.0, 92.0]) * (1.0 - 0.35 * np.clip((ly - 1345.0) / 169.0, 0.0, 1.0)[:, :, None])
            + np.array([24.0, 28.0, 62.0]) * (0.35 * np.clip((ly - 1345.0) / 169.0, 0.0, 1.0)[:, :, None])
        ),
        ink_color=(28, 22, 62, 255),
        ink_radius=2.4,
        closed_ink=True,
    )

    # Combine armrest brackets -> seat bar -> interior velvet -> bolsters -> armrests
    out_2k = alpha_over(arms_2k, seat_bar)
    out_2k = alpha_over(out_2k, interior_rgba)
    out_2k = alpha_over(out_2k, bolsters_layer)
    # Re-apply foreground armrest pads cleanly on top of bolsters while keeping brackets tucked behind seat
    pad_only = arm_l_2k.copy()
    pad_only[:, 545:, 3] = 0
    pad_only_r = pad_only[:, ::-1, :].copy()
    out_2k = alpha_over(out_2k, alpha_over(pad_only, pad_only_r))
    out_2k = _fill_interior_holes(out_2k, max_hole_area=6000)
    out_2k = _keep_single_largest(out_2k)

    # Softly tighten outer boundary (preserve solid armrest brackets) & prevent pale halo on #0e1120
    a_f = out_2k[:, :, 3].astype(np.float32) / 255.0
    a_tight = np.clip((a_f - 0.08) / 0.92, 0.0, 1.0)
    out_2k[:, :, 3] = np.clip(a_tight * 255.0, 0, 255).astype(np.uint8)
    fg_solid = out_2k[:, :, 3] >= 210
    fg_dil = cv2.dilate(fg_solid.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
    outer_semi = (out_2k[:, :, 3] > 0) & (out_2k[:, :, 3] < 210) & fg_dil
    if np.any(outer_semi):
        cur = out_2k[outer_semi, :3].astype(np.float32)
        pale = np.max(cur, axis=1) > 105.0
        if np.any(pale):
            cur[pale] = np.array([28.0, 22.0, 62.0])
            out_2k[outer_semi, :3] = cur.astype(np.uint8)

    out_2k = _fill_interior_holes(out_2k, max_hole_area=6000)
    out_2k = _keep_single_largest(out_2k)
    return apply_edge_color_bleed(out_2k, radius=8, fringe_clean=True)


def _backfill_hair_back_v5(hair_back_1k: np.ndarray) -> np.ndarray:
    """
    Build symmetric, richly shaded cel-anime 2048x2048 hair_back with layered wavy lavender-pink
    curls, soft neck/head occlusion shadows, crisp #352754 ink contours, and zero ragged cutouts.
    """
    H2, W2 = 2048, 2048
    img, p = _new_qt_canvas(1024, 1024, ss=2)
    ink = QColor(53, 39, 84)  # #352754

    # Symmetrical full silhouette extending seamlessly under crown/head to y=200 (zero top hard cut!)
    hull = QPainterPath(QPointF(378, 208))
    hull.quadTo(QPointF(512, 188), QPointF(646, 208))
    hull.cubicTo(QPointF(718, 250), QPointF(756, 365), QPointF(746, 515))
    hull.cubicTo(QPointF(754, 576), QPointF(746, 636), QPointF(718, 658))
    hull.cubicTo(QPointF(692, 668), QPointF(674, 640), QPointF(660, 626))
    hull.cubicTo(QPointF(644, 662), QPointF(614, 670), QPointF(590, 650))
    hull.cubicTo(QPointF(564, 678), QPointF(532, 676), QPointF(512, 654))
    hull.cubicTo(QPointF(492, 676), QPointF(460, 678), QPointF(434, 650))
    hull.cubicTo(QPointF(410, 670), QPointF(380, 662), QPointF(364, 626))
    hull.cubicTo(QPointF(350, 640), QPointF(332, 668), QPointF(306, 658))
    hull.cubicTo(QPointF(278, 636), QPointF(270, 576), QPointF(278, 515))
    hull.cubicTo(QPointF(268, 365), QPointF(306, 250), QPointF(378, 208))
    hull.closeSubpath()

    hgrad = QLinearGradient(512, 205, 512, 678)
    hgrad.setColorAt(0.0, QColor(156, 140, 218))   # #9c8cda upper lavender
    hgrad.setColorAt(0.45, QColor(138, 120, 202))  # #8a78ca mid shadow
    hgrad.setColorAt(0.76, QColor(186, 142, 220))  # #ba8edc rose transition
    hgrad.setColorAt(1.0, QColor(238, 160, 228))   # #eea0e4 bright rose tips
    p.setBrush(hgrad)
    p.setPen(QPen(ink, 2.4, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    p.drawPath(hull)

    p.save()
    p.setClipPath(hull)
    # Soft cel shadow cast by head/neck/ears onto back hair
    neck_rg = QRadialGradient(512, 405, 208)
    neck_rg.setColorAt(0.0, QColor(62, 46, 114, 175))
    neck_rg.setColorAt(0.62, QColor(88, 68, 152, 95))
    neck_rg.setColorAt(1.0, QColor(88, 68, 152, 0))
    p.setBrush(neck_rg)
    p.setPen(Qt.PenStyle.NoPen)
    p.drawEllipse(QPointF(512, 405), 208, 175)

    # Symmetric multi-strand cel-shaded hair locks + pink tip glow + crisp dark inner creases
    for sgn in (-1.0, 1.0):
        for off_x, wave_x, tip_y in [(188.0, 22.0, 652.0), (132.0, 16.0, 666.0), (74.0, 10.0, 672.0)]:
            cx = 512.0 + sgn * off_x
            hl_p = QPainterPath(QPointF(cx - sgn * 8.0, 340.0))
            hl_p.cubicTo(
                QPointF(cx + sgn * wave_x, 445.0),
                QPointF(cx - sgn * wave_x * 0.7, 540.0),
                QPointF(cx + sgn * 4.0, tip_y - 26.0),
            )
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.setPen(QPen(QColor(242, 206, 255, 90), 8.5, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
            p.drawPath(hl_p)
            sh_p = QPainterPath(QPointF(cx + sgn * 6.0, 330.0))
            sh_p.cubicTo(
                QPointF(cx + sgn * (wave_x + 10.0), 450.0),
                QPointF(cx - sgn * (wave_x - 4.0), 545.0),
                QPointF(cx + sgn * 8.0, tip_y),
            )
            p.setPen(QPen(QColor(68, 50, 120, 135), 2.1, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
            p.drawPath(sh_p)

    # Soft luminous pink/violet rim highlights on side curls
    for sgn in (-1.0, 1.0):
        rim = QPainterPath(QPointF(512.0 + sgn * 214.0, 385.0))
        rim.cubicTo(QPointF(512.0 + sgn * 234.0, 480.0), QPointF(512.0 + sgn * 232.0, 560.0), QPointF(512.0 + sgn * 206.0, 636.0))
        p.setPen(QPen(QColor(250, 212, 252, 105), 5.0, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        p.drawPath(rim)
    p.restore()

    p.setBrush(Qt.BrushStyle.NoBrush)
    p.setPen(QPen(ink, 2.4, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    p.drawPath(hull)
    p.end()

    out_2k = _qt_to_rgba(img, W2, H2)
    out_2k = _fill_interior_holes(out_2k, max_hole_area=12000)
    out_2k = _keep_single_largest(out_2k)
    return apply_edge_color_bleed(out_2k, radius=8, fringe_clean=True)


def _fit_smooth_skin_field(idle_rgba: np.ndarray) -> np.ndarray:
    """
    Fit a smooth 2D quadratic warm-peach skin surface to verified clean face skin pixels
    (avoiding OpenCV inpaint gray artifacts).
    """
    rgb = idle_rgba[:, :, :3].astype(np.float32)
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)

    # Clean face skin samples: bright warm peach, excluding blush/hair/eyes/ink
    in_face = (xx >= 412) & (xx <= 612) & (yy >= 274) & (yy <= 424)
    pure_skin = (
        in_face
        & (idle_rgba[:, :, 3] > 230)
        & (r > 236) & (g > 206) & (b > 195)
        & ((r - b) >= 12) & ((r - b) <= 38)
        & ((r - g) <= 32)
    )
    sy, sx = np.where(pure_skin)
    if len(sx) < 50:
        return np.full((H, W, 3), [253.0, 229.0, 221.0], dtype=np.float32)

    nx = (sx.astype(np.float32) - 512.0) / 140.0
    ny = (sy.astype(np.float32) - 340.0) / 140.0
    A = np.column_stack([np.ones_like(nx), nx, ny, nx ** 2, nx * ny, ny ** 2])
    gx = (xx - 512.0) / 140.0
    gy = (yy - 340.0) / 140.0
    field = np.zeros((H, W, 3), dtype=np.float32)
    for c in range(3):
        coef, _, _, _ = np.linalg.lstsq(A, rgb[sy, sx, c], rcond=None)
        field[:, :, c] = coef[0] + coef[1] * gx + coef[2] * gy + coef[3] * gx ** 2 + coef[4] * gx * gy + coef[5] * gy ** 2
    # Gentle warm temple/forehead hairline depth shade toward top/sides (preserve warm peach G >= B)
    hair_shade = np.clip((260.0 - yy) / 110.0, 0.0, 1.0) * 0.45 + np.clip((np.abs(xx - 512.0) - 72.0) / 68.0, 0.0, 1.0) * 0.35
    field -= np.array([3.0, 12.0, 16.0]) * np.clip(hair_shade, 0.0, 1.0)[:, :, None]
    return np.clip(field, 200.0, 255.0)


def _build_v5_face_layers(
    idle_rgba: np.ndarray,
    bh_rgba: np.ndarray,
    bl_rgba: np.ndarray,
) -> Dict[str, np.ndarray]:
    """
    Build precision 2048x2048 face & eye layers:
      - head_base (clean rounded crown cranium, zero chair bolster scraps, zero rectangular cuts)
      - hair_bangs_front (curved crown dome w/ #352754 ink + bangs + full star hairpin, zero holes)
      - sclera_L/R, luminous heterochromia eye_iris_L/R, eye_highlight_L/R
      - refined master-matched eyelid_upper_L/R, delicate eyelid_lower_L/R, brow_L/R, blush
      - 5 cohesive cel-shaded mouth visemes: mouth_closed (:3), mouth_a, mouth_i, mouth_u, mouth_o
      - clean rounded-patch eyes_blink & face_happy (zero rectangular corner chunks)
    """
    H2, W2 = 2048, 2048
    skin_field_1k = _fit_smooth_skin_field(idle_rgba)

    # 1. Extract hair_bangs_front with smooth curved crown dome (NO rectangular crown cut, NO holes!)
    r, g, b = idle_rgba[:, :, 0].astype(np.float32), idle_rgba[:, :, 1].astype(np.float32), idle_rgba[:, :, 2].astype(np.float32)
    hsv = cv2.cvtColor(idle_rgba[:, :, :3], cv2.COLOR_RGB2HSV)
    is_skin = (r - b > 10.0) & (r > 188.0) & (g > 148.0)
    is_eye_white = (r > 224.0) & (g > 218.0) & (b > 226.0) & (hsv[:, :, 1] < 24)
    # Full star hairpin + companion stars region (up to x=682, y=286)
    is_hairpin = poly_mask([(574, 152), (682, 152), (682, 286), (574, 286)], feather=2.0) > 0.35
    # Include both saturated lavender hair AND bright specular lavender-white crown highlights
    is_lav_hair = (
        (b > 110.0)
        & ((b - g) > 10.0)
        & (hsv[:, :, 1] >= 22)
        & (hsv[:, :, 0] >= 106)
        & (hsv[:, :, 0] <= 156)
        & (~is_skin)
    )
    is_hair_hl = (b > 178.0) & (r > 165.0) & ((b - g) > 4.0) & (~is_skin)
    hair_core = (is_lav_hair | is_hair_hl | is_hairpin) & (idle_rgba[:, :, 3] > 20)
    near_hair = cv2.dilate(hair_core.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    is_dark_ink = np.max(idle_rgba[:, :, :3], axis=2) < 122
    in_eye_opening = (
        (ellipse_mask(453.5, 328.2, 31.5, 25.0, feather=1.5) > 0.42)
        | (ellipse_mask(568.5, 328.2, 31.5, 25.0, feather=1.5) > 0.42)
    )
    bangs_raw = (hair_core | (near_hair & is_dark_ink & (~in_eye_opening))) & (~is_skin) & (~is_eye_white) & (~in_eye_opening)

    # Smooth curved crown dome strictly following character hairline (zero chair headrest or bun rim!)
    bangs_dome_roi = poly_mask(
        [
            (338, 255), (344, 200), (366, 168), (402, 140), (446, 120),
            (512, 111), (578, 120), (622, 140), (658, 168), (680, 200),
            (686, 255), (686, 338), (634, 355), (595, 340), (565, 312),
            (530, 328), (494, 328), (459, 312), (429, 340), (390, 355), (338, 338),
        ],
        feather=3.0,
    )
    hairpin_roi = poly_mask([(574, 152), (682, 152), (682, 286), (574, 286)], feather=2.5)
    # Subtract the two bare forehead skin V-gaps where the painted eyebrow crosses over skin (not bangs hair!)
    forehead_gap_l = poly_mask([(457, 252), (464, 268), (471, 298), (466, 308), (420, 308), (424, 286), (446, 266)], feather=1.8)
    forehead_gap_r = poly_mask([(559, 256), (576, 269), (595, 290), (594, 308), (545, 308), (549, 292), (556, 272)], feather=1.8)
    bangs_roi = np.clip(np.maximum(bangs_dome_roi, hairpin_roi), 0.0, 1.0) * (1.0 - forehead_gap_l) * (1.0 - forehead_gap_r)
    bangs_soft = cv2.GaussianBlur(bangs_raw.astype(np.float32), (3, 3), 0.55)
    hair_bangs_1k = idle_rgba.copy()
    hair_bangs_1k[:, :, 3] = np.clip(hair_bangs_1k[:, :, 3].astype(np.float32) * bangs_roi * bangs_soft, 0, 255).astype(np.uint8)
    # Clean ONLY thin dark eyebrow ink marks on adjacent bangs strands outside V-gaps (never touch alpha!)
    yy_b, xx_b = np.mgrid[0:H, 0:W]
    b_rgb = hair_bangs_1k[:, :, :3].astype(np.float32)
    br, bg_c, bb = b_rgb[:, :, 0], b_rgb[:, :, 1], b_rgb[:, :, 2]
    in_brow_line_roi = (
        ((xx_b >= 412) & (xx_b <= 482) & (yy_b >= 260) & (yy_b <= 288))
        | ((xx_b >= 538) & (xx_b <= 596) & (yy_b >= 260) & (yy_b <= 288))
    )
    is_clean_lav = (
        (hair_bangs_1k[:, :, 3] > 210)
        & ((bb - br) > 12.0)
        & ((bb - bg_c) > 14.0)
        & (br > 130.0)
    )
    is_brow_ink = in_brow_line_roi & (hair_bangs_1k[:, :, 3] > 140) & (
        (np.max(b_rgb, axis=2) < 146.0)
        | ((br - bb > 2.0) & (np.max(b_rgb, axis=2) < 195.0))
    )
    if np.any(is_brow_ink) and np.any(is_clean_lav):
        brow_heal = (cv2.dilate(is_brow_ink.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & (hair_bangs_1k[:, :, 3] > 90)
        inv_clean = (~is_clean_lav).astype(np.uint8)
        _, lbl_lav = cv2.distanceTransformWithLabels(inv_clean, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
        sy_l, sx_l = np.where(is_clean_lav)
        idx_l = np.clip(lbl_lav.astype(np.int64) - 1, 0, len(sy_l) - 1)
        nearest_lav = hair_bangs_1k[sy_l[idx_l], sx_l[idx_l], :3]
        hair_bangs_1k[brow_heal, :3] = nearest_lav[brow_heal]
    # Strip tiny isolated dark eyelash specks only right next to open eye apertures (y=298..348)
    lash_zone = (
        ((xx_b >= 410) & (xx_b <= 495) & (yy_b >= 298) & (yy_b <= 348))
        | ((xx_b >= 528) & (xx_b <= 604) & (yy_b >= 298) & (yy_b <= 348))
    )
    stray_lash = lash_zone & (np.max(b_rgb, axis=2) < 105.0) & ((bb - bg_c) < 12.0)
    hair_bangs_1k[stray_lash, 3] = 0
    hair_bangs_1k = _fill_interior_holes(hair_bangs_1k, max_hole_area=6000)
    hair_bangs_1k = _keep_largest_components(hair_bangs_1k, min_area=90)
    hair_bangs_2k = upscale_hidpi_crisp(hair_bangs_1k, 2.0, sharpen_amount=0.24, bleed_radius=8)
    # Paint crisp #352754 dark-violet crown dome ink outline across top of bangs (2k coords)
    crown_arc_2k = (
        _bezier_quad((432.0 * 2.0, 126.0 * 2.0), (474.0 * 2.0, 113.0 * 2.0), (512.0 * 2.0, 112.0 * 2.0), 16)
        + _bezier_quad((512.0 * 2.0, 112.0 * 2.0), (550.0 * 2.0, 113.0 * 2.0), (592.0 * 2.0, 126.0 * 2.0), 16)
    )
    _draw_capsule_polyline(hair_bangs_2k, crown_arc_2k, 2.2, (53, 39, 84, 255))
    hair_bangs_2k = _finalize_2k_layer(hair_bangs_2k, single_cc=False, min_area=160, max_hole_area=14000, fringe_clean=True)

    # 2. Clean head_base with rounded crown cranium & zero chair bolster / ear-base scraps behind twin buns!
    m_head = poly_mask(
        [
            (322, 212), (336, 178), (376, 160), (412, 138), (450, 118), (512, 112),
            (574, 118), (612, 138), (648, 160), (688, 178), (702, 212),
            (704, 268), (692, 315), (618, 392), (554, 426), (528, 433), (496, 433), (470, 426),
            (406, 392), (332, 315), (320, 268),
        ],
        feather=3.0,
    )
    yy1, xx1 = np.mgrid[0:H, 0:W]
    hr_i, hg_i, hb_i = idle_rgba[:, :, 0].astype(np.float32), idle_rgba[:, :, 1].astype(np.float32), idle_rgba[:, :, 2].astype(np.float32)
    # Remove dark navy/gold chair rim arcs behind upper twin buns/ears & lower sides
    is_chair_arc = (
        ((np.max(idle_rgba[:, :, :3], axis=2) < 98) | ((hr_i > 160) & (hg_i > 140) & (hb_i < 150) & (hr_i - hb_i > 22)))
        & (
            ((yy1 > 246) & ((xx1 < 334) | (xx1 > 690)))
            | ((yy1 < 192) & ((xx1 < 395) | (xx1 > 629)))
        )
    )
    head_1k = idle_rgba.copy()
    head_1k[:, :, 3] = np.clip(
        head_1k[:, :, 3].astype(np.float32) * m_head * (1.0 - cv2.GaussianBlur(is_chair_arc.astype(np.float32), (3, 3), 0.6)),
        0,
        255,
    ).astype(np.uint8)
    head_1k = _fill_interior_holes(head_1k, max_hole_area=4000)
    head_1k = _strip_cyan_fringe(head_1k, hard_strip=True)
    head_1k = _keep_single_largest(head_1k)

    # Paint smooth warm-peach forehead/face skin behind extracted bangs + remove eyes/brows/mouth/nose-specks cleanly
    forehead_skin_oval = ellipse_mask(512.0, 232.0, 122.0, 80.0, feather=18.0)
    eye_l_clean = ellipse_mask(453.5, 322.0, 48.0, 45.0, feather=12.0)
    eye_r_clean = ellipse_mask(568.5, 322.0, 48.0, 45.0, feather=12.0)
    mouth_clean = ellipse_mask(512.0, 384.0, 34.0, 18.0, feather=7.0)
    nose_clean = ellipse_mask(512.0, 360.0, 24.0, 18.0, feather=6.0)
    blush_clean = (
        ellipse_mask(452.0, 360.0, 32.0, 16.0, feather=8.0) * 0.78
        + ellipse_mask(572.0, 360.0, 32.0, 16.0, feather=8.0) * 0.78
    )
    skin_replace = np.clip(
        np.maximum.reduce([forehead_skin_oval, eye_l_clean, eye_r_clean, mouth_clean, nose_clean, blush_clean]),
        0.0,
        1.0,
    )
    jaw_ink = (np.max(head_1k[:, :, :3], axis=2) < 96) & (
        (poly_mask([(386, 355), (470, 434), (554, 434), (638, 355), (620, 355), (550, 422), (474, 422), (404, 355)], feather=0.0) > 0.5)
    )
    skin_replace[jaw_ink] = 0.0
    sr = skin_replace[:, :, None]
    head_1k[:, :, :3] = np.clip(head_1k[:, :, :3].astype(np.float32) * (1.0 - sr) + skin_field_1k * sr, 0, 255).astype(np.uint8)
    head_base_2k = upscale_hidpi_crisp(head_1k, 2.0, sharpen_amount=0.22, bleed_radius=8)

    skin_2k = cv2.resize(skin_field_1k, (W2, H2), interpolation=cv2.INTER_LINEAR)

    # 3. Synthesize Sclera, Master-Matched Heterochromia Irises, Highlights, Eyelids, Brows at 2048x2048
    yy2, xx2 = np.mgrid[0:H2, 0:W2].astype(np.float32)
    eye_centers = [("L", 453.5 * 2.0, 328.2 * 2.0), ("R", 568.5 * 2.0, 328.2 * 2.0)]
    out_layers: Dict[str, np.ndarray] = {
        "head_base": head_base_2k,
        "hair_bangs_front": hair_bangs_2k,
    }

    for side, cx, cy in eye_centers:
        # 3a. Sclera (warm pearl-ivory w/ soft lavender upper-lid cast shadow)
        s_rx, s_ry = 56.0, 48.0
        s_dist = np.sqrt(((xx2 - cx) / s_rx) ** 2 + ((yy2 - cy) / s_ry) ** 2)
        s_alpha = np.clip((1.02 - s_dist) / 0.04, 0.0, 1.0)
        lid_curve_y = cy - s_ry * 0.82 + ((xx2 - cx) / s_rx) ** 2 * 16.0
        sh_t = np.clip(1.0 - (yy2 - lid_curve_y) / 36.0, 0.0, 1.0)
        s_rgb = (
            np.array([255.0, 249.0, 252.0]) * (1.0 - sh_t[:, :, None])
            + np.array([220.0, 212.0, 238.0]) * sh_t[:, :, None]
        )
        sclera = np.zeros((H2, W2, 4), dtype=np.uint8)
        sclera[:, :, :3] = np.clip(s_rgb, 0, 255).astype(np.uint8)
        sclera[:, :, 3] = np.clip(s_alpha * 255.0, 0, 255).astype(np.uint8)
        out_layers[f"sclera_{side}"] = apply_edge_color_bleed(sclera, radius=8, fringe_clean=False)

        # 3b. Luminous Cel-Shaded Heterochromia Iris
        ir_rx, ir_ry = 54.0, 56.0
        ir_dist = np.sqrt(((xx2 - cx) / ir_rx) ** 2 + ((yy2 - cy) / ir_ry) ** 2)
        ir_alpha = np.clip((1.03 - ir_dist) / 0.05, 0.0, 1.0)
        dy_n = (yy2 - cy) / ir_ry
        dx_n = (xx2 - cx) / ir_rx
        ang = np.arctan2(dy_n, dx_n)
        rays = 0.5 + 0.5 * np.sin(ang * 24.0 + np.sin(ang * 7.0) * 0.8)

        if side == "L":
            c_rim = np.array([62.0, 20.0, 58.0])
            c_top = np.array([98.0, 22.0, 74.0])
            c_mid = np.array([218.0, 72.0, 152.0])
            c_bot = np.array([255.0, 186.0, 224.0])
            c_pup = np.array([54.0, 10.0, 46.0])
            c_star = (255, 228, 244)
        else:
            c_rim = np.array([68.0, 36.0, 14.0])
            c_top = np.array([122.0, 62.0, 16.0])
            c_mid = np.array([218.0, 144.0, 42.0])
            c_bot = np.array([255.0, 230.0, 142.0])
            c_pup = np.array([60.0, 26.0, 8.0])
            c_star = (255, 248, 210)

        v_t = np.clip((dy_n + 0.78) / 1.62, 0.0, 1.0)
        ir_rgb = (
            c_top * np.clip(1.0 - v_t * 1.85, 0.0, 1.0)[:, :, None]
            + c_mid * np.clip(1.0 - np.abs(v_t * 2.0 - 1.0), 0.0, 1.0)[:, :, None]
            + c_bot * np.clip(v_t * 1.85 - 0.85, 0.0, 1.0)[:, :, None]
        )
        # Upper deep cel-shadow band matching anime jewel eyes
        upper_band = np.clip((-dy_n - 0.12) / 0.45, 0.0, 1.0) * 0.35
        ir_rgb = ir_rgb * (1.0 - upper_band[:, :, None]) + c_top * upper_band[:, :, None]
        # Radial iris striations & glowing lower crescent
        ir_rgb += rays[:, :, None] * 16.0 * np.clip(1.0 - np.abs(ir_dist - 0.60) * 3.0, 0.0, 1.0)[:, :, None]
        cres = np.exp(-((ir_dist - 0.66) / 0.17) ** 2) * np.clip((dy_n - 0.22) / 0.55, 0.0, 1.0)
        ir_rgb = ir_rgb * (1.0 - 0.52 * cres[:, :, None]) + c_bot * (0.52 * cres[:, :, None]) + np.array([22.0, 22.0, 22.0]) * cres[:, :, None]
        # Crisp dark outer rim
        rim_w = np.clip((ir_dist - 0.82) / 0.12, 0.0, 1.0)
        ir_rgb = ir_rgb * (1.0 - rim_w[:, :, None]) + c_rim * rim_w[:, :, None]
        # Deep jewel pupil
        pup_d = np.sqrt(((xx2 - cx) / 15.5) ** 2 + ((yy2 - (cy - 1.0)) / 18.0) ** 2)
        pup_w = np.clip((1.05 - pup_d) / 0.16, 0.0, 1.0)
        ir_rgb = ir_rgb * (1.0 - pup_w[:, :, None]) + c_pup * pup_w[:, :, None]

        iris = np.zeros((H2, W2, 4), dtype=np.uint8)
        iris[:, :, :3] = np.clip(ir_rgb, 0, 255).astype(np.uint8)
        iris[:, :, 3] = np.clip(ir_alpha * 255.0, 0, 255).astype(np.uint8)
        _draw_4pt_star_aa(iris, cx + 1.0, cy + 2.0, 10.5, 3.2, c_star, alpha_val=175)
        out_layers[f"eye_iris_{side}"] = apply_edge_color_bleed(iris, radius=8, fringe_clean=False)

        # 3c. Separate Eye Specular Catchlights + Bottom Crescent Glint
        hl = np.zeros((H2, W2, 4), dtype=np.uint8)
        h1_x, h1_y = cx - 18.5, cy - 12.0
        cs, sn = np.cos(-0.35), np.sin(-0.35)
        rx1 = (xx2 - h1_x) * cs - (yy2 - h1_y) * sn
        ry1 = (xx2 - h1_x) * sn + (yy2 - h1_y) * cs
        d1 = np.sqrt((rx1 / 12.2) ** 2 + (ry1 / 14.0) ** 2)
        a1 = np.clip((1.06 - d1) / 0.22, 0.0, 1.0)
        d2 = np.sqrt(((xx2 - (cx + 18.0)) / 5.8) ** 2 + ((yy2 - (cy + 13.0)) / 5.8) ** 2)
        a2 = np.clip((1.06 - d2) / 0.22, 0.0, 1.0)
        cres_d = np.sqrt(((xx2 - cx) / 26.0) ** 2 + ((yy2 - (cy + 18.0)) / 14.0) ** 2)
        cres_arc = np.exp(-((cres_d - 0.92) / 0.14) ** 2) * np.clip((yy2 - (cy + 16.0)) / 10.0, 0.0, 1.0) * 0.78
        hl_a = np.clip(np.maximum.reduce([a1 * 0.98, a2 * 0.94, cres_arc]), 0.0, 1.0)
        tint = np.array([255.0, 232.0, 246.0]) if side == "L" else np.array([255.0, 248.0, 222.0])
        hl_rgb = np.array([255.0, 255.0, 255.0]) * (1.0 - cres_arc[:, :, None]) + tint * cres_arc[:, :, None]
        hl[:, :, :3] = np.clip(hl_rgb, 0, 255).astype(np.uint8)
        hl[:, :, 3] = np.clip(hl_a * 255.0, 0, 255).astype(np.uint8)
        out_layers[f"eye_highlight_{side}"] = apply_edge_color_bleed(hl, radius=8, fringe_clean=False)

        # 3d. Upper Eyelid (master-matched graceful cat-eye arch hugging top of iris!)
        sgn = 1.0 if side == "L" else -1.0
        x_rel = xx2 - cx
        u_span = 56.0
        t_x = np.clip(x_rel / u_span, -1.25, 1.25)
        lash_base_y = cy - 38.0 + 25.5 * (t_x ** 2) + 3.5 * sgn * t_x
        lid_arch_h = 26.0 * np.clip(1.0 - (x_rel / 66.0) ** 2, 0.0, 1.0)
        x_fold_mask = np.clip((68.0 - np.abs(x_rel)) / 8.0, 0.0, 1.0)
        y_top_fade = np.clip((yy2 - (lash_base_y - lid_arch_h)) / 10.0, 0.0, 1.0)
        y_bot_cut = np.clip((lash_base_y - 1.5 - yy2) / 3.0, 0.0, 1.0)
        lid_skin_a = x_fold_mask * y_top_fade * y_bot_cut
        upper_lid = np.zeros((H2, W2, 4), dtype=np.uint8)
        upper_lid[:, :, :3] = np.clip(skin_2k, 0, 255).astype(np.uint8)
        upper_lid[:, :, 3] = np.clip(lid_skin_a * 255.0, 0, 255).astype(np.uint8)

        fold_pts = []
        for u in np.linspace(-0.82, 0.82, 28):
            px = cx + u * u_span
            py = cy - 49.0 + 22.0 * (u ** 2) + 2.8 * sgn * u
            fold_pts.append((float(px), float(py)))
        _draw_capsule_polyline(upper_lid, fold_pts, 1.15, (158, 124, 146, 135))

        lash_pts = []
        for u in np.linspace(-1.05, 1.00, 40):
            px = cx + u * u_span
            py = cy - 38.0 + 25.5 * (u ** 2) + 3.5 * sgn * u
            lash_pts.append((float(px), float(py)))
        for idx in range(len(lash_pts) - 1):
            u_mid = -1.05 + (idx + 0.5) * (2.05 / (len(lash_pts) - 1))
            thick = 3.0 + 3.8 * np.exp(-((u_mid + 0.14 * sgn) / 0.70) ** 2)
            _draw_capsule_polyline(upper_lid, [lash_pts[idx], lash_pts[idx + 1]], thick, (43, 29, 71, 255))
        wing_pts = [
            (cx - sgn * 54.0, cy - 12.0),
            (cx - sgn * 66.0, cy - 18.0),
            (cx - sgn * 73.0, cy - 25.0),
        ]
        _draw_capsule_polyline(upper_lid, wing_pts, 2.3, (43, 29, 71, 248))
        out_layers[f"eyelid_upper_{side}"] = apply_edge_color_bleed(upper_lid, radius=8, fringe_clean=True)

        # 3e. Lower Eyelid (delicate tapered lower accent + subtle skin fold, zero heavy U-ring)
        l_span = 50.0
        tl_x = np.clip(x_rel / l_span, -1.25, 1.25)
        low_lash_y = cy + 41.5 - 13.0 * (tl_x ** 2)
        low_depth = 14.0 * np.clip(1.0 - (x_rel / 56.0) ** 2, 0.0, 1.0)
        xl_mask = np.clip((58.0 - np.abs(x_rel)) / 8.0, 0.0, 1.0)
        yl_top = np.clip((yy2 - (low_lash_y + 0.5)) / 3.0, 0.0, 1.0)
        yl_bot = np.clip(((low_lash_y + low_depth) - yy2) / 8.0, 0.0, 1.0)
        lower_lid = np.zeros((H2, W2, 4), dtype=np.uint8)
        lower_lid[:, :, :3] = np.clip(skin_2k, 0, 255).astype(np.uint8)
        lower_lid[:, :, 3] = np.clip(xl_mask * yl_top * yl_bot * 255.0, 0, 255).astype(np.uint8)
        low_pts = [(float(cx + u * 38.0), float(cy + 41.5 - 9.0 * (u ** 2))) for u in np.linspace(-0.62, 0.62, 20)]
        for idx in range(len(low_pts) - 1):
            t_l = idx / max(1, len(low_pts) - 2)
            r_l = 0.8 + 0.9 * np.sin(t_l * np.pi)
            _draw_capsule_polyline(lower_lid, [low_pts[idx], low_pts[idx + 1]], r_l, (88, 54, 86, 195))
        out_layers[f"eyelid_lower_{side}"] = apply_edge_color_bleed(lower_lid, radius=8, fringe_clean=True)

        # 3f. Delicate Arched Anime Eyebrows (#4b316e softly readable over bangs!)
        brow = np.zeros((H2, W2, 4), dtype=np.uint8)
        brow_pts = _bezier_quad(
            (cx - sgn * 50.0, cy - 72.0),
            (cx - sgn * 6.0, cy - 90.0),
            (cx + sgn * 46.0, cy - 78.0),
            n=28,
        )
        for idx in range(len(brow_pts) - 1):
            t_b = idx / max(1, len(brow_pts) - 2)
            r_b = 2.0 + 2.0 * np.sin(t_b * np.pi)
            _draw_capsule_polyline(brow, [brow_pts[idx], brow_pts[idx + 1]], r_b, (68, 45, 102, 225))
        out_layers[f"brow_{side}"] = apply_edge_color_bleed(brow, radius=8, fringe_clean=True)

    # 4. Translucent Peach-Rose Cheek Blush (ParamCheek)
    blush = np.zeros((H2, W2, 4), dtype=np.uint8)
    for cx_b, cy_b in [(446.0 * 2.0, 359.0 * 2.0), (577.0 * 2.0, 359.0 * 2.0)]:
        bd = np.sqrt(((xx2 - cx_b) / 56.0) ** 2 + ((yy2 - cy_b) / 26.0) ** 2)
        ba = np.exp(-1.7 * (bd ** 2)) * 0.56
        b_patch = np.zeros((H2, W2, 4), dtype=np.uint8)
        b_patch[:, :, :3] = np.array([255, 146, 166], dtype=np.uint8)
        b_patch[:, :, 3] = np.clip(ba * 255.0, 0, 255).astype(np.uint8)
        blush = alpha_over(blush, b_patch)
        for dx_h in (-22.0, 0.0, 22.0):
            _draw_capsule_polyline(
                blush,
                [(cx_b + dx_h - 6.0, cy_b + 8.0), (cx_b + dx_h + 6.0, cy_b - 8.0)],
                1.8,
                (255, 118, 144, 155),
            )
    out_layers["blush"] = apply_edge_color_bleed(blush, radius=8, fringe_clean=False)

    # 5. Cohesive 5 Mouth Visemes (exact ink #3b2442)
    mx, my = 1023.0, 770.0
    ink = (59, 36, 66, 255)
    sw_r = 2.45

    # 5a. mouth_closed (:3 cat mouth)
    m_closed = np.zeros((H2, W2, 4), dtype=np.uint8)
    cat_l = _bezier_cubic((mx - 42.0, my - 3.0), (mx - 33.0, my + 10.0), (mx - 10.0, my + 10.0), (mx, my - 2.0), n=28)
    cat_r = _bezier_cubic((mx, my - 2.0), (mx + 10.0, my + 10.0), (mx + 33.0, my + 10.0), (mx + 42.0, my - 3.0), n=28)
    _draw_capsule_polyline(m_closed, cat_l, sw_r, ink)
    _draw_capsule_polyline(m_closed, cat_r, sw_r, ink)
    out_layers["mouth_closed"] = apply_edge_color_bleed(m_closed, radius=8, fringe_clean=False)

    def _render_filled_mouth(poly_pts: List[Tuple[float, float]], tongue_center: Tuple[float, float], tongue_r: Tuple[float, float], has_teeth: bool = False) -> np.ndarray:
        m = np.zeros((H2, W2, 4), dtype=np.uint8)
        arr = np.array(poly_pts, dtype=np.float32)
        x0 = max(0, int(arr[:, 0].min()) - 14)
        y0 = max(0, int(arr[:, 1].min()) - 14)
        x1 = min(W2, int(arr[:, 0].max()) + 15)
        y1 = min(H2, int(arr[:, 1].max()) + 15)
        ss = 4
        mask_ss = np.zeros(((y1 - y0) * ss, (x1 - x0) * ss), dtype=np.uint8)
        cv2.fillPoly(mask_ss, [np.round((arr - np.array([x0, y0])) * ss).astype(np.int32)], 255, lineType=cv2.LINE_AA)
        cov = cv2.resize(mask_ss, (x1 - x0, y1 - y0), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
        ly, lx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
        ty_m = np.clip((ly - arr[:, 1].min()) / max(1.0, arr[:, 1].max() - arr[:, 1].min()), 0.0, 1.0)
        cav_rgb = (
            np.array([178.0, 68.0, 94.0]) * (1.0 - ty_m[:, :, None])
            + np.array([236.0, 110.0, 128.0]) * ty_m[:, :, None]
        )
        td = np.sqrt(((lx - tongue_center[0]) / tongue_r[0]) ** 2 + ((ly - tongue_center[1]) / tongue_r[1]) ** 2)
        t_mix = np.clip((1.05 - td) / 0.25, 0.0, 1.0)
        cav_rgb = cav_rgb * (1.0 - t_mix[:, :, None]) + np.array([255.0, 156.0, 174.0]) * t_mix[:, :, None]
        if has_teeth:
            teeth_mix = np.clip((arr[:, 1].min() + 11.0 - ly) / 3.0, 0.0, 1.0)
            cav_rgb = cav_rgb * (1.0 - teeth_mix[:, :, None]) + np.array([255.0, 248.0, 250.0]) * teeth_mix[:, :, None]
        m[y0:y1, x0:x1, :3] = np.clip(cav_rgb, 0, 255).astype(np.uint8)
        m[y0:y1, x0:x1, 3] = np.clip(cov * 255.0, 0, 255).astype(np.uint8)
        closed_pts = poly_pts + [poly_pts[0]]
        _draw_capsule_polyline(m, closed_pts, sw_r, ink)
        return apply_edge_color_bleed(m, radius=8, fringe_clean=False)

    poly_a = (
        _bezier_quad((mx - 42.0, my - 12.0), (mx, my - 18.0), (mx + 42.0, my - 12.0), 22)
        + _bezier_cubic((mx + 42.0, my - 12.0), (mx + 38.0, my + 24.0), (mx + 18.0, my + 34.0), (mx, my + 34.0), 18)
        + _bezier_cubic((mx, my + 34.0), (mx - 18.0, my + 34.0), (mx - 38.0, my + 24.0), (mx - 42.0, my - 12.0), 18)
    )
    out_layers["mouth_a"] = _render_filled_mouth(poly_a, (mx, my + 22.0), (26.0, 14.0), has_teeth=False)

    poly_i = (
        _bezier_quad((mx - 46.0, my - 6.0), (mx, my - 11.0), (mx + 46.0, my - 6.0), 22)
        + _bezier_cubic((mx + 46.0, my - 6.0), (mx + 36.0, my + 16.0), (mx + 18.0, my + 20.0), (mx, my + 20.0), 18)
        + _bezier_cubic((mx, my + 20.0), (mx - 18.0, my + 20.0), (mx - 36.0, my + 16.0), (mx - 46.0, my - 6.0), 18)
    )
    out_layers["mouth_i"] = _render_filled_mouth(poly_i, (mx, my + 13.0), (24.0, 9.0), has_teeth=True)

    ts_u = np.linspace(0.0, 2.0 * np.pi, 40, endpoint=False)
    poly_u = [(float(mx + np.cos(t) * 14.0), float(my + 4.0 + np.sin(t) * 12.0)) for t in ts_u]
    out_layers["mouth_u"] = _render_filled_mouth(poly_u, (mx, my + 8.0), (9.0, 6.0), has_teeth=False)

    poly_o = [(float(mx + np.cos(t) * 20.0), float(my + 6.0 + np.sin(t) * 23.0)) for t in ts_u]
    out_layers["mouth_o"] = _render_filled_mouth(poly_o, (mx, my + 16.0), (13.0, 10.0), has_teeth=False)

    # 6. Clean eyelid & expression overlays (zero rectangular skin/hair chunks!)
    lids_2k = np.zeros((H2, W2, 4), dtype=np.uint8)
    for side in ("L", "R"):
        lids_2k = alpha_over(lids_2k, out_layers[f"eyelid_upper_{side}"])
        lids_2k = alpha_over(lids_2k, out_layers[f"eyelid_lower_{side}"])
    out_layers["eye_lids_mask"] = apply_edge_color_bleed(lids_2k, radius=8, fringe_clean=False)

    # Clean eyes_blink: solid warm-peach skin covers completely eclipsing sclera (zero pale white oval!) + closed lashes
    blink_2k = np.zeros((H2, W2, 4), dtype=np.uint8)
    blink_cov = np.zeros((H2, W2), dtype=np.float32)
    for side, cx, cy in eye_centers:
        d_el = np.sqrt(((xx2 - cx) / 76.0) ** 2 + ((yy2 - (cy - 1.0)) / 58.0) ** 2)
        blink_cov = np.maximum(blink_cov, np.clip((1.03 - d_el) / 0.16, 0.0, 1.0))
    blink_2k[:, :, :3] = np.clip(head_base_2k[:, :, :3].astype(np.float32) * 0.45 + skin_2k * 0.55, 0, 255).astype(np.uint8)
    blink_2k[:, :, 3] = np.clip(blink_cov * 255.0, 0, 255).astype(np.uint8)
    for side, cx, cy in eye_centers:
        sgn = 1.0 if side == "L" else -1.0
        cl_pts = []
        for u in np.linspace(-1.0, 1.0, 32):
            px = cx + u * 56.0
            py = cy + 12.0 - 12.0 * (1.0 - u ** 2) * 0.4 + 14.0 * (u ** 2)
            cl_pts.append((float(px), float(py)))
        for idx in range(len(cl_pts) - 1):
            u_m = -1.0 + (idx + 0.5) * (2.0 / (len(cl_pts) - 1))
            th = 3.2 + 3.4 * np.exp(-(u_m / 0.65) ** 2)
            _draw_capsule_polyline(blink_2k, [cl_pts[idx], cl_pts[idx + 1]], th, (43, 29, 71, 255))
        _draw_capsule_polyline(
            blink_2k,
            [(cx - sgn * 54.0, cy + 20.0), (cx - sgn * 66.0, cy + 15.0)],
            2.2,
            (43, 29, 71, 240),
        )
    out_layers["eyes_blink"] = apply_edge_color_bleed(blink_2k, radius=8, fringe_clean=True)

    # Clean face_happy: solid warm-peach skin eye/mouth covers completely eclipsing sclera + crisp ^ ^ happy arcs & :D fang smile
    happy_2k = np.zeros((H2, W2, 4), dtype=np.uint8)
    happy_cov = np.zeros((H2, W2), dtype=np.float32)
    for _, cx, cy in eye_centers:
        d_el = np.sqrt(((xx2 - cx) / 76.0) ** 2 + ((yy2 - (cy - 2.0)) / 58.0) ** 2)
        happy_cov = np.maximum(happy_cov, np.clip((1.03 - d_el) / 0.16, 0.0, 1.0))
    d_m = np.sqrt(((xx2 - mx) / 68.0) ** 2 + ((yy2 - (my + 6.0)) / 44.0) ** 2)
    happy_cov = np.maximum(happy_cov, np.clip((1.03 - d_m) / 0.16, 0.0, 1.0))
    happy_2k[:, :, :3] = np.clip(head_base_2k[:, :, :3].astype(np.float32) * 0.45 + skin_2k * 0.55, 0, 255).astype(np.uint8)
    happy_2k[:, :, 3] = np.clip(happy_cov * 255.0, 0, 255).astype(np.uint8)
    for side, cx, cy in eye_centers:
        sgn = 1.0 if side == "L" else -1.0
        hp_pts = []
        for u in np.linspace(-1.0, 1.0, 32):
            px = cx + u * 56.0
            py = cy - 22.0 + 28.0 * (u ** 2) + 2.0 * sgn * u
            hp_pts.append((float(px), float(py)))
        for idx in range(len(hp_pts) - 1):
            u_m = -1.0 + (idx + 0.5) * (2.0 / (len(hp_pts) - 1))
            th = 3.2 + 3.6 * np.exp(-(u_m / 0.65) ** 2)
            _draw_capsule_polyline(happy_2k, [hp_pts[idx], hp_pts[idx + 1]], th, (43, 29, 71, 255))
        _draw_capsule_polyline(
            happy_2k,
            [(cx - sgn * 54.0, cy + 2.0), (cx - sgn * 66.0, cy - 5.0)],
            2.2,
            (43, 29, 71, 240),
        )
    # Happy :D fang mouth
    happy_mouth = _render_filled_mouth(poly_a, (mx, my + 22.0), (26.0, 14.0), has_teeth=False)
    # Tiny cute anime fang on right corner
    _draw_capsule_polyline(happy_mouth, [(mx + 22.0, my - 13.0), (mx + 26.0, my - 3.0), (mx + 31.0, my - 12.0)], 1.8, (255, 250, 252, 255))
    happy_2k = alpha_over(happy_2k, happy_mouth)
    out_layers["face_happy"] = apply_edge_color_bleed(happy_2k, radius=8, fringe_clean=True)

    return out_layers


def _draw_shaded_poly_2k(
    canvas: np.ndarray,
    poly_pts: List[Tuple[float, float]],
    rgb_fn,
    ink_color: Tuple[int, int, int, int] = (42, 31, 77, 255),
    ink_radius: float = 2.4,
    closed_ink: bool = True,
    ink_pts: Optional[List[Tuple[float, float]]] = None,
) -> None:
    """Fill an anti-aliased 4x supersampled shaded shape and optional uniform-weight ink stroke."""
    arr = np.array(poly_pts, dtype=np.float32)
    pad = int(np.ceil(ink_radius + 8))
    h, w = canvas.shape[:2]
    x0 = max(0, int(np.floor(arr[:, 0].min())) - pad)
    y0 = max(0, int(np.floor(arr[:, 1].min())) - pad)
    x1 = min(w, int(np.ceil(arr[:, 0].max())) + pad + 1)
    y1 = min(h, int(np.ceil(arr[:, 1].max())) + pad + 1)
    if x1 <= x0 or y1 <= y0:
        return
    ss = 4
    m_ss = np.zeros(((y1 - y0) * ss, (x1 - x0) * ss), dtype=np.uint8)
    cv2.fillPoly(m_ss, [np.round((arr - np.array([x0, y0])) * ss).astype(np.int32)], 255, lineType=cv2.LINE_AA)
    cov = cv2.resize(m_ss, (x1 - x0, y1 - y0), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    ly, lx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
    fill_rgb = rgb_fn(lx, ly)
    patch = np.zeros((y1 - y0, x1 - x0, 4), dtype=np.uint8)
    patch[:, :, :3] = np.clip(fill_rgb, 0, 255).astype(np.uint8)
    patch[:, :, 3] = np.clip(cov * 255.0, 0, 255).astype(np.uint8)
    canvas[y0:y1, x0:x1] = alpha_over(canvas[y0:y1, x0:x1], patch)
    if ink_radius > 0.0:
        stroke_pts = ink_pts if ink_pts is not None else (poly_pts + [poly_pts[0]] if closed_ink else poly_pts)
        _draw_capsule_polyline(canvas, stroke_pts, ink_radius, ink_color)


def _paint_arm_fabric_fill(
    p: QPainter,
    path: QPainterPath,
    p0: np.ndarray,
    n: np.ndarray,
    half_w: float,
    u: np.ndarray,
    seg_len: float,
    is_academy: bool,
) -> None:
    p.save()
    p.setClipPath(path)
    g = QLinearGradient(QPointF(float(p0[0] - n[0] * half_w), float(p0[1] - n[1] * half_w)),
                        QPointF(float(p0[0] + n[0] * half_w), float(p0[1] + n[1] * half_w)))
    if is_academy:
        g.setColorAt(0.0, QColor("#d5daf2"))
        g.setColorAt(0.32, QColor("#edf0fc"))
        g.setColorAt(0.76, QColor("#fbfcff"))
        g.setColorAt(1.0, QColor("#ffffff"))
    else:
        g.setColorAt(0.0, QColor("#181b3e"))
        g.setColorAt(0.35, QColor("#272d61"))
        g.setColorAt(0.75, QColor("#394284"))
        g.setColorAt(1.0, QColor("#4d58a4"))
    p.fillPath(path, g)

    sh_band = QPainterPath()
    sh_band.moveTo(QPointF(float(p0[0] - u[0] * 30.0 - n[0] * (half_w + 10.0)), float(p0[1] - u[1] * 30.0 - n[1] * (half_w + 10.0))))
    sh_band.lineTo(QPointF(float(p0[0] - u[0] * 30.0 - n[0] * (half_w * 0.08)), float(p0[1] - u[1] * 30.0 - n[1] * (half_w * 0.08))))
    sh_band.quadTo(
        QPointF(float(p0[0] + u[0] * (seg_len * 0.50) - n[0] * (half_w * 0.28)), float(p0[1] + u[1] * (seg_len * 0.50) - n[1] * (half_w * 0.28))),
        QPointF(float(p0[0] + u[0] * (seg_len + 30.0) - n[0] * (half_w * 0.04)), float(p0[1] + u[1] * (seg_len + 30.0) - n[1] * (half_w * 0.04))),
    )
    sh_band.lineTo(QPointF(float(p0[0] + u[0] * (seg_len + 30.0) - n[0] * (half_w + 10.0)), float(p0[1] + u[1] * (seg_len + 30.0) - n[1] * (half_w + 10.0))))
    sh_band.closeSubpath()
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(QColor(170, 176, 224, 92) if is_academy else QColor(14, 16, 42, 118))
    p.drawPath(sh_band)

    rim_p = QPainterPath(QPointF(float(p0[0] + u[0] * 8.0 + n[0] * (half_w * 0.72)), float(p0[1] + u[1] * 8.0 + n[1] * (half_w * 0.72))))
    rim_p.quadTo(
        QPointF(float(p0[0] + u[0] * (seg_len * 0.5) + n[0] * (half_w * 0.80)), float(p0[1] + u[1] * (seg_len * 0.5) + n[1] * (half_w * 0.80))),
        QPointF(float(p0[0] + u[0] * (seg_len - 8.0) + n[0] * (half_w * 0.72)), float(p0[1] + u[1] * (seg_len - 8.0) + n[1] * (half_w * 0.72))),
    )
    p.setBrush(Qt.BrushStyle.NoBrush)
    rim_col = QColor(255, 255, 255, 195) if is_academy else QColor(126, 138, 224, 95)
    p.setPen(QPen(rim_col, 3.2, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    p.drawPath(rim_p)
    p.restore()


def _paint_lace_ruffle_cuff(
    p: QPainter,
    root: np.ndarray,
    u: np.ndarray,
    n: np.ndarray,
    root_hw: float,
    spread_hw: float,
    petal_len: float,
    ink_col: QColor,
    n_petals: int = 4,
) -> None:
    """Paint plush rounded cel-shaded lace scallops (cubic caps, zero spiky teeth)."""
    def _qp(pt: np.ndarray) -> QPointF:
        return QPointF(float(pt[0]), float(pt[1]))

    ruf_p = QPainterPath(_qp(root + n * root_hw))
    p_first = root + u * 3.0 + n * spread_hw
    ruf_p.lineTo(_qp(p_first))
    for k in range(n_petals):
        s0 = 1.0 - (k * 2.0) / n_petals
        s1 = 1.0 - ((k + 1) * 2.0) / n_petals
        pa = root + u * 3.0 + n * (s0 * spread_hw)
        pb = root + u * 3.0 + n * (s1 * spread_hw)
        c1 = pa + u * (petal_len * 1.15) + n * ((s1 - s0) * 0.08 * spread_hw)
        c2 = pb + u * (petal_len * 1.15) - n * ((s1 - s0) * 0.08 * spread_hw)
        ruf_p.cubicTo(_qp(c1), _qp(c2), _qp(pb))
    ruf_p.lineTo(_qp(root - n * root_hw))
    ruf_p.closeSubpath()

    rg = QLinearGradient(_qp(root - n * spread_hw), _qp(root + n * spread_hw))
    rg.setColorAt(0.0, QColor("#d0c9e6"))
    rg.setColorAt(0.42, QColor("#f6f4ff"))
    rg.setColorAt(1.0, QColor("#ffffff"))
    p.setBrush(rg)
    p.setPen(QPen(ink_col, 1.85, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    p.drawPath(ruf_p)
    for k in range(1, n_petals):
        sk = 1.0 - (k * 2.0) / n_petals
        p.setPen(QPen(QColor(134, 120, 172, 160), 1.05, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        p.drawLine(_qp(root + u * 1.5 + n * (sk * root_hw * 0.92)), _qp(root + u * (petal_len * 0.65) + n * (sk * spread_hw)))


def _paint_slender_cel_hand(
    p: QPainter,
    wr: np.ndarray,
    uh: np.ndarray,
    nh: np.ndarray,
    hand_ink: QColor,
    open_grasp: bool = False,
) -> None:
    """Paint delicate, elongated 5-finger porcelain anime hand resting gracefully onto keys."""
    def _hq(al: float, ac: float) -> QPointF:
        pt = wr + uh * al + nh * ac
        return QPointF(float(pt[0]), float(pt[1]))

    sp = 1.24 if open_grasp else 1.0
    ext = 1.08 if open_grasp else 1.0
    hp = QPainterPath(_hq(-11.0, 10.5))
    hp.lineTo(_hq(6.0, 12.2 * sp))
    # Pinky (slender tapered)
    hp.cubicTo(_hq(23.0 * ext, 15.8 * sp), _hq(38.0 * ext, 15.2 * sp), _hq(46.0 * ext, 11.4 * sp))
    hp.quadTo(_hq(48.8 * ext, 9.0 * sp), _hq(44.2 * ext, 6.4 * sp))
    hp.lineTo(_hq(27.0, 6.8 * sp))
    # Ring
    hp.cubicTo(_hq(42.0 * ext, 7.2 * sp), _hq(54.0 * ext, 5.2 * sp), _hq(59.0 * ext, 1.8 * sp))
    hp.quadTo(_hq(60.5 * ext, -0.8 * sp), _hq(55.2 * ext, -2.5 * sp))
    hp.lineTo(_hq(30.5, -0.2 * sp))
    # Middle
    hp.cubicTo(_hq(46.0 * ext, -0.6 * sp), _hq(59.5 * ext, -3.2 * sp), _hq(64.5 * ext, -6.5 * sp))
    hp.quadTo(_hq(65.0 * ext, -9.2 * sp), _hq(59.5 * ext, -10.5 * sp))
    hp.lineTo(_hq(30.0, -6.8 * sp))
    # Index
    hp.cubicTo(_hq(43.0 * ext, -8.5 * sp), _hq(53.5 * ext, -11.5 * sp), _hq(57.5 * ext, -14.8 * sp))
    hp.quadTo(_hq(57.0 * ext, -17.8 * sp), _hq(51.5 * ext, -18.2 * sp))
    hp.lineTo(_hq(24.0, -12.6 * sp))
    # Thumb
    hp.cubicTo(_hq(31.0 * ext, -19.2 * sp), _hq(35.0 * ext, -25.0 * sp), _hq(32.5 * ext, -28.5 * sp))
    hp.quadTo(_hq(29.0 * ext, -31.0 * sp), _hq(23.5 * ext, -28.0 * sp))
    hp.cubicTo(_hq(14.5, -22.5), _hq(7.5, -16.8), _hq(2.5, -11.5))
    hp.lineTo(_hq(-11.0, -10.5))
    hp.closeSubpath()

    hg = QLinearGradient(_hq(-6.0, 0.0), _hq(64.0 * ext, -8.0))
    hg.setColorAt(0.0, QColor("#fff4ed"))
    hg.setColorAt(0.56, QColor("#fde3d8"))
    hg.setColorAt(1.0, QColor("#f4bdb4"))
    p.setBrush(hg)
    p.setPen(QPen(hand_ink, 1.38, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    p.drawPath(hp)

    p.save()
    p.setClipPath(hp)
    p.setPen(QPen(QColor(156, 98, 118, 138), 0.95, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    for a0, c0, a1, c1 in [
        (27.0, 6.8 * sp, 19.0, 5.4 * sp),
        (30.5, -0.2 * sp, 22.0, -0.8 * sp),
        (30.0, -6.8 * sp, 22.0, -7.2 * sp),
    ]:
        p.drawLine(_hq(a0, c0), _hq(a1, c1))
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(QColor(255, 255, 255, 135))
    for nx_f, ny_f in [
        (44.5 * ext, 9.2 * sp),
        (56.5 * ext, -0.4 * sp),
        (61.5 * ext, -7.8 * sp),
        (54.2 * ext, -15.6 * sp),
        (30.0 * ext, -27.5 * sp),
    ]:
        p.drawEllipse(_hq(nx_f, ny_f), 2.1, 1.2)
    p.restore()


def _paint_forearm_cuff_decor(
    p: QPainter,
    cuff_start: np.ndarray,
    wr: np.ndarray,
    u2: np.ndarray,
    n2: np.ndarray,
    ink_col: QColor,
    gold_ink: QColor,
    is_academy: bool,
) -> None:
    """Paint unified cuff trim + rounded lace ruffle for Modest and Academy skins."""
    def _qp(pt: np.ndarray) -> QPointF:
        return QPointF(float(pt[0]), float(pt[1]))

    gold_end = cuff_start + (wr - cuff_start) * 0.34
    if is_academy:
        ruf_base = wr - u2 * 10.0
        _paint_lace_ruffle_cuff(p, ruf_base, u2, n2, 23.5, 28.0, 12.5, ink_col, n_petals=4)
        cuff_end = wr - u2 * 4.0
        cuff_p = QPainterPath(_qp(cuff_start + n2 * 25.0))
        cuff_p.lineTo(_qp(cuff_end + n2 * 28.0))
        cuff_p.quadTo(_qp(cuff_end + u2 * 3.5), _qp(cuff_end - n2 * 28.0))
        cuff_p.lineTo(_qp(cuff_start - n2 * 25.0))
        cuff_p.closeSubpath()
        cg = QLinearGradient(_qp(cuff_start - n2 * 28.0), _qp(cuff_start + n2 * 28.0))
        cg.setColorAt(0.0, QColor("#181d44"))
        cg.setColorAt(0.45, QColor("#293168"))
        cg.setColorAt(1.0, QColor("#3e488e"))
        p.setBrush(cg)
        p.setPen(QPen(ink_col, 1.85, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
        p.drawPath(cuff_p)
        for frac in (0.18, 0.80):
            gp = cuff_start + (cuff_end - cuff_start) * frac
            w_g = 24.8 + 2.6 * frac
            p.setPen(QPen(QColor("#f5d076"), 2.0, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
            p.drawLine(_qp(gp - n2 * w_g), _qp(gp + n2 * w_g))
        btn = (cuff_start + cuff_end) * 0.5 + n2 * 4.0
        _draw_qt_cel_star(p, float(btn[0]), float(btn[1]), 4.6, 1.4, QColor("#fffbeb"), QColor("#e5b864"), gold_ink, 0.7)
    else:
        gold_p = QPainterPath(_qp(cuff_start + n2 * 25.0))
        gold_p.lineTo(_qp(gold_end + n2 * 26.2))
        gold_p.lineTo(_qp(gold_end - n2 * 26.2))
        gold_p.lineTo(_qp(cuff_start - n2 * 25.0))
        gold_p.closeSubpath()
        gg = QLinearGradient(_qp(cuff_start - n2 * 26.0), _qp(cuff_start + n2 * 26.0))
        gg.setColorAt(0.0, QColor("#92683b"))
        gg.setColorAt(0.42, QColor("#dcb26c"))
        gg.setColorAt(0.78, QColor("#fbedb6"))
        gg.setColorAt(1.0, QColor("#cda05a"))
        p.setBrush(gg)
        p.setPen(QPen(ink_col, 1.85, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
        p.drawPath(gold_p)
        btn = (cuff_start + gold_end) * 0.5 + n2 * 4.0
        _draw_qt_cel_star(p, float(btn[0]), float(btn[1]), 4.6, 1.4, QColor("#fff8dc"), QColor("#e0b668"), gold_ink, 0.7)
        petal_span = float(np.linalg.norm(wr - gold_end)) + 5.0
        _paint_lace_ruffle_cuff(p, gold_end, u2, n2, 25.5, 28.5, max(12.0, petal_span * 0.42), ink_col, n_petals=4)


def _synthesize_3joint_arms_2k(skin: str = "modest") -> Tuple[Dict[str, np.ndarray], Dict[str, List[float]]]:
    """
    Synthesize cohesive, 4x-supersampled cel-shaded anime 3-joint articulated arm parts
    matching master illustration ink (#352754 sleeves, #6d4d6d porcelain hands),
    zero crossed cap chords, plush rounded lace scallops, and slender 5-finger hands.
    """
    H2, W2 = 2048, 2048
    is_academy = skin == "academy"
    ink_col = QColor(53, 39, 84)
    hand_ink = QColor(109, 77, 109)
    fold_col = QColor(68, 56, 112, 130) if not is_academy else QColor(148, 152, 204, 145)
    gold_ink = QColor(122, 86, 48, 220)

    sh = np.array([398.0, 530.0], dtype=np.float32)
    el = np.array([328.0, 646.0], dtype=np.float32)
    wr = np.array([356.0, 764.0], dtype=np.float32)
    tip = np.array([382.0, 828.0], dtype=np.float32)

    def _axis_frame(p0: np.ndarray, p1: np.ndarray) -> Tuple[np.ndarray, np.ndarray, float]:
        d = p1 - p0
        L = float(np.hypot(d[0], d[1]))
        u = d / max(L, 1e-5)
        return u, np.array([-u[1], u[0]], dtype=np.float32), L

    def _qp(pt: np.ndarray) -> QPointF:
        return QPointF(float(pt[0]), float(pt[1]))

    ts = np.linspace(0.0, math.pi, 18)
    r_sh, r_el = 15.5, 25.0

    # --- 1. upper_arm_L (fixed cap orientations -> zero figure-8 crossing, zero white slash) ---
    u1, n1, L1 = _axis_frame(sh, el)
    img_u1, p = _new_qt_canvas(1024, 1024, ss=3)
    sh_c = [sh - u1 * (math.sin(t) * r_sh) - n1 * (math.cos(t) * r_sh) for t in ts]
    el_c = [el + u1 * (math.sin(t) * r_el) + n1 * (math.cos(t) * r_el) for t in ts]
    u1_path = QPainterPath(_qp(sh + n1 * r_sh))
    u1_path.quadTo(_qp(sh + u1 * (L1 * 0.52) + n1 * 27.5), _qp(el + n1 * r_el))
    for pt in el_c[1:]:
        u1_path.lineTo(_qp(pt))
    u1_path.quadTo(_qp(sh + u1 * (L1 * 0.52) - n1 * 25.0), _qp(sh - n1 * r_sh))
    for pt in sh_c[1:]:
        u1_path.lineTo(_qp(pt))
    u1_path.closeSubpath()

    _paint_arm_fabric_fill(p, u1_path, sh, n1, 27.0, u1, L1, is_academy)
    p.setBrush(Qt.BrushStyle.NoBrush)
    p.setPen(QPen(ink_col, 1.9, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    side_t1 = QPainterPath(_qp(sh + n1 * r_sh))
    side_t1.quadTo(_qp(sh + u1 * (L1 * 0.52) + n1 * 27.5), _qp(el + n1 * r_el))
    p.drawPath(side_t1)
    side_b1 = QPainterPath(_qp(el - n1 * r_el))
    side_b1.quadTo(_qp(sh + u1 * (L1 * 0.52) - n1 * 25.0), _qp(sh - n1 * r_sh))
    p.drawPath(side_b1)
    cr1 = QPainterPath(_qp(sh + u1 * (L1 * 0.45) + n1 * 8.0))
    cr1.quadTo(_qp(sh + u1 * (L1 * 0.72) + n1 * 2.0), _qp(el - u1 * 8.0 - n1 * 6.0))
    p.setPen(QPen(fold_col, 1.35, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    p.drawPath(cr1)
    if not is_academy:
        for al_f, cr_f, sr in [(0.38, 0.24, 5.2), (0.68, -0.20, 4.4), (0.86, 0.26, 4.0)]:
            sp = sh + u1 * (L1 * al_f) + n1 * (24.0 * cr_f)
            _draw_qt_cel_star(p, float(sp[0]), float(sp[1]), sr, sr * 0.28, QColor("#fef3c7"), QColor("#d9b56c"), gold_ink, 0.6)
    p.end()
    upper_L = _qt_to_rgba(img_u1, W2, H2)

    # --- 2. forearm_L ---
    u2, n2, L2 = _axis_frame(el, wr)
    img_f2, p = _new_qt_canvas(1024, 1024, ss=3)
    cuff_start = el + u2 * (L2 * 0.54)
    el2_c = [el - u2 * (math.sin(t) * r_el) - n2 * (math.cos(t) * r_el) for t in ts]
    f_body = QPainterPath(_qp(el + n2 * r_el))
    f_body.quadTo(_qp(el + u2 * (L2 * 0.28) + n2 * 27.5), _qp(cuff_start + n2 * 25.0))
    f_body.lineTo(_qp(cuff_start - n2 * 25.0))
    f_body.quadTo(_qp(el + u2 * (L2 * 0.28) - n2 * 25.5), _qp(el - n2 * r_el))
    for pt in el2_c[1:]:
        f_body.lineTo(_qp(pt))
    f_body.closeSubpath()
    _paint_arm_fabric_fill(p, f_body, el, n2, 26.5, u2, L2 * 0.58, is_academy)
    p.setBrush(Qt.BrushStyle.NoBrush)
    p.setPen(QPen(ink_col, 1.9, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    st2 = QPainterPath(_qp(el + n2 * r_el))
    st2.quadTo(_qp(el + u2 * (L2 * 0.28) + n2 * 27.5), _qp(cuff_start + n2 * 25.0))
    p.drawPath(st2)
    sb2 = QPainterPath(_qp(cuff_start - n2 * 25.0))
    sb2.quadTo(_qp(el + u2 * (L2 * 0.28) - n2 * 25.5), _qp(el - n2 * r_el))
    p.drawPath(sb2)
    cr2 = QPainterPath(_qp(el + u2 * 10.0 + n2 * 7.5))
    cr2.quadTo(_qp(el + u2 * 28.0 + n2 * 1.5), _qp(cuff_start - u2 * 8.0 - n2 * 6.5))
    p.setPen(QPen(fold_col, 1.35, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    p.drawPath(cr2)
    if not is_academy:
        for al_f, cr_f, sr in [(0.18, -0.20, 4.5), (0.40, 0.22, 5.2)]:
            sp = el + u2 * (L2 * al_f) + n2 * (24.0 * cr_f)
            _draw_qt_cel_star(p, float(sp[0]), float(sp[1]), sr, sr * 0.28, QColor("#fef3c7"), QColor("#d9b56c"), gold_ink, 0.6)
    _paint_forearm_cuff_decor(p, cuff_start, wr, u2, n2, ink_col, gold_ink, is_academy)
    p.end()
    forearm_L = _qt_to_rgba(img_f2, W2, H2)

    # --- 3. hand_L ---
    uh, nh, _ = _axis_frame(wr, tip)
    img_h, p = _new_qt_canvas(1024, 1024, ss=3)
    _paint_slender_cel_hand(p, wr, uh, nh, hand_ink, open_grasp=False)
    p.end()
    hand_L = _qt_to_rgba(img_h, W2, H2)

    upper_L = apply_edge_color_bleed(_keep_single_largest(_fill_interior_holes(upper_L, 4000)), radius=8, fringe_clean=False)
    forearm_L = apply_edge_color_bleed(_keep_single_largest(_fill_interior_holes(forearm_L, 4000)), radius=8, fringe_clean=False)
    hand_L = apply_edge_color_bleed(_keep_single_largest(_fill_interior_holes(hand_L, 4000)), radius=8, fringe_clean=False)

    upper_R = apply_edge_color_bleed(upper_L[:, ::-1, :].copy(), radius=8, fringe_clean=False)
    forearm_R = apply_edge_color_bleed(forearm_L[:, ::-1, :].copy(), radius=8, fringe_clean=False)
    hand_R = apply_edge_color_bleed(hand_L[:, ::-1, :].copy(), radius=8, fringe_clean=False)

    arm_layers = {
        "upper_arm_L": upper_L,
        "upper_arm_R": upper_R,
        "forearm_L": forearm_L,
        "forearm_R": forearm_R,
        "hand_L": hand_L,
        "hand_R": hand_R,
    }
    arm_pivots = {
        "upper_arm_L": [398.0, 530.0],
        "upper_arm_R": [626.0, 530.0],
        "forearm_L": [328.0, 646.0],
        "forearm_R": [696.0, 646.0],
        "hand_L": [356.0, 764.0],
        "hand_R": [668.0, 764.0],
    }
    return arm_layers, arm_pivots


def _synthesize_single_bent_arm_2k(
    sh: np.ndarray,
    el: np.ndarray,
    wr: np.ndarray,
    tip: np.ndarray,
    skin: str,
    open_grasp: bool = False,
) -> np.ndarray:
    """Synthesize seamless bent-elbow single-layer cel-shaded anime arm + hand (zero keycaps/fringes)."""
    H2, W2 = 2048, 2048
    is_academy = skin == "academy"
    ink_col = QColor(53, 39, 84)
    hand_ink = QColor(109, 77, 109)
    fold_col = QColor(68, 56, 112, 130) if not is_academy else QColor(148, 152, 204, 145)
    gold_ink = QColor(122, 86, 48, 220)

    def _frame(p0: np.ndarray, p1: np.ndarray) -> Tuple[np.ndarray, np.ndarray, float]:
        d = p1 - p0
        L = float(np.hypot(d[0], d[1]))
        u = d / max(L, 1e-5)
        return u, np.array([-u[1], u[0]], dtype=np.float32), L

    def _qp(pt: np.ndarray) -> QPointF:
        return QPointF(float(pt[0]), float(pt[1]))

    img, p = _new_qt_canvas(1024, 1024, ss=3)
    uh, nh, _ = _frame(wr, tip)
    _paint_slender_cel_hand(p, wr, uh, nh, hand_ink, open_grasp=open_grasp)

    u1, n1, L1 = _frame(sh, el)
    u2, n2, L2 = _frame(el, wr)
    cuff_start = el + u2 * (L2 * 0.54)
    el_out = el + (n1 + n2) * 14.0 - u1 * 4.0 + u2 * 4.0
    el_in = el - (n1 + n2) * 12.0 + u1 * 3.0 - u2 * 3.0

    slv = QPainterPath(_qp(sh + n1 * 15.5))
    slv.cubicTo(_qp(sh + u1 * (L1 * 0.50) + n1 * 27.0), _qp(el_out + n2 * 14.0), _qp(cuff_start + n2 * 25.0))
    slv.lineTo(_qp(cuff_start - n2 * 25.0))
    slv.cubicTo(_qp(el_in - n2 * 12.0), _qp(sh + u1 * (L1 * 0.50) - n1 * 24.5), _qp(sh - n1 * 15.5))
    slv.closeSubpath()

    _paint_arm_fabric_fill(p, slv, sh, (n1 + n2) * 0.5, 27.0, (u1 + u2) * 0.5, L1 + L2 * 0.55, is_academy)
    p.setBrush(Qt.BrushStyle.NoBrush)
    p.setPen(QPen(ink_col, 1.9, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    st = QPainterPath(_qp(sh + n1 * 15.5))
    st.cubicTo(_qp(sh + u1 * (L1 * 0.50) + n1 * 27.0), _qp(el_out + n2 * 14.0), _qp(cuff_start + n2 * 25.0))
    p.drawPath(st)
    sb = QPainterPath(_qp(cuff_start - n2 * 25.0))
    sb.cubicTo(_qp(el_in - n2 * 12.0), _qp(sh + u1 * (L1 * 0.50) - n1 * 24.5), _qp(sh - n1 * 15.5))
    p.drawPath(sb)
    cr = QPainterPath(_qp(sh + u1 * (L1 * 0.52) + n1 * 6.0))
    cr.quadTo(_qp(el - n1 * 4.0), _qp(cuff_start - u2 * 8.0 - n2 * 5.0))
    p.setPen(QPen(fold_col, 1.3, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    p.drawPath(cr)
    if not is_academy:
        for seg_p, sr in [(sh + u1 * (L1 * 0.56) + n1 * 5.0, 5.0), (el + u2 * (L2 * 0.25) - n2 * 4.0, 4.6)]:
            _draw_qt_cel_star(p, float(seg_p[0]), float(seg_p[1]), sr, sr * 0.28, QColor("#fef3c7"), QColor("#d9b56c"), gold_ink, 0.6)
    _paint_forearm_cuff_decor(p, cuff_start, wr, u2, n2, ink_col, gold_ink, is_academy)
    p.end()

    arm_L = apply_edge_color_bleed(_keep_single_largest(_fill_interior_holes(_qt_to_rgba(img, W2, H2), 4000)), radius=8, fringe_clean=False)
    return arm_L


def _finalize_2k_layer(
    rgba: np.ndarray,
    *,
    single_cc: bool = True,
    min_area: int = 160,
    max_hole_area: int = 12000,
    fringe_clean: bool = False,
) -> np.ndarray:
    """Enforce zero stray specks, zero interior pinholes, and clean color bleed at 2K across all alpha cutoffs."""
    out = rgba.copy()
    out[out[:, :, 3] <= 8, 3] = 0
    out = _fill_interior_holes(out, max_hole_area=max_hole_area)
    for thresh in (24, 0):
        mask = (out[:, :, 3] > thresh).astype(np.uint8)
        n_lbl, lbl, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
        if n_lbl <= 1:
            continue
        if single_cc:
            if n_lbl > 2:
                best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
                out[(lbl > 0) & (lbl != best), 3] = 0
        else:
            for idx in range(1, n_lbl):
                if int(stats[idx, cv2.CC_STAT_AREA]) < min_area:
                    out[lbl == idx, 3] = 0
    return apply_edge_color_bleed(out, radius=8, fringe_clean=fringe_clean)


def _synthesize_cel_hair_locks_2k() -> Tuple[np.ndarray, np.ndarray]:
    """
    Synthesize slender, graceful S-curved painterly lavender-to-rose shoulder hair locks
    (hair_lock_left, hair_lock_right) emerging naturally from behind hair_bangs_front
    (soft alpha fade at temple root y=306..340, zero visible top cap) and curling softly
    over the shoulder to y~608 matching the master character illustration.
    """
    H2, W2 = 2048, 2048
    ink = QColor(62, 46, 108, 215)
    strand_ink = QColor(88, 66, 146, 155)

    img, p = _new_qt_canvas(1024, 1024, ss=3)
    # Slender graceful outer S-curl + soft inner cheek lock matching master shoulder hair silhouettes
    lock = QPainterPath(QPointF(374.0, 304.0))
    lock.cubicTo(QPointF(352.0, 336.0), QPointF(336.0, 376.0), QPointF(346.0, 416.0))
    lock.cubicTo(QPointF(358.0, 464.0), QPointF(330.0, 526.0), QPointF(352.0, 578.0))
    lock.cubicTo(QPointF(362.0, 600.0), QPointF(376.0, 610.0), QPointF(386.0, 606.0))
    lock.cubicTo(QPointF(376.0, 594.0), QPointF(370.0, 570.0), QPointF(368.0, 540.0))
    lock.cubicTo(QPointF(382.0, 558.0), QPointF(394.0, 566.0), QPointF(402.0, 556.0))
    lock.cubicTo(QPointF(394.0, 534.0), QPointF(386.0, 500.0), QPointF(384.0, 462.0))
    lock.cubicTo(QPointF(382.0, 420.0), QPointF(390.0, 376.0), QPointF(392.0, 334.0))
    lock.cubicTo(QPointF(392.0, 318.0), QPointF(384.0, 306.0), QPointF(374.0, 304.0))
    lock.closeSubpath()

    lg = QLinearGradient(368.0, 308.0, 368.0, 608.0)
    lg.setColorAt(0.0, QColor("#cbb9f5"))
    lg.setColorAt(0.30, QColor("#bfa8ee"))
    lg.setColorAt(0.68, QColor("#cc9ae8"))
    lg.setColorAt(1.0, QColor("#de9ee8"))
    p.setBrush(lg)
    p.setPen(Qt.PenStyle.NoPen)
    p.drawPath(lock)

    p.save()
    p.setClipPath(lock)
    # Soft violet inner shadow along neck/collar edge
    sh_band = QPainterPath(QPointF(366.0, 316.0))
    sh_band.cubicTo(QPointF(368.0, 412.0), QPointF(362.0, 504.0), QPointF(382.0, 596.0))
    sh_band.lineTo(QPointF(416.0, 596.0))
    sh_band.lineTo(QPointF(416.0, 316.0))
    sh_band.closeSubpath()
    p.setBrush(QColor(88, 66, 152, 95))
    p.drawPath(sh_band)

    # Luminous rose-lavender sheen along curve waist & cheek bend
    rim = QPainterPath(QPointF(346.0, 396.0))
    rim.cubicTo(QPointF(352.0, 456.0), QPointF(340.0, 514.0), QPointF(360.0, 574.0))
    p.setBrush(Qt.BrushStyle.NoBrush)
    p.setPen(QPen(QColor(252, 224, 255, 145), 3.0, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    p.drawPath(rim)

    gleam = QPainterPath(QPointF(348.0, 418.0))
    gleam.quadTo(QPointF(364.0, 424.0), QPointF(380.0, 412.0))
    p.setPen(QPen(QColor(255, 240, 255, 155), 2.8, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    p.drawPath(gleam)

    # Fine delicate strand split lines matching master illustration line weight
    st1 = QPainterPath(QPointF(374.0, 332.0))
    st1.cubicTo(QPointF(366.0, 408.0), QPointF(356.0, 488.0), QPointF(368.0, 562.0))
    p.setPen(QPen(strand_ink, 1.15, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    p.drawPath(st1)
    p.restore()

    # Side contour strokes ONLY below temple tuck (zero closed top cap outline!)
    p.setBrush(Qt.BrushStyle.NoBrush)
    p.setPen(QPen(ink, 1.35, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    outer_edge = QPainterPath(QPointF(346.0, 356.0))
    outer_edge.cubicTo(QPointF(338.0, 386.0), QPointF(346.0, 418.0), QPointF(350.0, 444.0))
    outer_edge.cubicTo(QPointF(354.0, 484.0), QPointF(332.0, 532.0), QPointF(352.0, 578.0))
    outer_edge.cubicTo(QPointF(362.0, 600.0), QPointF(376.0, 610.0), QPointF(386.0, 606.0))
    outer_edge.cubicTo(QPointF(376.0, 594.0), QPointF(370.0, 570.0), QPointF(368.0, 540.0))
    p.drawPath(outer_edge)
    inner_edge = QPainterPath(QPointF(368.0, 540.0))
    inner_edge.cubicTo(QPointF(382.0, 558.0), QPointF(394.0, 566.0), QPointF(402.0, 556.0))
    inner_edge.cubicTo(QPointF(394.0, 534.0), QPointF(386.0, 500.0), QPointF(384.0, 462.0))
    inner_edge.cubicTo(QPointF(382.0, 420.0), QPointF(389.0, 378.0), QPointF(390.0, 344.0))
    p.drawPath(inner_edge)
    p.end()

    lock_raw = _qt_to_rgba(img, W2, H2)
    # Feather root invisibly behind hair_bangs_front (y=302..342 in 1k -> 604..684 in 2k)
    yy2 = np.mgrid[0:H2, 0:W2][0].astype(np.float32)
    top_fade = np.clip((yy2 - 608.0) / 76.0, 0.0, 1.0)
    lock_raw[:, :, 3] = np.clip(lock_raw[:, :, 3].astype(np.float32) * top_fade, 0, 255).astype(np.uint8)
    lock_l_2k = _finalize_2k_layer(lock_raw, single_cc=True, max_hole_area=12000, fringe_clean=False)
    lock_r_2k = _finalize_2k_layer(lock_l_2k[:, ::-1, :].copy(), single_cc=True, max_hole_area=12000, fringe_clean=False)
    return lock_l_2k, lock_r_2k


def _synthesize_arm_variants_2k(skin: str = "modest") -> Dict[str, np.ndarray]:
    """Synthesize cohesive cel-shaded idle, tap, reach, and peek_hand variants for both skins."""
    idle_L = _synthesize_single_bent_arm_2k(
        np.array([398.0, 530.0], dtype=np.float32),
        np.array([328.0, 646.0], dtype=np.float32),
        np.array([356.0, 764.0], dtype=np.float32),
        np.array([382.0, 828.0], dtype=np.float32),
        skin=skin, open_grasp=False,
    )
    tap_L = _synthesize_single_bent_arm_2k(
        np.array([398.0, 530.0], dtype=np.float32),
        np.array([336.0, 650.0], dtype=np.float32),
        np.array([374.0, 770.0], dtype=np.float32),
        np.array([396.0, 834.0], dtype=np.float32),
        skin=skin, open_grasp=False,
    )
    reach_L = _synthesize_single_bent_arm_2k(
        np.array([398.0, 530.0], dtype=np.float32),
        np.array([292.0, 594.0], dtype=np.float32),
        np.array([216.0, 492.0], dtype=np.float32),
        np.array([150.0, 398.0], dtype=np.float32),
        skin=skin, open_grasp=True,
    )
    return {
        "arm_left_idle": idle_L,
        "arm_right_idle": apply_edge_color_bleed(idle_L[:, ::-1, :].copy(), radius=8, fringe_clean=False),
        "arm_left_tap": tap_L,
        "arm_right_tap": apply_edge_color_bleed(tap_L[:, ::-1, :].copy(), radius=8, fringe_clean=False),
        "arm_left_reach": reach_L,
        "arm_right_reach": apply_edge_color_bleed(reach_L[:, ::-1, :].copy(), radius=8, fringe_clean=False),
    }


def _synthesize_cel_peek_hands_2k(skin: str = "modest") -> Tuple[np.ndarray, np.ndarray]:
    """Synthesize matching cel-shaded porcelain gripping peek hands + rounded lace cuffs at ledge y<=386."""
    H2, W2 = 2048, 2048
    is_academy = skin == "academy"
    ink_col = QColor(53, 39, 84)
    hand_ink = QColor(109, 77, 109)
    gold_ink = QColor(122, 86, 48, 220)

    wr = np.array([314.0, 372.0], dtype=np.float32)
    tip = np.array([342.0, 326.0], dtype=np.float32)
    d = tip - wr
    L = float(np.hypot(d[0], d[1]))
    uh = d / max(L, 1e-5)
    nh = np.array([-uh[1], uh[0]], dtype=np.float32)

    img, p = _new_qt_canvas(1024, 1024, ss=3)
    _paint_slender_cel_hand(p, wr + uh * 6.0, uh, nh, hand_ink, open_grasp=True)
    # Compact scalloped cuff + gold rim below wrist, tucked safely above y=386
    _paint_forearm_cuff_decor(p, wr - uh * 12.0, wr + uh * 5.0, uh, nh, ink_col, gold_ink, is_academy)
    p.end()

    peek_raw = _qt_to_rgba(img, W2, H2)
    peek_raw[int(386 * 2):, :, 3] = 0
    peek_L = apply_edge_color_bleed(_keep_single_largest(_fill_interior_holes(peek_raw, 4000)), radius=8, fringe_clean=False)
    peek_R = apply_edge_color_bleed(peek_L[:, ::-1, :].copy(), radius=8, fringe_clean=False)
    return peek_L, peek_R


def _synthesize_cel_reach_arms_2k(skin: str = "academy") -> Tuple[np.ndarray, np.ndarray]:
    """Synthesize lifted cursor-reach arms in unified 4x-supersampled cel-shaded finish."""
    vars_2k = _synthesize_arm_variants_2k(skin=skin)
    return vars_2k["arm_left_reach"], vars_2k["arm_right_reach"]


def _clean_legacy_tap_arm(
    tap_rgba: np.ndarray,
    idle_rgba: np.ndarray,
    side: str,
) -> np.ndarray:
    """
    Strip ALL baked keycaps, rainbow desk glow, and cyan/rose halos from arm_*_tap layers
    while preserving ONLY the clean sleeve, cuff, ruffle, and porcelain anime hand.
    """
    r = tap_rgba[:, :, 0].astype(np.float32)
    g = tap_rgba[:, :, 1].astype(np.float32)
    b = tap_rgba[:, :, 2].astype(np.float32)
    hsv = cv2.cvtColor(tap_rgba[:, :, :3], cv2.COLOR_RGB2HSV)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)

    # Identify baked keycaps & glowing keyboard squares (cyan/green/pink/lavender/yellow glow below y=732)
    is_cyan_kb = (
        ((b - r > 12.0) & (g > 110.0))
        | ((g > r + 12.0) & (b > r + 12.0))
        | ((hsv[:, :, 0] >= 65) & (hsv[:, :, 0] <= 135) & (hsv[:, :, 1] > 26) & (yy > 728))
        | ((hsv[:, :, 1] > 55) & (yy > 768) & (r - b < 14.0))
    )
    # Warm peach hand skin (strictly exclude lavender/blue/white keycaps)
    is_peach_hand = (r - b > 11.0) & (r > 175.0) & (g > 125.0) & (~is_cyan_kb)
    is_dark_ink = (np.max(tap_rgba[:, :, :3], axis=2) < 105) & (~is_cyan_kb)
    near_peach = cv2.dilate(is_peach_hand.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0

    # Above y=754: sleeve & cuff; Below y=754: strictly ONLY peach hand + immediate dark ink outline!
    keep_lower = (
        ((yy <= 754) & (~is_cyan_kb))
        | (is_peach_hand & (yy <= 828))
        | (near_peach & is_dark_ink & (yy <= 828))
    )
    # Close tiny pinholes inside hand & ruffle
    keep_bin = cv2.morphologyEx(keep_lower.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)) > 0

    out = tap_rgba.copy()
    keep_soft = cv2.GaussianBlur(keep_bin.astype(np.float32), (3, 3), 0.55)
    out[:, :, 3] = np.clip(out[:, :, 3].astype(np.float32) * keep_soft, 0, 255).astype(np.uint8)
    out = _fill_interior_holes(out, max_hole_area=6000)
    out = _strip_cyan_fringe(out, hard_strip=True)
    out = _keep_single_largest(out)
    return apply_edge_color_bleed(out, radius=8, fringe_clean=True)


def _clean_legacy_idle_arm(arm_rgba: np.ndarray, side: str) -> np.ndarray:
    """Strip desk-mat/chair scraps and interior pinholes from extracted idle arm layers."""
    r = arm_rgba[:, :, 0].astype(np.float32)
    g = arm_rgba[:, :, 1].astype(np.float32)
    b = arm_rgba[:, :, 2].astype(np.float32)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    is_peach = (r - b > 10.0) & (r > 170.0) & (g > 120.0)
    is_dark_ink = np.max(arm_rgba[:, :, :3], axis=2) < 112
    near_peach = cv2.dilate(is_peach.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
    # Below y=756, keep strictly peach fingers + tight ink rim (never grey desk mat border!)
    keep = (yy <= 756) | is_peach | (near_peach & is_dark_ink)
    keep_soft = cv2.GaussianBlur(keep.astype(np.float32), (3, 3), 0.5)
    out = arm_rgba.copy()
    out[:, :, 3] = np.clip(out[:, :, 3].astype(np.float32) * keep_soft, 0, 255).astype(np.uint8)
    out = _fill_interior_holes(out, max_hole_area=5000)
    out = _strip_cyan_fringe(out, hard_strip=True)
    out = _keep_single_largest(out)
    return apply_edge_color_bleed(out, radius=8, fringe_clean=True)


def extract_chibi_v5_layers(
    scratch: Path,
    skin: str = "modest",
) -> Tuple[Dict[str, np.ndarray], np.ndarray, Dict[str, List[float]]]:
    """
    Build complete v5 2048x2048 HiDPI ArtMesh layer dictionary for 'modest' or 'academy' skin:
      - Shared clean geometry-locked layers (chair_back, tail, hair_back, face/eyes/mouths, ears, ahoge, locks, keyboard_fg)
      - Skin-specific clean torso_body (zero ghost sleeve scraps), 3-joint cel-shaded arms, idle/tap/reach arms & peek hands
      - Zero white/cyan halos, zero interior holes, cc=1 on single-piece layers
    """
    idle_bgr = load_aligned_bgr(scratch, "modest_idle", prefix="master_chibi_v4_")
    lt_bgr = load_aligned_bgr(scratch, "modest_left_tap", prefix="master_chibi_v4_")
    rt_bgr = load_aligned_bgr(scratch, "modest_right_tap", prefix="master_chibi_v4_")
    reach_bgr = load_aligned_bgr(scratch, "modest_reach_left", prefix="master_chibi_v4_")
    bh_bgr = load_aligned_bgr(scratch, "both_happy", prefix="master_chibi_v4_")
    bl_bgr = load_aligned_bgr(scratch, "blink", prefix="master_chibi_v4_")

    chibi_protect = [
        [(300, 58), (725, 58), (725, 420), (300, 420)],
        [(230, 258), (334, 258), (334, 488), (230, 488)],
        [(690, 258), (794, 258), (794, 488), (690, 488)],
        [(348, 418), (678, 418), (678, 766), (348, 766)],
        [(172, 678), (296, 678), (296, 764), (172, 764)],
        [(732, 678), (852, 678), (852, 764), (732, 764)],
        [(272, 678), (426, 678), (426, 764), (272, 764)],
        [(598, 678), (742, 678), (742, 764), (598, 764)],
        [(12, 754), (1012, 754), (1012, 998), (12, 998)],
    ]
    base_holes = [
        [(244, 630), (264, 630), (264, 664), (244, 664)],
        [(406, 760), (426, 760), (426, 778), (406, 778)],
        [(604, 760), (620, 760), (620, 778), (604, 778)],
        [(765, 628), (832, 628), (832, 674), (765, 674)],
    ]
    idle_holes = base_holes + [[(264, 735), (288, 735), (288, 762), (264, 762)], [(738, 735), (766, 735), (766, 762), (738, 762)]]
    lt_holes = base_holes + [[(220, 630), (274, 630), (274, 762), (220, 762)]]
    rt_holes = base_holes + [[(780, 745), (812, 745), (812, 762), (780, 762)], [(738, 735), (766, 735), (766, 762), (738, 762)]]
    boxes = [
        (300, 70, 725, 420), (232, 260, 792, 680), (355, 415, 670, 770),
        (14, 754, 1010, 996), (110, 670, 300, 825), (725, 670, 915, 825),
    ]

    idle_rgba = extract_foreground_rgba(idle_bgr, boxes, idle_holes, chibi_protect)
    lt_rgba = extract_foreground_rgba(lt_bgr, boxes, lt_holes, chibi_protect)
    rt_rgba = extract_foreground_rgba(rt_bgr, boxes, rt_holes, chibi_protect)
    bh_rgba = extract_foreground_rgba(bh_bgr, boxes, idle_holes, chibi_protect)
    bl_rgba = extract_foreground_rgba(bl_bgr, boxes, idle_holes, chibi_protect)
    reach_protect = chibi_protect + [[(100, 365), (412, 365), (412, 675), (100, 675)]]
    reach_holes = base_holes + [[(140, 646), (242, 646), (242, 674), (140, 674)]]
    reach_rgba = extract_foreground_rgba(reach_bgr, boxes + [(102, 370, 412, 675)], reach_holes, reach_protect)

    # Hand-free clean desk base
    clean_base = idle_rgba.copy()
    m_restore_l = poly_mask([(0, 650), (264, 650), (264, 998), (0, 998)], feather=6.0)[:, :, None]
    clean_base = np.clip(clean_base.astype(np.float32) * (1.0 - m_restore_l) + reach_rgba.astype(np.float32) * m_restore_l, 0, 255).astype(np.uint8)
    m_restore_r = poly_mask([(754, 650), (1024, 650), (1024, 998), (754, 998)], feather=6.0)[:, :, None]
    clean_base = np.clip(clean_base.astype(np.float32) * (1.0 - m_restore_r) + rt_rgba.astype(np.float32) * m_restore_r, 0, 255).astype(np.uint8)

    clean_desk_bgr = idle_bgr.copy()
    clean_desk_bgr[754:, :264] = reach_bgr[754:, :264]
    clean_desk_bgr[754:, 754:] = rt_bgr[754:, 754:]

    # 1. Chair Back (2k)
    chair_back_2k = _paint_clean_chair_back_v5(clean_base, reach_rgba, lt_rgba, rt_rgba)

    # 2. Tail (1k -> 2k)
    m_tail = poly_mask(
        [
            (796, 452), (988, 452), (988, 752), (830, 752),
            (848, 738), (854, 718), (848, 694), (836, 676),
            (826, 668), (830, 620), (818, 560), (804, 520),
        ],
        feather=2.5,
    )
    tail_1k = clean_base.copy()
    tail_1k[:, :, 3] = np.clip(tail_1k[:, :, 3].astype(np.float32) * m_tail, 0, 255).astype(np.uint8)
    tail_hsv = cv2.cvtColor(tail_1k[:, :, :3], cv2.COLOR_RGB2HSV)
    tail_white = (tail_1k[:, :, 0] > 235) & (tail_1k[:, :, 1] > 235) & (tail_1k[:, :, 2] > 235) & (tail_hsv[:, :, 1] < 20)
    tail_1k[tail_white, 3] = 0
    yy_t, xx_t = np.mgrid[0:H, 0:W]
    t_rgb = tail_1k[:, :, :3].astype(np.float32)
    is_armrest_root = (yy_t >= 670) & (xx_t <= 855) & (np.max(t_rgb, axis=2) < 96.0) & ((t_rgb[:, :, 2] - t_rgb[:, :, 0]) < 26.0)
    tail_1k[is_armrest_root, 3] = 0
    tail_1k = _fill_interior_holes(_keep_single_largest(tail_1k), max_hole_area=4000)
    tail_2k = upscale_hidpi_crisp(tail_1k, 2.0, sharpen_amount=0.24, bleed_radius=8)

    # 3. Back Hair (clean + backfilled behind head/neck at 2k)
    r_hl, g_hl, b_hl = clean_base[:, :, 0].astype(np.float32), clean_base[:, :, 1].astype(np.float32), clean_base[:, :, 2].astype(np.float32)
    cb_hsv_full = cv2.cvtColor(clean_base[:, :, :3], cv2.COLOR_RGB2HSV)
    is_white_chair = (r_hl > 180.0) & (g_hl > 178.0) & (b_hl > 188.0) & (cb_hsv_full[:, :, 1] < 40)
    is_dark_sleeve = (np.maximum(np.maximum(r_hl, g_hl), b_hl) < 112.0) & ((b_hl - g_hl) < 24.0)
    is_hair_tone = (b_hl > 120) & ((r_hl > 112) | ((b_hl - r_hl) < 70)) & ((b_hl - g_hl) > 16) & (cb_hsv_full[:, :, 1] >= 44) & (~is_white_chair) & (~is_dark_sleeve)
    hair_tone_soft = cv2.GaussianBlur(cv2.dilate(is_hair_tone.astype(np.uint8), np.ones((2, 2), np.uint8)).astype(np.float32), (3, 3), 0.7) * (1.0 - is_dark_sleeve.astype(np.float32) * 0.85)
    m_hb = (
        poly_mask([(218, 264), (420, 264), (604, 264), (806, 264), (806, 682), (645, 682), (618, 465), (406, 465), (378, 682), (218, 682)], feather=6.0)
        * (1.0 - poly_mask([(422, 220), (602, 220), (594, 412), (430, 412)], feather=6.0))
        * (1.0 - poly_mask([(230, 260), (294, 260), (294, 480), (230, 480)], feather=3.0))
        * (1.0 - poly_mask([(730, 260), (794, 260), (794, 480), (730, 480)], feather=3.0))
        * hair_tone_soft
    )
    hair_back_1k = clean_base.copy()
    hair_back_1k[:, :, 3] = np.clip(hair_back_1k[:, :, 3].astype(np.float32) * m_hb, 0, 255).astype(np.uint8)
    rr, rg, rb = reach_rgba[:, :, 0].astype(np.float32), reach_rgba[:, :, 1].astype(np.float32), reach_rgba[:, :, 2].astype(np.float32)
    rhsv = cv2.cvtColor(reach_rgba[:, :, :3], cv2.COLOR_RGB2HSV)
    reach_hair = (rb > 120) & (rr > 110) & ((rb - rg) > 16) & (rhsv[:, :, 1] >= 44) & (reach_rgba[:, :, 3] > 20) & (np.maximum(np.maximum(rr, rg), rb) >= 102.0)
    reach_hair_zone = poly_mask([(225, 608), (370, 608), (370, 705), (225, 705)], feather=3.0) * cv2.GaussianBlur(cv2.dilate(reach_hair.astype(np.uint8), np.ones((2, 2), np.uint8)).astype(np.float32), (3, 3), 0.6)
    need_patch = (hair_back_1k[:, :, 3].astype(np.float32) / 255.0 < 0.25) & (reach_hair_zone > 0.25)
    hair_back_1k[need_patch] = reach_rgba[need_patch]
    hair_back_1k[need_patch, 3] = np.clip(reach_hair_zone[need_patch] * 255.0, 0, 255).astype(np.uint8)
    hb_rgb_max = np.max(hair_back_1k[:, :, :3], axis=2)
    hb_b_minus_g = hair_back_1k[:, :, 2].astype(int) - hair_back_1k[:, :, 1].astype(int)
    in_arm_flap = (
        (poly_mask([(352, 465), (422, 465), (416, 685), (344, 685)], feather=1.0) > 0.5)
        | (poly_mask([(602, 465), (672, 465), (680, 685), (608, 685)], feather=1.0) > 0.5)
    ) & (hb_rgb_max < 118) & (hb_b_minus_g < 22)
    hair_back_1k[in_arm_flap, 3] = 0
    hair_back_1k = _keep_single_largest(hair_back_1k)
    hair_back_2k = _backfill_hair_back_v5(hair_back_1k)

    # 4. Precision Face, Eyes, Mouths, Brows, Blush & Front Bangs (2k) — shared geometry across skins
    face_layers_2k = _build_v5_face_layers(idle_rgba, bh_rgba, bl_rgba)

    # 5. Cat Ears, Ahoge & Shoulder Framing Curls (1k -> 2k; clean smooth curves, zero flat cuts or chair scraps)
    yy_f, xx_f = np.mgrid[0:H, 0:W]
    ahoge_1k = clean_base.copy()
    ahoge_1k[:, :, 3] = np.clip(ahoge_1k[:, :, 3].astype(np.float32) * poly_mask([(468, 36), (564, 36), (564, 112), (468, 112)], feather=3.5), 0, 255).astype(np.uint8)
    ahoge_1k = _keep_single_largest(_fill_interior_holes(_strip_chair_from_ahoge_1k(ahoge_1k), 2000))

    ear_chair_cut = (
        (np.max(clean_base[:, :, :3], axis=2) < 104)
        | ((r_hl > 158) & (g_hl > 136) & (b_hl < 152) & (r_hl - b_hl > 20))
    ) & (yy_f > 118) & ((xx_f < 372) | (xx_f > 652))
    ear_cut_soft = 1.0 - cv2.GaussianBlur(ear_chair_cut.astype(np.float32), (3, 3), 0.65)

    ear_l_mask = (
        poly_mask(
            [(332, 50), (410, 50), (452, 86), (458, 134), (434, 162), (382, 166), (344, 152), (326, 108)],
            feather=5.0,
        )
        * np.clip((172.0 - yy_f) / 14.0, 0.0, 1.0)
        * ear_cut_soft
    )
    ear_l_1k = clean_base.copy()
    ear_l_1k[:, :, 3] = np.clip(ear_l_1k[:, :, 3].astype(np.float32) * ear_l_mask, 0, 255).astype(np.uint8)
    ear_l_1k = _keep_single_largest(_fill_interior_holes(_strip_cyan_fringe(ear_l_1k, hard_strip=True), 2500))

    ear_r_hairpin_cut = ellipse_mask(640.0, 178.0, 42.0, 28.0, feather=8.0)
    ear_r_mask = (
        poly_mask(
            [(614, 50), (692, 50), (698, 108), (680, 152), (642, 166), (590, 162), (566, 134), (572, 86)],
            feather=5.0,
        )
        * np.clip((172.0 - yy_f) / 14.0, 0.0, 1.0)
        * (1.0 - ear_r_hairpin_cut)
        * ear_cut_soft
    )
    ear_r_1k = clean_base.copy()
    ear_r_1k[:, :, 3] = np.clip(ear_r_1k[:, :, 3].astype(np.float32) * ear_r_mask, 0, 255).astype(np.uint8)
    ear_r_1k = _keep_single_largest(_fill_interior_holes(_strip_cyan_fringe(ear_r_1k, hard_strip=True), 2500))

    is_warm_skin = (r_hl - b_hl > 12.0) & (r_hl > 155.0)
    is_navy_cloth = (np.maximum(np.maximum(r_hl, g_hl), b_hl) < 118.0) & (b_hl - r_hl < 45.0)
    is_white_ruffle = (r_hl > 175.0) & (g_hl > 175.0) & (b_hl > 185.0) & (cb_hsv_full[:, :, 1] < 44)

    lock_l_2k, lock_r_2k = _synthesize_cel_hair_locks_2k()

    # 6. Hand-Free Clean Keyboard Foreground (2k; trim top edge cleanly at y=778..781 so zero skirt/armrest scraps remain)
    m_kb = poly_mask(
        [(106, 778), (320, 781), (704, 781), (918, 778), (944, 796), (1012, 952), (1008, 996), (16, 996), (12, 952), (80, 796)],
        feather=1.5,
    )
    kb_1k = clean_base.copy()
    kb_top_junk = (yy_f <= 786) & (
        (np.max(clean_base[:, :, :3], axis=2) < 145)
        | ((b_hl - r_hl > 16.0) & (cb_hsv_full[:, :, 1] > 42))
    )
    kb_1k[:, :, 3] = np.clip(kb_1k[:, :, 3].astype(np.float32) * m_kb * (1.0 - kb_top_junk.astype(np.float32)), 0, 255).astype(np.uint8)
    kb_bin = cv2.morphologyEx((kb_1k[:, :, 3] > 20).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)) > 0
    kb_1k[:, :, 3] = np.where(kb_bin, np.maximum(kb_1k[:, :, 3], 235), 0).astype(np.uint8)
    kb_1k = _keep_single_largest(_fill_interior_holes(kb_1k, 8000))
    kb_2k = _finalize_2k_layer(upscale_hidpi_crisp(kb_1k, 2.0, sharpen_amount=0.22, bleed_radius=8), single_cc=True, max_hole_area=14000, fringe_clean=False)

    # 7. Skin-Specific Torso + Cohesive Cel-Shaded Arms & Peek Hands + 3-Joint Cel Arms
    # Strip purple hair strands + dilated dark ink rims baked along upper shoulder/collar corners
    mod_purple_raw = (cb_hsv_full[:, :, 0] >= 114) & (cb_hsv_full[:, :, 0] <= 136) & (cb_hsv_full[:, :, 1] >= 40) & ((b_hl - g_hl) > 8.0) & (yy_f < 504) & ((xx_f < 474) | (xx_f > 550))
    torso_hair_wisps = (cv2.dilate(mod_purple_raw.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))) > 0) & (yy_f < 508) & ((xx_f < 476) | (xx_f > 548))
    neck_dome_mask = ellipse_mask(512.0, 422.0, 24.0, 24.0, feather=3.0) > 0.35
    if skin == "academy":
        aca_idle_bgr = load_aligned_bgr(scratch, "academy_idle", prefix="master_chibi_v4_")
        aca_idle_rgba = extract_foreground_rgba(aca_idle_bgr, boxes, idle_holes, chibi_protect)

        ar, ag, ab = aca_idle_rgba[:, :, 0].astype(np.float32), aca_idle_rgba[:, :, 1].astype(np.float32), aca_idle_rgba[:, :, 2].astype(np.float32)
        ahsv = cv2.cvtColor(aca_idle_rgba[:, :, :3], cv2.COLOR_RGB2HSV)
        yy_a, xx_a = np.mgrid[0:H, 0:W]

        # Tightly isolate Academy sailor collar, star bow, navy vest & pleated starry skirt (ZERO white sleeves or hair wisps!)
        m_aca_neck = poly_mask([(476, 396), (548, 396), (562, 444), (462, 444)], feather=2.5)
        m_aca_bodice = poly_mask(
            [(430, 434), (594, 434), (590, 560), (632, 754), (392, 754), (434, 560)],
            feather=2.5,
        )
        m_aca_torso = np.clip(np.maximum(m_aca_neck, m_aca_bodice), 0.0, 1.0)
        aca_purple_raw = (ahsv[:, :, 0] >= 114) & (ahsv[:, :, 0] <= 136) & (ahsv[:, :, 1] >= 40) & ((ab - ag) > 8.0) & (yy_a < 508) & ((xx_a < 474) | (xx_a > 550))
        aca_hair_cut = (cv2.dilate(aca_purple_raw.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))) > 0) & (yy_a < 512) & ((xx_a < 476) | (xx_a > 548))
        aca_sleeve_cut = (yy_a >= 446) & (yy_a <= 610) & ((xx_a < 434) | (xx_a > 590)) & (ar > 168) & (ag > 168) & (ab > 176) & (ahsv[:, :, 1] < 55)
        m_aca_torso *= 1.0 - cv2.GaussianBlur((aca_hair_cut | aca_sleeve_cut).astype(np.float32), (3, 3), 0.65)
        torso_1k = aca_idle_rgba.copy()
        neck_skin = np.median(torso_1k[432:442, 496:528, :3].reshape(-1, 3), axis=0).astype(np.uint8)
        fill_neck = neck_dome_mask & (yy_a < 436)
        torso_1k[fill_neck, :3] = neck_skin
        torso_1k[:, :, 3] = np.clip(torso_1k[:, :, 3].astype(np.float32) * m_aca_torso, 0, 255).astype(np.uint8)
        torso_1k[fill_neck, 3] = 255
        torso_1k = _keep_single_largest(_fill_interior_holes(_strip_cyan_fringe(torso_1k, hard_strip=True), 6000))
        torso_2k = _finalize_2k_layer(upscale_hidpi_crisp(torso_1k, 2.0, sharpen_amount=0.24, bleed_radius=8), single_cc=True, max_hole_area=12000, fringe_clean=False)
    else:
        # Modest Torso + Neck (tight bodice, collar/bell/star, waist ribbon & pleated skirt; zero sleeve or hair wisps!)
        m_torso_neck = poly_mask([(476, 396), (548, 396), (562, 444), (462, 444)], feather=2.5)
        m_torso_body = poly_mask(
            [(416, 434), (608, 434), (610, 520), (600, 620), (624, 754), (400, 754), (424, 620), (414, 520)],
            feather=2.5,
        )
        m_torso = np.clip(np.maximum(m_torso_neck, m_torso_body), 0.0, 1.0)
        yy_m, xx_m = np.mgrid[0:H, 0:W]
        mod_sleeve_scrap = (yy_m >= 460) & (yy_m <= 558) & ((xx_m < 424) | (xx_m > 600)) & ((is_white_ruffle) | (is_navy_cloth))
        m_torso *= 1.0 - cv2.GaussianBlur((torso_hair_wisps | mod_sleeve_scrap).astype(np.float32), (3, 3), 0.65)
        torso_1k = clean_base.copy()
        neck_skin = np.median(torso_1k[432:442, 496:528, :3].reshape(-1, 3), axis=0).astype(np.uint8)
        fill_neck = neck_dome_mask & (yy_m < 436)
        torso_1k[fill_neck, :3] = neck_skin
        torso_1k[:, :, 3] = np.clip(torso_1k[:, :, 3].astype(np.float32) * m_torso, 0, 255).astype(np.uint8)
        torso_1k[fill_neck, 3] = 255
        torso_1k = _keep_single_largest(_fill_interior_holes(_strip_cyan_fringe(torso_1k, hard_strip=True), 6000))
        torso_2k = _finalize_2k_layer(upscale_hidpi_crisp(torso_1k, 2.0, sharpen_amount=0.24, bleed_radius=8), single_cc=True, max_hole_area=12000, fringe_clean=False)

    arm_vars_2k = _synthesize_arm_variants_2k(skin=skin)
    peek_hand_L_2k, peek_hand_R_2k = _synthesize_cel_peek_hands_2k(skin=skin)
    peek_pv_L, peek_pv_R = [314.0, 378.0], [710.0, 378.0]
    arm_left_idle_2k = arm_vars_2k["arm_left_idle"]
    arm_right_idle_2k = arm_vars_2k["arm_right_idle"]
    arm_left_tap_2k = arm_vars_2k["arm_left_tap"]
    arm_right_tap_2k = arm_vars_2k["arm_right_tap"]
    arm_left_reach_2k = arm_vars_2k["arm_left_reach"]
    arm_right_reach_2k = arm_vars_2k["arm_right_reach"]

    arm_3joint_2k, arm_3joint_pivots = _synthesize_3joint_arms_2k(skin=skin)

    head_2k = _finalize_2k_layer(face_layers_2k["head_base"], single_cc=True, max_hole_area=12000, fringe_clean=False)
    tail_2k = _finalize_2k_layer(tail_2k, single_cc=True, max_hole_area=12000, fringe_clean=False)
    ear_l_2k = _finalize_2k_layer(upscale_hidpi_crisp(ear_l_1k, 2.0, sharpen_amount=0.22, bleed_radius=8), single_cc=True, max_hole_area=12000, fringe_clean=False)
    ear_r_2k = _finalize_2k_layer(upscale_hidpi_crisp(ear_r_1k, 2.0, sharpen_amount=0.22, bleed_radius=8), single_cc=True, max_hole_area=12000, fringe_clean=False)
    ahoge_2k = _finalize_2k_layer(upscale_hidpi_crisp(ahoge_1k, 2.0, sharpen_amount=0.24, bleed_radius=8), single_cc=True, max_hole_area=8000, fringe_clean=False)

    layers_2k: Dict[str, np.ndarray] = {
        "chair_back": _finalize_2k_layer(chair_back_2k, single_cc=True, max_hole_area=16000, fringe_clean=False),
        "tail": tail_2k,
        "hair_back": _finalize_2k_layer(hair_back_2k, single_cc=True, max_hole_area=16000, fringe_clean=False),
        "torso_body": torso_2k,
        "head_base": head_2k,
        "sclera_L": _finalize_2k_layer(face_layers_2k["sclera_L"], single_cc=True, max_hole_area=4000, fringe_clean=False),
        "sclera_R": _finalize_2k_layer(face_layers_2k["sclera_R"], single_cc=True, max_hole_area=4000, fringe_clean=False),
        "eye_iris_L": _finalize_2k_layer(face_layers_2k["eye_iris_L"], single_cc=True, max_hole_area=4000, fringe_clean=False),
        "eye_iris_R": _finalize_2k_layer(face_layers_2k["eye_iris_R"], single_cc=True, max_hole_area=4000, fringe_clean=False),
        "eye_highlight_L": _finalize_2k_layer(face_layers_2k["eye_highlight_L"], single_cc=False, min_area=12, max_hole_area=1000, fringe_clean=False),
        "eye_highlight_R": _finalize_2k_layer(face_layers_2k["eye_highlight_R"], single_cc=False, min_area=12, max_hole_area=1000, fringe_clean=False),
        "eyelid_upper_L": _finalize_2k_layer(face_layers_2k["eyelid_upper_L"], single_cc=True, max_hole_area=2000, fringe_clean=False),
        "eyelid_upper_R": _finalize_2k_layer(face_layers_2k["eyelid_upper_R"], single_cc=True, max_hole_area=2000, fringe_clean=False),
        "eyelid_lower_L": _finalize_2k_layer(face_layers_2k["eyelid_lower_L"], single_cc=True, max_hole_area=2000, fringe_clean=False),
        "eyelid_lower_R": _finalize_2k_layer(face_layers_2k["eyelid_lower_R"], single_cc=True, max_hole_area=2000, fringe_clean=False),
        "brow_L": _finalize_2k_layer(face_layers_2k["brow_L"], single_cc=True, max_hole_area=2000, fringe_clean=False),
        "brow_R": _finalize_2k_layer(face_layers_2k["brow_R"], single_cc=True, max_hole_area=2000, fringe_clean=False),
        "blush": _finalize_2k_layer(face_layers_2k["blush"], single_cc=False, min_area=200, max_hole_area=2000, fringe_clean=False),
        "mouth_closed": _finalize_2k_layer(face_layers_2k["mouth_closed"], single_cc=True, max_hole_area=2000, fringe_clean=False),
        "mouth_a": _finalize_2k_layer(face_layers_2k["mouth_a"], single_cc=True, max_hole_area=2000, fringe_clean=False),
        "mouth_i": _finalize_2k_layer(face_layers_2k["mouth_i"], single_cc=True, max_hole_area=2000, fringe_clean=False),
        "mouth_u": _finalize_2k_layer(face_layers_2k["mouth_u"], single_cc=True, max_hole_area=2000, fringe_clean=False),
        "mouth_o": _finalize_2k_layer(face_layers_2k["mouth_o"], single_cc=True, max_hole_area=2000, fringe_clean=False),
        "eye_lids_mask": _finalize_2k_layer(face_layers_2k["eye_lids_mask"], single_cc=False, min_area=120, max_hole_area=2000, fringe_clean=False),
        "eyes_blink": _finalize_2k_layer(face_layers_2k["eyes_blink"], single_cc=False, min_area=200, max_hole_area=4000, fringe_clean=False),
        "face_happy": _finalize_2k_layer(face_layers_2k["face_happy"], single_cc=False, min_area=160, max_hole_area=4000, fringe_clean=False),
        "ear_left": ear_l_2k,
        "ear_right": ear_r_2k,
        "ahoge": ahoge_2k,
        "hair_bangs_front": _finalize_2k_layer(face_layers_2k["hair_bangs_front"], single_cc=False, min_area=160, max_hole_area=14000, fringe_clean=False),
        "hair_lock_left": lock_l_2k,
        "hair_lock_right": lock_r_2k,
        "keyboard_fg": kb_2k,
        "upper_arm_L": _finalize_2k_layer(arm_3joint_2k["upper_arm_L"], single_cc=True, max_hole_area=4000),
        "upper_arm_R": _finalize_2k_layer(arm_3joint_2k["upper_arm_R"], single_cc=True, max_hole_area=4000),
        "forearm_L": _finalize_2k_layer(arm_3joint_2k["forearm_L"], single_cc=True, max_hole_area=4000),
        "forearm_R": _finalize_2k_layer(arm_3joint_2k["forearm_R"], single_cc=True, max_hole_area=4000),
        "hand_L": _finalize_2k_layer(arm_3joint_2k["hand_L"], single_cc=True, max_hole_area=4000),
        "hand_R": _finalize_2k_layer(arm_3joint_2k["hand_R"], single_cc=True, max_hole_area=4000),
        "arm_left_idle": _finalize_2k_layer(arm_left_idle_2k, single_cc=True, max_hole_area=4000),
        "arm_left_tap": _finalize_2k_layer(arm_left_tap_2k, single_cc=True, max_hole_area=4000),
        "arm_right_idle": _finalize_2k_layer(arm_right_idle_2k, single_cc=True, max_hole_area=4000),
        "arm_right_tap": _finalize_2k_layer(arm_right_tap_2k, single_cc=True, max_hole_area=4000),
        "peek_hand_L": _finalize_2k_layer(peek_hand_L_2k, single_cc=True, max_hole_area=4000),
        "peek_hand_R": _finalize_2k_layer(peek_hand_R_2k, single_cc=True, max_hole_area=4000),
        "arm_left_reach": _finalize_2k_layer(arm_left_reach_2k, single_cc=True, max_hole_area=4000),
        "arm_right_reach": _finalize_2k_layer(arm_right_reach_2k, single_cc=True, max_hole_area=4000),
    }

    extra_pivots: Dict[str, List[float]] = {
        "peek_hand_L": peek_pv_L,
        "peek_hand_R": peek_pv_R,
        "arm_left_reach": [400.0, 526.0],
        "arm_right_reach": [624.0, 526.0],
        **arm_3joint_pivots,
    }
    return layers_2k, clean_base, extra_pivots


def build_legacy_manifest_meta() -> Dict:
    return {
        "version": 1,
        "poseMode": "desk",
        "pivots": {
            "tail": [805, 680],
            "hair_back": [512, 160],
            "torso_body": [512, 620],
            "head_base": [512, 345],
            "eye_iris_L": [460.5, 292],
            "eye_iris_R": [563.5, 292],
            "eye_lids_mask": [512, 292],
            "eyes_blink": [512, 292],
            "face_happy": [512, 318],
            "ear_left": [415, 162],
            "ear_right": [606, 158],
            "ahoge": [508, 108],
            "hair_lock_left": [378, 336],
            "hair_lock_right": [602, 336],
            "keyboard_fg": [512, 920],
            "arm_left_idle": [265, 725],
            "arm_left_tap": [285, 760],
            "arm_right_idle": [760, 725],
            "arm_right_tap": [740, 760],
        },
        "irisTravel": {"maxX": 5.2, "maxY": 3.4},
        "headBounds": [310, 60, 710, 385],
        "headRegion": [0.3, 0.06, 0.7, 0.39],
        "chairRegion": [0.25, 0.45, 0.75, 0.85],
        "cameras": {
            "full": {"scale": 1.0, "centerX": 512, "centerY": 512},
            "half": {"scale": 1.35, "centerX": 512, "centerY": 420},
            "micro": {"scale": 1.9, "centerX": 512, "centerY": 270},
        },
        "sparkleAnchors": {
            "head": [512, 165],
            "leftHand": [275, 795],
            "rightHand": [748, 795],
            "orbitStars": [
                {"x": 132, "y": 195, "r": 28, "speed": 1.5, "phase": 0.2, "pal": 0},
                {"x": 882, "y": 190, "r": 24, "speed": 1.7, "phase": 2.1, "pal": 1},
                {"x": 108, "y": 425, "r": 17, "speed": 2.0, "phase": 3.7, "pal": 2},
            ],
        },
    }


def build_chair_manifest_meta() -> Dict:
    return {
        "version": 2,
        "poseMode": "chair-3q-left",
        "pivots": {
            "chair_back": [740, 420],
            "tail": [746, 622],
            "hair_back": [540, 220],
            "torso_body": [495, 560],
            "head_base": [504, 245],
            "eye_iris_L": [475.5, 214.5],
            "eye_iris_R": [531.0, 211.8],
            "eye_lids_mask": [504, 214],
            "eyes_blink": [504, 214],
            "face_happy": [504, 226],
            "ear_left": [448, 134],
            "ear_right": [552, 130],
            "ahoge": [504, 102],
            "hair_lock_left": [416, 232],
            "hair_lock_right": [580, 230],
            "keyboard_fg": [242, 520],
            "arm_left_idle": [336, 446],
            "arm_left_tap": [290, 470],
            "arm_right_idle": [505, 456],
            "arm_right_tap": [440, 466],
        },
        "irisTravel": {"maxX": 2.9, "maxY": 2.1},
        "headBounds": [388, 36, 616, 272],
        "headRegion": [0.37, 0.03, 0.62, 0.27],
        "chairRegion": [0.58, 0.07, 0.89, 0.72],
        "cameras": {
            "full": {"scale": 1.0, "centerX": 512, "centerY": 520},
            "half": {"scale": 1.54, "centerX": 470, "centerY": 348},
            "micro": {"scale": 2.32, "centerX": 524, "centerY": 228},
        },
        "sparkleAnchors": {
            "head": [504, 118],
            "leftHand": [254, 468],
            "rightHand": [348, 492],
            "orbitStars": [
                {"x": 168, "y": 210, "r": 25, "speed": 1.4, "phase": 0.3, "pal": 0},
                {"x": 885, "y": 145, "r": 22, "speed": 1.7, "phase": 2.0, "pal": 1},
                {"x": 135, "y": 405, "r": 16, "speed": 2.1, "phase": 3.5, "pal": 2},
            ],
        },
    }


def build_chibi_manifest_meta(
    atlas_scale: float = 0.92,
    skin: str = "modest",
    extra_pivots: Optional[Dict[str, List[float]]] = None,
    v5_artmesh: bool = False,
) -> Dict:
    pivots = {
        "chair_back": [512, 420],
        "tail": [798, 695],
        "hair_back": [512, 260],
        "torso_body": [512, 620],
        "head_base": [512, 408],
        "eye_iris_L": [453.5, 328.2],
        "eye_iris_R": [568.5, 328.2],
        "eye_lids_mask": [511.0, 328.2],
        "eyes_blink": [511.0, 328.2],
        "face_happy": [511.0, 348.0],
        "ear_left": [418, 165],
        "ear_right": [606, 165],
        "ahoge": [506, 106],
        "hair_lock_left": [398, 345],
        "hair_lock_right": [624, 345],
        "keyboard_fg": [512, 855],
        "arm_left_idle": [400, 526],
        "arm_left_tap": [400, 526],
        "arm_right_idle": [624, 526],
        "arm_right_tap": [624, 526],
    }
    if v5_artmesh:
        pivots.update({
            "sclera_L": [453.5, 328.2],
            "sclera_R": [568.5, 328.2],
            "eye_highlight_L": [453.5, 328.2],
            "eye_highlight_R": [568.5, 328.2],
            "eyelid_upper_L": [453.5, 310.0],
            "eyelid_upper_R": [568.5, 310.0],
            "eyelid_lower_L": [453.5, 350.0],
            "eyelid_lower_R": [568.5, 350.0],
            "brow_L": [452.0, 286.0],
            "brow_R": [570.0, 286.0],
            "blush": [511.5, 359.0],
            "mouth_closed": [511.5, 385.0],
            "mouth_a": [511.5, 385.0],
            "mouth_i": [511.5, 385.0],
            "mouth_u": [511.5, 385.0],
            "mouth_o": [511.5, 385.0],
            "hair_bangs_front": [512.0, 175.0],
        })
    if extra_pivots:
        pivots.update(extra_pivots)

    cameras: Dict = {
        "full": {"scale": 1.0, "centerX": 512, "centerY": 512},
        "half": {"scale": 1.04, "centerX": 512, "centerY": 514},
        "micro": {"scale": 1.98, "centerX": 512, "centerY": 274},
    }
    if v5_artmesh:
        cameras["compact_perch"] = {"scale": 1.38, "centerX": 512, "centerY": 372}

    rev_str = "chibi-front-starry-v4-hidpi"
    if v5_artmesh:
        rev_str = "chibi-front-starry-academy-v5-artmesh" if skin == "academy" else "chibi-front-starry-v5-artmesh-2k"
    meta: Dict = {
        "version": 3 if v5_artmesh else 2,
        "poseMode": "front-desk",
        "style": "chibi-soft",
        "rigRevision": rev_str,
        "skin": "starry-academy" if skin == "academy" else "starry-modest",
        "idleHandsOffKeyboard": False,
        "atlasScale": round(atlas_scale, 3),
        "pivots": pivots,
        "irisTravel": {"maxX": 3.8, "maxY": 2.4},
        "headBounds": [288, 40, 732, 434],
        "headRegion": [0.30, 0.04, 0.69, 0.41],
        "bellyRegion": [0.37, 0.45, 0.63, 0.74],
        "tailRegion": [0.74, 0.43, 0.98, 0.75],
        "chairRegion": [0.20, 0.24, 0.82, 0.74],
        "cameras": cameras,
        "sparkleAnchors": {
            "head": [512, 118],
            "tail": [885, 575],
            "leftHand": [365, 815],
            "rightHand": [660, 815],
            "orbitStars": [
                {"x": 165, "y": 210, "r": 25, "speed": 1.4, "phase": 0.3, "pal": 0},
                {"x": 860, "y": 195, "r": 22, "speed": 1.7, "phase": 2.0, "pal": 1},
                {"x": 145, "y": 440, "r": 16, "speed": 2.1, "phase": 3.5, "pal": 2},
            ],
        },
        "geometry": {
            "deskKbQuad": [[292.0, 796.0], [732.0, 796.0], [758.0, 894.0], [266.0, 894.0]],
            "eyeLeftCenter": [453.5, 328.2],
            "eyeRightCenter": [568.5, 328.2],
            "eyeRadiiL": [24.0, 21.5],
            "eyeRadiiR": [24.0, 21.5],
            "hipAnchor": [512.0, 745.0],
            "neckAnchor": [512.0, 418.0],
            "bellBow": [512.0, 456.0],
            "starCrown": [512.0, 62.0],
            "starRibbon": [[376.0, 154.0], [648.0, 154.0]],
            "orbitCenter": [512.0, 470.0],
            "earTips": [[348.0, 66.0], [672.0, 66.0]],
            "sleepCap": [622.0, 128.0],
            "milkTea": [168.0, 818.0],
            "runes": [[190, 260], [834, 260], [185, 430], [838, 430]],
            "zzzOrigin": [696.0, 118.0],
            "claws": [[375.0, 810.0], [650.0, 810.0]],
            "bugHome": [650.0, 825.0],
            "bugAlert": [345.0, 150.0],
            "lantern": [188.0, 745.0],
            "recapCard": [512.0, 840.0],
            "pawWave": [680.0, 560.0],
            "keyPopupAnchor": [512.0, 756.0],
            "torsoWalkClip": [
                [360, 380], [664, 380], [668, 565], [648, 700],
                [630, 782], [394, 782], [376, 700], [356, 565],
            ],
            "torsoSitClip": [[350, 380], [674, 380], [674, 784], [350, 784]],
            "deskEmptyClip": [[14, 754], [1010, 754], [1012, 998], [12, 998]],
            "emptyChair": {
                "backPoly": [[340, 460], [684, 460], [704, 720], [320, 720]],
                "seatPoly": [[286, 675], [738, 675], [758, 756], [266, 756]],
                "trimPoly": [[345, 706], [679, 706], [692, 726], [332, 726]],
                "armrestPoly": [[355, 736], [669, 736], [669, 748], [355, 748]],
                "casterClip": [[0, 0], [1, 0], [1, 1], [0, 1]],
            },
            "peekCenterX": 512.0,
            "peekOriginY": 42.0,
            "peekSpan": 345.0,
        },
    }
    if v5_artmesh:
        meta["eyeAperture"] = {
            "L": {"cx": 453.5, "cy": 328.2, "rx": 24.5, "ry": 21.5},
            "R": {"cx": 568.5, "cy": 328.2, "rx": 24.5, "ry": 21.5},
        }
        meta["armKinematics"] = {
            "L": {
                "shoulder": [398.0, 530.0],
                "elbow": [328.0, 646.0],
                "wrist": [356.0, 764.0],
                "upperArmLength": 135.5,
                "forearmLength": 121.3,
                "handLength": 62.8,
                "idleTarget": [298.0, 796.0],
                "keyboardHome": [380.0, 818.0],
            },
            "R": {
                "shoulder": [626.0, 530.0],
                "elbow": [696.0, 646.0],
                "wrist": [668.0, 764.0],
                "upperArmLength": 135.5,
                "forearmLength": 121.3,
                "handLength": 62.8,
                "idleTarget": [726.0, 796.0],
                "keyboardHome": [644.0, 818.0],
            },
        }
        meta["tailSpine"] = [
            [798.0, 695.0],
            [890.0, 710.0],
            [940.0, 620.0],
            [924.0, 535.0],
            [854.0, 492.0],
        ]
        meta["layerDepths"] = {
            "chair_back": -0.35,
            "tail": -0.25,
            "hair_back": -0.20,
            "upper_arm_L": 0.16,
            "upper_arm_R": 0.16,
            "torso_body": 0.20,
            "ear_left": 0.22,
            "ear_right": 0.22,
            "head_base": 0.24,
            "blush": 0.25,
            "sclera_L": 0.26,
            "sclera_R": 0.26,
            "eye_iris_L": 0.27,
            "eye_iris_R": 0.27,
            "eye_highlight_L": 0.28,
            "eye_highlight_R": 0.28,
            "eyelid_upper_L": 0.29,
            "eyelid_upper_R": 0.29,
            "eyelid_lower_L": 0.29,
            "eyelid_lower_R": 0.29,
            "eye_lids_mask": 0.29,
            "eyes_blink": 0.30,
            "face_happy": 0.30,
            "mouth_closed": 0.30,
            "mouth_a": 0.30,
            "mouth_i": 0.30,
            "mouth_u": 0.30,
            "mouth_o": 0.30,
            "brow_L": 0.31,
            "brow_R": 0.31,
            "hair_lock_left": 0.34,
            "hair_lock_right": 0.34,
            "hair_bangs_front": 0.42,
            "ahoge": 0.45,
            "keyboard_fg": 0.52,
            "forearm_L": 0.58,
            "forearm_R": 0.58,
            "hand_L": 0.60,
            "hand_R": 0.60,
            "arm_left_idle": 0.58,
            "arm_left_tap": 0.58,
            "arm_right_idle": 0.58,
            "arm_right_tap": 0.58,
            "arm_left_reach": 0.58,
            "arm_right_reach": 0.58,
            "peek_hand_L": 0.62,
            "peek_hand_R": 0.62,
        }
    return meta


def tight_crop(rgba: np.ndarray, pad: int = 4, snap_even: bool = False) -> Tuple[np.ndarray, Tuple[int, int, int, int]]:
    ch_h, ch_w = rgba.shape[:2]
    ys, xs = np.where(rgba[:, :, 3] > 2)
    if len(xs) == 0:
        return rgba[:8, :8], (0, 0, 8, 8)
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(ch_w, int(xs.max()) + pad + 1)
    y1 = min(ch_h, int(ys.max()) + pad + 1)
    if snap_even:
        x0 = (x0 // 2) * 2
        y0 = (y0 // 2) * 2
        x1 = min(ch_w, ((x1 + 1) // 2) * 2)
        y1 = min(ch_h, ((y1 + 1) // 2) * 2)
    return rgba[y0:y1, x0:x1], (x0, y0, x1 - x0, y1 - y0)


def apply_edge_color_bleed(rgba: np.ndarray, radius: int = 8, fringe_clean: bool = True) -> np.ndarray:
    """
    Nearest-opaque RGB outward dilation (default 8px via cv2.distanceTransformWithLabels)
    into transparent pixels + gentle dark-ink fringe cleanup so WebGL/OpenGL bilinear
    sampling never pulls #FFFFFF studio halos on dark desktops.
    Operates strictly on the active bounding box (+radius+4 pad) for high speed.
    """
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

    # Zero distant RGB outside active bbox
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


def extrude_rgb_bleed(crop: np.ndarray, bleed: int = 8) -> np.ndarray:
    """Backward-compatible wrapper routing to nearest-opaque distance-transform edge bleed."""
    return apply_edge_color_bleed(crop, radius=bleed, fringe_clean=False)


def upscale_hidpi_crisp(
    rgba: np.ndarray,
    scale: float,
    sharpen_amount: float = 0.26,
    bleed_radius: int = 8,
    _allow_crop: bool = True,
) -> np.ndarray:
    """
    Upscale (or rescale) RGBA cleanly using pre-bled RGB channels + Lanczos alpha
    and gentle luminance micro-detail sharpening with zero edge halos.
    Operates on active bbox when canvas is sparse for fast 2048px generation.
    """
    if abs(scale - 1.0) < 1e-3:
        return apply_edge_color_bleed(rgba, radius=bleed_radius, fringe_clean=True)

    h, w = rgba.shape[:2]
    nw = max(4, int(round(w * scale)))
    nh = max(4, int(round(h * scale)))
    ys_nz, xs_nz = np.where(rgba[:, :, 3] > 0)
    if len(xs_nz) == 0:
        return np.zeros((nh, nw, 4), dtype=np.uint8)

    # Fast crop resize when layer occupies <55% of canvas area (keeps exact alignment)
    bw = int(xs_nz.max()) - int(xs_nz.min()) + 1
    bh = int(ys_nz.max()) - int(ys_nz.min()) + 1
    if _allow_crop and (bw * bh) < (w * h * 0.55) and abs(nw - w * scale) < 1.0 and abs(nh - h * scale) < 1.0:
        pad = 14
        x0 = max(0, int(xs_nz.min()) - pad)
        y0 = max(0, int(ys_nz.min()) - pad)
        x1 = min(w, int(xs_nz.max()) + pad + 1)
        y1 = min(h, int(ys_nz.max()) + pad + 1)
        sub_out = upscale_hidpi_crisp(
            rgba[y0:y1, x0:x1], scale, sharpen_amount=sharpen_amount, bleed_radius=bleed_radius, _allow_crop=False
        )
        dx0 = int(round(x0 * scale))
        dy0 = int(round(y0 * scale))
        canvas = np.zeros((nh, nw, 4), dtype=np.uint8)
        sh_s, sw_s = sub_out.shape[:2]
        cx1 = min(nw, dx0 + sw_s)
        cy1 = min(nh, dy0 + sh_s)
        canvas[dy0:cy1, dx0:cx1] = sub_out[:(cy1 - dy0), :(cx1 - dx0)]
        return canvas

    pre = apply_edge_color_bleed(rgba, radius=max(10, bleed_radius + 3), fringe_clean=True)
    rgb_im = Image.fromarray(pre[:, :, :3], mode="RGB").resize((nw, nh), Image.Resampling.LANCZOS)
    a_im = Image.fromarray(pre[:, :, 3], mode="L").resize((nw, nh), Image.Resampling.LANCZOS)
    rgb_arr = np.array(rgb_im, dtype=np.float32)
    a_arr = np.array(a_im, dtype=np.uint8)
    if scale > 1.0 and sharpen_amount > 0.0:
        blur = cv2.GaussianBlur(rgb_arr, (0, 0), 1.0)
        diff = rgb_arr - blur
        luma_diff = 0.299 * diff[:, :, 0] + 0.587 * diff[:, :, 1] + 0.114 * diff[:, :, 2]
        mask = (np.abs(luma_diff) > 2.5) & (a_arr > 24)
        rgb_arr[mask] = np.clip(rgb_arr[mask] + diff[mask] * sharpen_amount, 0.0, 255.0)
    out = np.dstack([np.clip(rgb_arr, 0, 255).astype(np.uint8), a_arr])
    return apply_edge_color_bleed(out, radius=bleed_radius, fringe_clean=False)


HERO_2K_LAYERS = {
    "eye_iris_L", "eye_iris_R", "sclera_L", "sclera_R",
    "eye_highlight_L", "eye_highlight_R",
    "eyelid_upper_L", "eyelid_upper_R", "eyelid_lower_L", "eyelid_lower_R",
    "brow_L", "brow_R", "blush",
    "mouth_closed", "mouth_a", "mouth_i", "mouth_u", "mouth_o",
    "upper_arm_L", "upper_arm_R", "forearm_L", "forearm_R", "hand_L", "hand_R",
    "peek_hand_L", "peek_hand_R", "ear_left", "ear_right", "ahoge",
    "hair_bangs_front",
}

MEDIUM_2K_LAYERS = {
    "head_base", "torso_body", "tail", "hair_lock_left", "hair_lock_right",
    "eye_lids_mask", "eyes_blink", "face_happy", "keyboard_fg",
}


def pack_atlas(
    layers: Dict[str, np.ndarray],
    out_atlas_png: Path,
    out_manifest_js: Path,
    meta: Dict,
    atlas_scale: float = 1.0,
    max_w: int = 2048,
    max_h: int = 2048,
    out_atlas_webp: Optional[Path] = None,
    webp_quality: int = 90,
    manifest_var: str = "GeminiCatRigManifest",
) -> Dict:
    sample_layer = next(iter(layers.values()))
    src_h, src_w = sample_layer.shape[:2]
    is_2k_src = src_w >= 2048 and src_h >= 2048

    base_crops: Dict[str, Tuple[np.ndarray, Tuple[int, int, int, int]]] = {}
    for name, rgba in layers.items():
        if is_2k_src:
            c, (x0, y0, cw, ch) = tight_crop(rgba, pad=4, snap_even=True)
            orig_rect = (x0 // 2, y0 // 2, max(1, cw // 2), max(1, ch // 2))
            base_crops[name] = (c, orig_rect)
        else:
            c, rect = tight_crop(rgba, pad=2)
            base_crops[name] = (c, rect)

    pad = 16
    bleed_px = 8

    def _run_pack(crops_map: Dict[str, Tuple[np.ndarray, Tuple[int, int, int, int]]]) -> Tuple[int, Dict[str, Tuple[int, int, int, int]]]:
        sort_keys = [
            lambda k: (max(crops_map[k][0].shape[0], crops_map[k][0].shape[1]), crops_map[k][0].shape[0] * crops_map[k][0].shape[1]),
            lambda k: (crops_map[k][0].shape[0], crops_map[k][0].shape[1]),
            lambda k: (crops_map[k][0].shape[1], crops_map[k][0].shape[0]),
            lambda k: (crops_map[k][0].shape[0] * crops_map[k][0].shape[1], crops_map[k][0].shape[0]),
            lambda k: (crops_map[k][0].shape[0] + crops_map[k][0].shape[1], crops_map[k][0].shape[0]),
        ]

        def _skyline_pack(order: List[str]) -> Tuple[int, Dict[str, Tuple[int, int, int, int]]]:
            placements: Dict[str, Tuple[int, int, int, int]] = {}
            skyline = [(pad, pad, max_w - pad * 2)]
            max_y = pad
            for name in order:
                c, _ = crops_map[name]
                ch, cw = c.shape[:2]
                rw, rh = cw + pad, ch + pad
                best = None
                for idx, (sx, _, _) in enumerate(skyline):
                    if sx + rw > max_w - pad:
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
                    skyline = [(pad, max_y, max_w - pad * 2)]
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

        def _maxrects_pack(order: List[str], use_baf: bool = False) -> Tuple[int, Dict[str, Tuple[int, int, int, int]]]:
            placements: Dict[str, Tuple[int, int, int, int]] = {}
            free_rects = [(pad, pad, max_w - pad * 2, 4096)]
            max_y = pad
            for name in order:
                c, _ = crops_map[name]
                ch, cw = c.shape[:2]
                rw, rh = cw + pad, ch + pad
                best = None
                for fx, fy, fw, fh in free_rects:
                    if rw <= fw and rh <= fh:
                        fit = (fw * fh - rw * rh) if use_baf else min(fw - rw, fh - rh)
                        score = (fy + rh, fit, fy, fx)
                        if best is None or score < best[0]:
                            best = (score, fx, fy)
                if best is None:
                    return 999999, {}
                _, bx, by = best
                placements[name] = (bx, by, cw, ch)
                max_y = max(max_y, by + rh)
                new_free = []
                for fx, fy, fw, fh in free_rects:
                    if bx >= fx + fw or bx + rw <= fx or by >= fy + fh or by + rh <= fy:
                        new_free.append((fx, fy, fw, fh))
                        continue
                    if bx > fx:
                        new_free.append((fx, fy, bx - fx, fh))
                    if bx + rw < fx + fw:
                        new_free.append((bx + rw, fy, (fx + fw) - (bx + rw), fh))
                    if by > fy:
                        new_free.append((fx, fy, fw, by - fy))
                    if by + rh < fy + fh:
                        new_free.append((fx, by + rh, fw, (fy + fh) - (by + rh)))
                # Fast area-sorted pruning: only check against larger rectangles
                new_free.sort(key=lambda r: r[2] * r[3], reverse=True)
                pruned: List[Tuple[int, int, int, int]] = []
                for r in new_free:
                    rx0, ry0, rwf, rhf = r
                    rx1, ry1 = rx0 + rwf, ry0 + rhf
                    contained = False
                    for o in pruned:
                        if rx0 >= o[0] and ry0 >= o[1] and rx1 <= o[0] + o[2] and ry1 <= o[1] + o[3]:
                            contained = True
                            break
                    if not contained:
                        pruned.append(r)
                        if len(pruned) >= 180:
                            break
                free_rects = pruned
            return max_y, placements

        candidates = (
            [_skyline_pack(sorted(crops_map.keys(), key=sk, reverse=True)) for sk in sort_keys]
            + [_maxrects_pack(sorted(crops_map.keys(), key=sk, reverse=True), False) for sk in sort_keys[:3]]
            + [_maxrects_pack(sorted(crops_map.keys(), key=sk, reverse=True), True) for sk in sort_keys[:2]]
        )
        return min(candidates, key=lambda res: res[0])

    if is_2k_src:
        # Try highest tier multipliers first so hero 2k layers stay crisp 1.0x (2.0x of 1024)
        # while total atlas remains <= max_w x max_h (2048x2048).
        crops: Dict[str, Tuple[np.ndarray, Tuple[int, int, int, int]]] = {}
        max_y, placements = 999999, {}
        for tier_mult in (1.0, 0.92, 0.84, 0.76, 0.68, 0.60, 0.52):
            trial_crops: Dict[str, Tuple[np.ndarray, Tuple[int, int, int, int]]] = {}
            est_area = 0
            for name, (c, rect) in base_crops.items():
                if name in HERO_2K_LAYERS:
                    sc = 1.0
                elif name in MEDIUM_2K_LAYERS:
                    sc = min(1.0, 0.88 * tier_mult)
                else:
                    sc = min(1.0, 0.68 * tier_mult)
                ew = max(4, int(round(c.shape[1] * sc))) + pad
                eh = max(4, int(round(c.shape[0] * sc))) + pad
                est_area += ew * eh
                trial_crops[name] = (c, rect, sc)  # type: ignore[assignment]
            if est_area > max_w * max_h * 0.93 and tier_mult > 0.55:
                continue
            built_crops: Dict[str, Tuple[np.ndarray, Tuple[int, int, int, int]]] = {}
            for name, (c, rect, sc) in trial_crops.items():  # type: ignore[misc]
                if sc < 0.999:
                    c_scaled = upscale_hidpi_crisp(c, sc, sharpen_amount=0.14, bleed_radius=bleed_px)
                else:
                    c_scaled = apply_edge_color_bleed(c, radius=bleed_px, fringe_clean=False)
                built_crops[name] = (c_scaled, rect)
            ty, tpl = _run_pack(built_crops)
            if int(np.ceil((ty + pad) / 16.0) * 16) <= max_h:
                crops = built_crops
                max_y, placements = ty, tpl
                break
        if not crops:
            crops = built_crops
            max_y, placements = ty, tpl
    else:
        crops = {}
        for name, (c, rect) in base_crops.items():
            if abs(atlas_scale - 1.0) > 1e-3:
                c = upscale_hidpi_crisp(c, atlas_scale, sharpen_amount=0.18, bleed_radius=bleed_px)
            else:
                c = apply_edge_color_bleed(c, radius=bleed_px, fringe_clean=True)
            crops[name] = (c, rect)
        max_y, placements = _run_pack(crops)

    atlas_h = int(np.ceil((max_y + pad) / 16.0) * 16)
    atlas = np.zeros((atlas_h, max_w, 4), dtype=np.uint8)

    layer_meta = {}
    for name in layers.keys():
        c, (orig_x, orig_y, orig_w, orig_h) = crops[name]
        ax, ay, cw, ch = placements[name]
        padded = np.zeros((ch + bleed_px * 2, cw + bleed_px * 2, 4), dtype=np.uint8)
        padded[bleed_px:bleed_px + ch, bleed_px:bleed_px + cw] = c
        padded = apply_edge_color_bleed(padded, radius=bleed_px, fringe_clean=False)
        y_a0, y_a1 = max(0, ay - bleed_px), min(atlas_h, ay + ch + bleed_px)
        x_a0, x_a1 = max(0, ax - bleed_px), min(max_w, ax + cw + bleed_px)
        sy0, sy1 = bleed_px - (ay - y_a0), bleed_px + ch + (y_a1 - (ay + ch))
        sx0, sx1 = bleed_px - (ax - x_a0), bleed_px + cw + (x_a1 - (ax + cw))
        existing = atlas[y_a0:y_a1, x_a0:x_a1]
        patch = padded[sy0:sy1, sx0:sx1]
        use_patch = existing[:, :, 3] == 0
        existing[use_patch] = patch[use_patch]
        atlas[y_a0:y_a1, x_a0:x_a1] = existing
        atlas[ay:ay + ch, ax:ax + cw] = c

        layer_meta[name] = {
            "atlas": [ax, ay, cw, ch],
            "orig": [orig_x, orig_y, orig_w, orig_h],
        }

    atlas_im = Image.fromarray(atlas, mode="RGBA")
    atlas_im.save(out_atlas_png, optimize=True)
    if out_atlas_webp is not None:
        q = webp_quality
        while q >= 68:
            atlas_im.save(
                out_atlas_webp,
                format="WEBP",
                quality=q,
                alpha_quality=96,
                method=6,
            )
            if out_atlas_webp.stat().st_size <= 585_000 or q <= 68:
                break
            q -= 4
        print(
            f"Packed WebP atlas: {out_atlas_webp} ({max_w}x{atlas_h}, q={q}, "
            f"{out_atlas_webp.stat().st_size / 1024:.1f} KB, "
            f"{(max_w * atlas_h * 4) / (1024 * 1024):.2f} MB VRAM)"
        )

    manifest = {
        "baseSize": [W, H],
        "atlasSize": [max_w, atlas_h],
        **meta,
        "layers": layer_meta,
    }

    js_text = (
        "// Auto-generated by scripts/build_live2d_rig.py — do not edit by hand.\n"
        "(function (global) {\n"
        "  'use strict';\n"
        f"  global.{manifest_var} = {json.dumps(manifest, separators=(',', ':'))};\n"
        "})(window);\n"
    )
    out_manifest_js.write_text(js_text, encoding="utf-8")
    print(f"Packed PNG atlas:  {out_atlas_png} ({max_w}x{atlas_h}, {out_atlas_png.stat().st_size / 1024:.1f} KB)")
    return manifest


def alpha_over(dst: np.ndarray, src: np.ndarray) -> np.ndarray:
    """Fast active-bbox Porter-Duff alpha_over compositing."""
    a_src = src[:, :, 3]
    row_any = np.any(a_src > 0, axis=1)
    if not np.any(row_any):
        return dst
    col_any = np.any(a_src > 0, axis=0)
    y0 = int(np.argmax(row_any))
    y1 = int(len(row_any) - np.argmax(row_any[::-1]))
    x0 = int(np.argmax(col_any))
    x1 = int(len(col_any) - np.argmax(col_any[::-1]))

    out = dst.copy()
    s_sub = src[y0:y1, x0:x1]
    d_sub = dst[y0:y1, x0:x1]
    sa = s_sub[:, :, 3:4].astype(np.float32) / 255.0
    da = d_sub[:, :, 3:4].astype(np.float32) / 255.0
    out_a = sa + da * (1.0 - sa)
    safe_a = np.maximum(out_a, 1e-5)
    out_rgb = (
        s_sub[:, :, :3].astype(np.float32) * sa
        + d_sub[:, :, :3].astype(np.float32) * da * (1.0 - sa)
    ) / safe_a
    out[y0:y1, x0:x1] = np.concatenate([
        np.clip(out_rgb, 0, 255),
        np.clip(out_a * 255.0, 0, 255),
    ], axis=2).astype(np.uint8)
    return out


def _clip_to_mask(src: np.ndarray, mask_rgba: np.ndarray) -> np.ndarray:
    """Stencil-clip `src` RGBA to `mask_rgba` alpha channel (simulating WebGL eye stencil)."""
    out = src.copy()
    m = mask_rgba[:, :, 3].astype(np.float32) / 255.0
    out[:, :, 3] = np.clip(out[:, :, 3].astype(np.float32) * m, 0, 255).astype(np.uint8)
    return out


def compose_state(
    layers: Dict[str, np.ndarray],
    left_tap: bool,
    right_tap: bool,
    happy: bool,
    blink: bool,
    iris_dx: float = 0.0,
    iris_dy: float = 0.0,
    reach_left: bool = False,
    reach_right: bool = False,
    mouth_viseme: Optional[str] = None,
    use_3joint: bool = False,
) -> np.ndarray:
    sample = next(iter(layers.values()))
    ch, cw = sample.shape[:2]
    sc = cw / float(W)
    canvas = np.zeros((ch, cw, 4), dtype=np.uint8)
    for name in ("chair_back", "tail", "hair_back"):
        if name in layers:
            canvas = alpha_over(canvas, layers[name])

    if use_3joint and not left_tap and not reach_left and "upper_arm_L" in layers:
        canvas = alpha_over(canvas, layers["upper_arm_L"])
    if use_3joint and not right_tap and not reach_right and "upper_arm_R" in layers:
        canvas = alpha_over(canvas, layers["upper_arm_R"])

    for name in ("torso_body", "ear_left", "ear_right", "head_base"):
        if name in layers:
            canvas = alpha_over(canvas, layers[name])

    is_v5_face = "sclera_L" in layers and "eyelid_upper_L" in layers
    if is_v5_face:
        if "blush" in layers:
            canvas = alpha_over(canvas, layers["blush"])
        if blink and not happy and "eyes_blink" in layers:
            canvas = alpha_over(canvas, layers["eyes_blink"])
        else:
            for side in ("L", "R"):
                scl = layers[f"sclera_{side}"]
                canvas = alpha_over(canvas, scl)
                ir = layers[f"eye_iris_{side}"]
                hl = layers[f"eye_highlight_{side}"]
                if iris_dx != 0.0 or iris_dy != 0.0:
                    M = np.float32([[1, 0, iris_dx * sc], [0, 1, iris_dy * sc]])
                    ir = cv2.warpAffine(ir, M, (cw, ch), flags=cv2.INTER_LINEAR, borderValue=(0, 0, 0, 0))
                    hl = cv2.warpAffine(hl, M, (cw, ch), flags=cv2.INTER_LINEAR, borderValue=(0, 0, 0, 0))
                canvas = alpha_over(canvas, _clip_to_mask(ir, scl))
                canvas = alpha_over(canvas, _clip_to_mask(hl, scl))
                canvas = alpha_over(canvas, layers[f"eyelid_upper_{side}"])
                canvas = alpha_over(canvas, layers[f"eyelid_lower_{side}"])
        for name in ("brow_L", "brow_R"):
            if name in layers:
                canvas = alpha_over(canvas, layers[name])
        m_key = mouth_viseme or ("mouth_a" if happy else "mouth_closed")
        if m_key in layers:
            canvas = alpha_over(canvas, layers[m_key])
        if "hair_bangs_front" in layers:
            canvas = alpha_over(canvas, layers["hair_bangs_front"])
    else:
        for side in ("eye_iris_L", "eye_iris_R"):
            ir = layers[side]
            if iris_dx != 0.0 or iris_dy != 0.0:
                M = np.float32([[1, 0, iris_dx * sc], [0, 1, iris_dy * sc]])
                ir = cv2.warpAffine(ir, M, (cw, ch), flags=cv2.INTER_LINEAR, borderValue=(0, 0, 0, 0))
            canvas = alpha_over(canvas, ir)
        canvas = alpha_over(canvas, layers["eye_lids_mask"])
        if blink and not happy:
            canvas = alpha_over(canvas, layers["eyes_blink"])
        if happy:
            canvas = alpha_over(canvas, layers["face_happy"])

    for name in ("ahoge", "hair_lock_left", "hair_lock_right", "keyboard_fg"):
        if name in layers:
            canvas = alpha_over(canvas, layers[name])

    # Subtle soft contact drop shadow beneath visible 3-joint wrists/hands on desk mat & pastel keycaps
    if use_3joint and "keyboard_fg" in layers:
        sh_src = np.zeros((ch, cw, 4), dtype=np.uint8)
        has_sh = False
        if not left_tap and not reach_left:
            for nm in ("hand_L", "forearm_L"):
                if nm in layers:
                    sh_src = alpha_over(sh_src, layers[nm])
                    has_sh = True
        if not right_tap and not reach_right:
            for nm in ("hand_R", "forearm_R"):
                if nm in layers:
                    sh_src = alpha_over(sh_src, layers[nm])
                    has_sh = True
        if has_sh:
            kb_alpha = layers["keyboard_fg"][:, :, 3].astype(np.float32) / 255.0
            M_sh = np.float32([[1, 0, 0.0], [0, 1, 7.0 * sc]])
            sh_shift = cv2.warpAffine(sh_src[:, :, 3], M_sh, (cw, ch), flags=cv2.INTER_LINEAR, borderValue=0)
            sh_blur = cv2.GaussianBlur(sh_shift.astype(np.float32) / 255.0, (0, 0), 5.5 * sc)
            sh_mask = np.clip(sh_blur * kb_alpha * 0.28, 0.0, 1.0)
            drop = np.zeros((ch, cw, 4), dtype=np.uint8)
            drop[:, :, :3] = np.array([22, 18, 52], dtype=np.uint8)
            drop[:, :, 3] = np.clip(sh_mask * 255.0, 0, 255).astype(np.uint8)
            canvas = alpha_over(canvas, drop)

    if use_3joint and not left_tap and not reach_left and "forearm_L" in layers:
        for nm in ("hand_L", "forearm_L"):
            canvas = alpha_over(canvas, layers[nm])
    elif reach_left and "arm_left_reach" in layers:
        canvas = alpha_over(canvas, layers["arm_left_reach"])
    else:
        canvas = alpha_over(canvas, layers["arm_left_tap" if left_tap else "arm_left_idle"])

    if use_3joint and not right_tap and not reach_right and "forearm_R" in layers:
        for nm in ("hand_R", "forearm_R"):
            canvas = alpha_over(canvas, layers[nm])
    elif reach_right and "arm_right_reach" in layers:
        canvas = alpha_over(canvas, layers["arm_right_reach"])
    else:
        canvas = alpha_over(canvas, layers["arm_right_tap" if right_tap else "arm_right_idle"])
    return canvas


def render_squeezed_peek_preview(layers: Dict[str, np.ndarray], meta: Dict) -> np.ndarray:
    """Render exact drawSqueezedPeek composition into a square RGBA preview canvas."""
    sample = next(iter(layers.values()))
    ch, cw = sample.shape[:2]
    res_sc = cw / float(W)
    g = meta.get("geometry", {})
    peek_cx = float(g.get("peekCenterX", 512.0)) * res_sc
    peek_top_y = float(g.get("peekOriginY", 42.0)) * res_sc
    peek_span = float(g.get("peekSpan", 345.0)) * res_sc
    pw, ph_full = 296, 84
    peek_top = 2
    ph = ph_full - peek_top
    sc = ph / peek_span
    cx = pw * 0.55

    peek_src = np.zeros((ch, cw, 4), dtype=np.uint8)
    seq = (
        "ear_left", "ear_right", "head_base",
        "sclera_L", "sclera_R", "eye_iris_L", "eye_iris_R",
        "eye_highlight_L", "eye_highlight_R",
        "eyelid_upper_L", "eyelid_upper_R", "eyelid_lower_L", "eyelid_lower_R",
        "brow_L", "brow_R", "blush", "hair_bangs_front",
        "ahoge", "peek_hand_L", "peek_hand_R",
    ) if "sclera_L" in layers else (
        "ear_left", "ear_right", "head_base",
        "eye_iris_L", "eye_iris_R", "eye_lids_mask",
        "ahoge", "peek_hand_L", "peek_hand_R",
    )
    for name in seq:
        if name in layers:
            part = layers[name]
            if name in ("eye_iris_L", "eye_highlight_L") and "sclera_L" in layers:
                part = _clip_to_mask(part, layers["sclera_L"])
            elif name in ("eye_iris_R", "eye_highlight_R") and "sclera_R" in layers:
                part = _clip_to_mask(part, layers["sclera_R"])
            peek_src = alpha_over(peek_src, part)

    M = np.float32([
        [sc, 0.0, cx - peek_cx * sc],
        [0.0, sc, peek_top - peek_top_y * sc],
    ])
    strip = cv2.warpAffine(peek_src, M, (pw, ph_full), flags=cv2.INTER_LANCZOS4, borderValue=(0, 0, 0, 0))
    strip[:peek_top, :, :] = 0
    tile = np.zeros((300, 300, 4), dtype=np.uint8)
    y_off = (300 - ph_full) // 2
    tile[y_off:y_off + ph_full, 2:2 + pw] = strip
    return tile


def render_camera_crop(rgba: np.ndarray, cam: Dict) -> np.ndarray:
    ch, cw = rgba.shape[:2]
    res_sc = cw / float(W)
    scale = float(cam.get("scale", 1.0))
    cx = float(cam.get("centerX", W * 0.5)) * res_sc
    cy = float(cam.get("centerY", H * 0.5)) * res_sc
    if abs(scale - 1.0) < 1e-3 and abs(cx - cw * 0.5) < 1.0 and abs(cy - ch * 0.5) < 1.0:
        return rgba
    M = np.float32([
        [scale, 0.0, cw * 0.5 - cx * scale],
        [0.0, scale, ch * 0.5 - cy * scale],
    ])
    return cv2.warpAffine(rgba, M, (cw, ch), flags=cv2.INTER_LANCZOS4, borderValue=(0, 0, 0, 0))


def build_fallback_spritesheet(layers: Dict[str, np.ndarray], out_sprite_png: Path) -> None:
    """Build crisp 4-frame transparent horizontal sprite sheet [idle, leftTap, rightTap, bothHappy]."""
    fw, fh = 384, 384
    frames = [
        compose_state(layers, False, False, False, False, use_3joint=True),
        compose_state(layers, True, False, False, False, use_3joint=True),
        compose_state(layers, False, True, False, False, use_3joint=True),
        compose_state(layers, True, True, True, False, use_3joint=True),
    ]
    sheet = Image.new("RGBA", (fw * 4, fh), (0, 0, 0, 0))
    for i, f_rgba in enumerate(frames):
        im = Image.fromarray(f_rgba, mode="RGBA").resize((fw, fh), Image.Resampling.LANCZOS)
        sheet.paste(im, (i * fw, 0))
    sheet.save(out_sprite_png, optimize=True)
    print(f"Saved fallback sprite sheet: {out_sprite_png} ({fw*4}x{fh}, {out_sprite_png.stat().st_size // 1024} KB)")


def export_cubism_layers(
    layers: Dict[str, np.ndarray],
    meta: Dict,
    export_dir: Path,
) -> None:
    """Save full 2048x2048 aligned RGBA PNGs for every layer + cubism_parameter_spec.json."""
    export_dir.mkdir(parents=True, exist_ok=True)
    sample = next(iter(layers.values()))
    ch, cw = sample.shape[:2]
    scale_to_2k = 2048.0 / float(cw)

    layer_specs = []
    draw_order = [
        "chair_back", "tail", "hair_back", "upper_arm_L", "upper_arm_R", "torso_body",
        "ear_left", "ear_right", "head_base", "blush",
        "sclera_L", "sclera_R", "eye_iris_L", "eye_iris_R", "eye_highlight_L", "eye_highlight_R",
        "eyelid_upper_L", "eyelid_upper_R", "eyelid_lower_L", "eyelid_lower_R",
        "brow_L", "brow_R",
        "mouth_closed", "mouth_a", "mouth_i", "mouth_u", "mouth_o",
        "eye_lids_mask", "eyes_blink", "face_happy",
        "hair_lock_left", "hair_lock_right", "hair_bangs_front", "ahoge",
        "keyboard_fg",
        "hand_L", "hand_R", "forearm_L", "forearm_R",
        "arm_left_idle", "arm_left_tap", "arm_left_reach",
        "arm_right_idle", "arm_right_tap", "arm_right_reach",
        "peek_hand_L", "peek_hand_R",
    ]
    ordered_names = [n for n in draw_order if n in layers] + [n for n in layers if n not in draw_order]
    depths = meta.get("layerDepths", {})
    pivots = meta.get("pivots", {})

    for idx, name in enumerate(ordered_names):
        rgba = layers[name]
        if abs(scale_to_2k - 1.0) > 1e-3:
            rgba_2k = upscale_hidpi_crisp(rgba, scale_to_2k, sharpen_amount=0.20, bleed_radius=8)
        else:
            rgba_2k = apply_edge_color_bleed(rgba, radius=8, fringe_clean=False)
        out_path = export_dir / f"{name}.png"
        Image.fromarray(rgba_2k, mode="RGBA").save(out_path, compress_level=5)
        pv_1k = pivots.get(name, [512.0, 512.0])
        layer_specs.append({
            "id": name,
            "file": f"{name}.png",
            "drawOrder": (idx + 1) * 10,
            "zDepth": depths.get(name, 0.0),
            "pivot1024": pv_1k,
            "pivot2048": [round(pv_1k[0] * 2.0, 2), round(pv_1k[1] * 2.0, 2)],
        })

    spec = {
        "schema": "cubism-psd-layer-spec-v1",
        "canvasSize": [2048, 2048],
        "logicalBaseSize": [1024, 1024],
        "rigRevision": meta.get("rigRevision"),
        "skin": meta.get("skin"),
        "eyeAperture": meta.get("eyeAperture"),
        "armKinematics": meta.get("armKinematics"),
        "tailSpine": meta.get("tailSpine"),
        "cameras": meta.get("cameras"),
        "parameters": [
            {"id": "ParamAngleX", "min": -30, "default": 0, "max": 30, "targets": ["head_base", "hair_bangs_front", "ear_left", "ear_right", "ahoge", "brow_L", "brow_R", "sclera_L", "sclera_R", "eye_iris_L", "eye_iris_R", "eye_highlight_L", "eye_highlight_R", "eyelid_upper_L", "eyelid_upper_R", "eyelid_lower_L", "eyelid_lower_R", "blush", "mouth_closed", "mouth_a", "mouth_i", "mouth_u", "mouth_o", "hair_back"]},
            {"id": "ParamAngleY", "min": -30, "default": 0, "max": 30, "targets": ["head_base", "hair_bangs_front", "ear_left", "ear_right", "ahoge", "chair_back"]},
            {"id": "ParamAngleZ", "min": -30, "default": 0, "max": 30, "targets": ["head_base", "hair_bangs_front", "ear_left", "ear_right", "hair_lock_left", "hair_lock_right"]},
            {"id": "ParamEyeLOpen", "min": 0, "default": 1, "max": 1, "targets": ["eyelid_upper_L", "eyelid_lower_L", "sclera_L"]},
            {"id": "ParamEyeROpen", "min": 0, "default": 1, "max": 1, "targets": ["eyelid_upper_R", "eyelid_lower_R", "sclera_R"]},
            {"id": "ParamEyeBallX", "min": -1, "default": 0, "max": 1, "targets": ["eye_iris_L", "eye_iris_R", "eye_highlight_L", "eye_highlight_R"]},
            {"id": "ParamEyeBallY", "min": -1, "default": 0, "max": 1, "targets": ["eye_iris_L", "eye_iris_R", "eye_highlight_L", "eye_highlight_R"]},
            {"id": "ParamBrowLY", "min": -1, "default": 0, "max": 1, "targets": ["brow_L"]},
            {"id": "ParamBrowRY", "min": -1, "default": 0, "max": 1, "targets": ["brow_R"]},
            {"id": "ParamMouthOpenY", "min": 0, "default": 0, "max": 1, "targets": ["mouth_closed", "mouth_a", "mouth_i", "mouth_u", "mouth_o"]},
            {"id": "ParamMouthForm", "min": -1, "default": 0, "max": 1, "targets": ["mouth_closed", "mouth_a", "mouth_i", "mouth_u", "mouth_o"]},
            {"id": "ParamCheek", "min": 0, "default": 0.45, "max": 1, "targets": ["blush"]},
            {"id": "ParamBreath", "min": 0, "default": 0, "max": 1, "targets": ["torso_body", "head_base", "upper_arm_L", "upper_arm_R"]},
            {"id": "ParamHairFront", "min": -1, "default": 0, "max": 1, "targets": ["hair_bangs_front", "ahoge"]},
            {"id": "ParamHairSide", "min": -1, "default": 0, "max": 1, "targets": ["hair_lock_left", "hair_lock_right"]},
            {"id": "ParamHairBack", "min": -1, "default": 0, "max": 1, "targets": ["hair_back"]},
            {"id": "ParamTailWag", "min": -1, "default": 0, "max": 1, "targets": ["tail"]},
            {"id": "ParamArmLShoulder", "min": -45, "default": 0, "max": 45, "targets": ["upper_arm_L"]},
            {"id": "ParamArmLElbow", "min": -65, "default": 0, "max": 65, "targets": ["forearm_L"]},
            {"id": "ParamArmLHand", "min": -35, "default": 0, "max": 35, "targets": ["hand_L"]},
            {"id": "ParamArmRShoulder", "min": -45, "default": 0, "max": 45, "targets": ["upper_arm_R"]},
            {"id": "ParamArmRElbow", "min": -65, "default": 0, "max": 65, "targets": ["forearm_R"]},
            {"id": "ParamArmRHand", "min": -35, "default": 0, "max": 35, "targets": ["hand_R"]},
        ],
        "layers": layer_specs,
    }
    spec_path = export_dir / "cubism_parameter_spec.json"
    spec_path.write_text(json.dumps(spec, indent=2), encoding="utf-8")
    print(f"Exported {len(layer_specs)} Cubism 2048x2048 layers + spec to {export_dir}")


def render_qa_v5_sheet(
    layers: Dict[str, np.ndarray],
    out_path: Path,
) -> None:
    """
    Generate 6-panel v5 inspection sheet:
      (1) Empty chair_back on dark #0e1120
      (2) Face closeup (head_base+sclera+iris+highlight+eyelid+brow+blush+bangs) on light #f8f9ff
      (3) All 5 mouth_* visemes rendered on face closeup
      (4) Isolated 3-joint upper_arm+forearm+hand L/R on dark #0e1120
      (5) Full assembled character + chair + keyboard on dark #0e1120
      (6) Full assembled character on light #f8f9ff
    """
    from PIL import ImageFont
    try:
        font_title = ImageFont.load_default(size=20)
        font_sub = ImageFont.load_default(size=16)
    except TypeError:
        font_title = ImageFont.load_default()
        font_sub = ImageFont.load_default()

    dark_bg = (14, 17, 32)      # #0e1120
    light_bg = (248, 249, 255)  # #f8f9ff
    pw, ph = 720, 720
    pad = 24
    hdr = 38

    sheet = Image.new("RGB", (3 * pw + 4 * pad, 2 * (ph + hdr) + 3 * pad), (18, 22, 38))
    draw = ImageDraw.Draw(sheet)

    def _paste_rgba_on_bg(rgba_arr: np.ndarray, bg_rgb: Tuple[int, int, int], crop_2k: Optional[Tuple[int, int, int, int]] = None, size: Tuple[int, int] = (pw, ph)) -> Image.Image:
        src = rgba_arr
        if crop_2k is not None:
            x0, y0, x1, y1 = crop_2k
            src = src[y0:y1, x0:x1]
        im = Image.fromarray(src, mode="RGBA").resize(size, Image.Resampling.LANCZOS)
        bg = Image.new("RGB", size, bg_rgb)
        bg.paste(im, (0, 0), im)
        return bg

    # Panel 1: Empty chair_back on dark #0e1120 (1:1 square crop)
    p1 = _paste_rgba_on_bg(layers["chair_back"], dark_bg, crop_2k=(240, 100, 1808, 1668))

    # Panel 2: Face closeup on light #f8f9ff (head_base -> blush -> sclera -> iris -> highlight -> eyelids -> brow -> mouth -> bangs ON TOP)
    face_comp = np.zeros_like(layers["head_base"])
    for nm in ("ear_left", "ear_right", "head_base", "blush", "sclera_L", "sclera_R"):
        face_comp = alpha_over(face_comp, layers[nm])
    for side in ("L", "R"):
        scl = layers[f"sclera_{side}"]
        face_comp = alpha_over(face_comp, _clip_to_mask(layers[f"eye_iris_{side}"], scl))
        face_comp = alpha_over(face_comp, _clip_to_mask(layers[f"eye_highlight_{side}"], scl))
        face_comp = alpha_over(face_comp, layers[f"eyelid_upper_{side}"])
        face_comp = alpha_over(face_comp, layers[f"eyelid_lower_{side}"])
    for nm in ("brow_L", "brow_R", "mouth_closed", "hair_bangs_front", "ahoge"):
        face_comp = alpha_over(face_comp, layers[nm])
    p2 = _paste_rgba_on_bg(face_comp, light_bg, crop_2k=(620, 140, 1428, 948))

    # Panel 3: All 5 mouth_* visemes on face closeup (#f8f9ff, 1:1 square tiles)
    p3 = Image.new("RGB", (pw, ph), light_bg)
    d3 = ImageDraw.Draw(p3)
    visemes = ["mouth_closed", "mouth_a", "mouth_i", "mouth_u", "mouth_o"]
    # Render base face crop without mouth once
    face_nomouth = np.zeros_like(layers["head_base"])
    for nm in ("head_base", "blush", "sclera_L", "sclera_R"):
        face_nomouth = alpha_over(face_nomouth, layers[nm])
    for side in ("L", "R"):
        scl = layers[f"sclera_{side}"]
        face_nomouth = alpha_over(face_nomouth, _clip_to_mask(layers[f"eye_iris_{side}"], scl))
        face_nomouth = alpha_over(face_nomouth, _clip_to_mask(layers[f"eye_highlight_{side}"], scl))
        face_nomouth = alpha_over(face_nomouth, layers[f"eyelid_upper_{side}"])
        face_nomouth = alpha_over(face_nomouth, layers[f"eyelid_lower_{side}"])
    for nm in ("brow_L", "brow_R"):
        face_nomouth = alpha_over(face_nomouth, layers[nm])
    # 3 top + 2 bottom lower-face/mouth 1:1 tiles (bangs on top after mouth)
    tw, th = 228, 228
    positions = [(12, 48), (246, 48), (480, 48), (129, 376), (363, 376)]
    for v_name, (tx, ty) in zip(visemes, positions):
        comp_v = alpha_over(face_nomouth, layers[v_name])
        comp_v = alpha_over(comp_v, layers["hair_bangs_front"])
        tile_im = _paste_rgba_on_bg(comp_v, light_bg, crop_2k=(824, 540, 1224, 940), size=(tw, th))
        p3.paste(tile_im, (tx, ty))
        d3.rectangle([tx, ty, tx + tw - 1, ty + th - 1], outline=(200, 205, 230), width=2)
        d3.text((tx + 10, ty + th + 8), v_name, fill=(38, 30, 66), font=font_sub)

    # Panel 4: Isolated 3-joint upper_arm + forearm + hand L/R on dark #0e1120 (1:1 square crop)
    arms_comp = np.zeros_like(layers["head_base"])
    for nm in ("upper_arm_L", "hand_L", "forearm_L", "upper_arm_R", "hand_R", "forearm_R"):
        arms_comp = alpha_over(arms_comp, layers[nm])
    p4 = _paste_rgba_on_bg(arms_comp, dark_bg, crop_2k=(524, 880, 1524, 1880))

    # Panel 5 & 6: Full assembled character + chair + keyboard (v5 3-joint arms + precision face) on dark & light
    full_comp = compose_state(layers, False, False, False, False, use_3joint=True)
    p5 = _paste_rgba_on_bg(full_comp, dark_bg)
    p6 = _paste_rgba_on_bg(full_comp, light_bg)

    panels = [
        ("1. Empty chair_back (#0e1120)", p1),
        ("2. Face Closeup (#f8f9ff)", p2),
        ("3. 5 Mouth Visemes (#f8f9ff)", p3),
        ("4. Isolated 3-Joint Arms L/R (#0e1120)", p4),
        ("5. Full Assembled v5 Rig (#0e1120)", p5),
        ("6. Full Assembled v5 Rig (#f8f9ff)", p6),
    ]
    for idx, (title, im) in enumerate(panels):
        r, c = divmod(idx, 3)
        x0 = pad + c * (pw + pad)
        y0 = pad + r * (ph + hdr + pad)
        draw.text((x0, y0), title, fill=(232, 238, 255), font=font_title)
        sheet.paste(im, (x0, y0 + hdr))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path)
    print(f"Saved 6-panel v5 QA sheet: {out_path} ({sheet.size[0]}x{sheet.size[1]}, {out_path.stat().st_size // 1024} KB)")


def save_qa_visuals(
    layers: Dict[str, np.ndarray],
    scratch: Path,
    cameras: Dict,
    prefix: str = "qa_chair",
    kb_quad: Optional[List[List[float]]] = None,
    meta: Optional[Dict] = None,
) -> None:
    names = list(layers.keys())
    cell = 240
    cols = 5
    rows = int(np.ceil(len(names) / cols))
    cb = np.zeros((cell, cell, 3), dtype=np.uint8)
    for y in range(cell):
        for x in range(cell):
            cb[y, x] = (34, 41, 62) if ((x // 16 + y // 16) % 2 == 0) else (24, 30, 48)

    sheet1 = Image.new("RGB", (cols * (cell + 12) + 12, rows * (cell + 32) + 12), (15, 23, 42))
    d1 = ImageDraw.Draw(sheet1)
    for idx, name in enumerate(names):
        r, c = divmod(idx, cols)
        x0 = 12 + c * (cell + 12)
        y0 = 12 + r * (cell + 32)
        layer_im = Image.fromarray(layers[name], mode="RGBA").resize((cell, cell), Image.Resampling.LANCZOS)
        bg_im = Image.fromarray(cb.copy(), mode="RGB")
        bg_im.paste(layer_im, (0, 0), layer_im)
        sheet1.paste(bg_im, (x0, y0 + 20))
        d1.text((x0, y0 + 2), name, fill=(226, 232, 240))
    sheet1.save(scratch / f"{prefix}_layers.png")

    idle_comp = compose_state(layers, False, False, False, False, use_3joint=True)
    if kb_quad:
        kb_overlay = Image.fromarray(idle_comp.copy(), mode="RGBA")
        kd = ImageDraw.Draw(kb_overlay)
        sc = idle_comp.shape[1] / float(W)
        pts = [(p[0] * sc, p[1] * sc) for p in kb_quad]
        kd.polygon(pts, outline=(56, 189, 248, 255), width=max(3, int(round(4 * sc))))
        for u in (0.2, 0.4, 0.6, 0.8):
            tx = pts[0][0] + (pts[1][0] - pts[0][0]) * u
            ty = pts[0][1] + (pts[1][1] - pts[0][1]) * u
            bx = pts[3][0] + (pts[2][0] - pts[3][0]) * u
            by = pts[3][1] + (pts[2][1] - pts[3][1]) * u
            kd.line([(tx, ty), (bx, by)], fill=(244, 114, 182, 210), width=max(2, int(round(2 * sc))))
        idle_kb_check = np.array(kb_overlay)
    else:
        idle_kb_check = idle_comp

    states = [
        ("idle_kb_quad", idle_kb_check),
        ("left_tap", compose_state(layers, True, False, False, False)),
        ("right_tap", compose_state(layers, False, True, False, False)),
        ("both_happy", compose_state(layers, True, True, True, False)),
        ("blink", compose_state(layers, False, False, False, True)),
        ("gaze_R", compose_state(layers, False, False, False, False, iris_dx=4.2, iris_dy=-1.5, use_3joint=True)),
    ]
    if "arm_left_reach" in layers:
        states.append(("reach_L", compose_state(layers, False, False, False, False, reach_left=True)))
    if "peek_hand_L" in layers and meta is not None:
        states.append(("squeezed_peek", render_squeezed_peek_preview(layers, meta)))
    states.extend([
        ("half_crop", render_camera_crop(idle_comp, cameras["half"])),
        ("micro_crop", render_camera_crop(idle_comp, cameras["micro"])),
    ])
    cw = 300
    sheet2 = Image.new("RGB", (len(states) * (cw + 12) + 12, cw * 2 + 72), (18, 22, 34))
    d2 = ImageDraw.Draw(sheet2)
    for idx, (label, comp) in enumerate(states):
        x = 12 + idx * (cw + 12)
        im_r = Image.fromarray(comp, mode="RGBA").resize((cw, cw), Image.Resampling.LANCZOS) if comp.shape[:2] != (cw, cw) else Image.fromarray(comp, mode="RGBA")
        dark_tile = Image.new("RGB", (cw, cw), (15, 23, 42))
        dark_tile.paste(im_r, (0, 0), im_r)
        light_tile = Image.new("RGB", (cw, cw), (248, 250, 252))
        light_tile.paste(im_r, (0, 0), im_r)
        sheet2.paste(dark_tile, (x, 28))
        sheet2.paste(light_tile, (x, 48 + cw))
        d2.text((x, 6), f"{label} (dark)", fill=(226, 232, 240))
        d2.text((x, 30 + cw), f"{label} (light)", fill=(226, 232, 240))
    sheet2.save(scratch / f"{prefix}_composite.png")
    print(f"Saved {prefix}_layers.png and {prefix}_composite.png in {scratch}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["chair", "chibi"], default="chibi")
    parser.add_argument("--skin", choices=["modest", "academy"], default="modest")
    parser.add_argument("--atlas-scale", type=float, default=None)
    parser.add_argument("--max-width", type=int, default=None)
    parser.add_argument("--webp-quality", type=int, default=90)
    parser.add_argument("--export-cubism", action="store_true")
    parser.add_argument("--build-props", action="store_true")
    parser.add_argument("--emit-legacy-sprite", action="store_true")
    parser.add_argument(
        "--qa-sheet",
        default=None,
    )
    parser.add_argument(
        "--scratch",
        default=str(DEFAULT_SOURCES_DIR),
    )
    args = parser.parse_args()
    scratch = Path(args.scratch)
    repo_root = Path(__file__).resolve().parent.parent
    media_dir = repo_root / "media"
    if args.build_props or not (media_dir / "prop-milk-tea.webp").exists():
        build_cel_props(media_dir)

    if args.mode == "chibi":
        atlas_scale = args.atlas_scale if args.atlas_scale is not None else 2.0
        max_w = args.max_width if args.max_width is not None else 2048
        layers, _, extra_pivots = extract_chibi_v5_layers(scratch, skin=args.skin)
        meta = build_chibi_manifest_meta(atlas_scale=atlas_scale, skin=args.skin, extra_pivots=extra_pivots, v5_artmesh=True)
        if args.skin == "academy":
            out_png = media_dir / "gemini-cat-atlas-academy.png"
            out_webp = media_dir / "gemini-cat-atlas-academy.webp"
            out_js = media_dir / "catRigManifestAcademy.js"
            manifest_var = "GeminiCatRigManifestAcademy"
            qa_prefix = "qa_chibi_v5_academy"
            write_sprite = False
        else:
            out_png = media_dir / "gemini-cat-atlas.png"
            out_webp = media_dir / "gemini-cat-atlas.webp"
            out_js = media_dir / "catRigManifest.js"
            manifest_var = "GeminiCatRigManifest"
            qa_prefix = "qa_chibi_v5"
            write_sprite = True
        v5_mode = True
        kb_quad = meta.get("geometry", {}).get("deskKbQuad")
    else:
        atlas_scale = args.atlas_scale if args.atlas_scale is not None else 1.0
        max_w = args.max_width if args.max_width is not None else 2048
        meta = build_chair_manifest_meta()
        layers, _ = extract_chair_layers(scratch)
        out_png = media_dir / "gemini-cat-atlas.png"
        out_webp = media_dir / "gemini-cat-atlas.webp"
        out_js = media_dir / "catRigManifest.js"
        manifest_var = "GeminiCatRigManifest"
        qa_prefix = "qa_chair"
        kb_quad = None
        write_sprite = True
        v5_mode = False

    pack_atlas(
        layers,
        out_png,
        out_js,
        meta,
        atlas_scale=atlas_scale,
        max_w=max_w,
        max_h=2048,
        out_atlas_webp=out_webp,
        webp_quality=args.webp_quality,
        manifest_var=manifest_var,
    )
    if args.export_cubism:
        cubism_dir = repo_root / "exports" / ("cubism-layers-academy" if args.skin == "academy" else "cubism-layers")
        export_cubism_layers(layers, meta, cubism_dir)
    if args.emit_legacy_sprite and write_sprite:
        build_fallback_spritesheet(layers, media_dir / "gemini-cat-sprite.png")
    if v5_mode and args.qa_sheet:
        render_qa_v5_sheet(layers, Path(args.qa_sheet))
    if args.qa_sheet:
        qa_dir = Path(args.qa_sheet).parent
        save_qa_visuals(layers, qa_dir, meta["cameras"], prefix=qa_prefix, kb_quad=kb_quad, meta=meta)


if __name__ == "__main__":
    main()
