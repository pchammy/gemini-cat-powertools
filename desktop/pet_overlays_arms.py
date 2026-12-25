"""Articulated hands, arms, key popups, sparkles, and squeezed peek extracted from pet_overlays.py."""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from PyQt6.QtCore import QPointF, QRectF, Qt
from PyQt6.QtGui import (
    QColor,
    QConicalGradient,
    QFont,
    QIcon,
    QImage,
    QLinearGradient,
    QPainter,
    QPainterPath,
    QPen,
    QPixmap,
    QPolygonF,
    QRadialGradient,
    QTransform,
)
from PyQt6.QtWidgets import (
    QCheckBox,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QMessageBox,
    QPushButton,
    QSpinBox,
    QVBoxLayout,
    QWidget,
)

from pet_core import (
    CENTER_HIGHLIGHT_CODES,
    DESK_KEY_BY_CODE,
    EXTENDED_KEYS,
    I18N_BUNDLE,
    KEY_ROWS,
    SHARED_RULES,
    compute_event_total_tokens,
    compute_mouse_arm_transform,
    format_combo_label,
    format_compact_tokens,
    format_duration_ms,
    format_usd,
    is_hybrid_v6_manifest,
    pick_cost_mood,
    resolve_language,
)

DEFAULT_DESK_KB_QUAD: tuple[tuple[float, float], ...] = (
    (292.0, 796.0),
    (732.0, 796.0),
    (758.0, 894.0),
    (266.0, 894.0),
)
_DESK_KEY_BY_LABEL: dict[str, dict[str, Any]] = {}
for _k in EXTENDED_KEYS:
    _DESK_KEY_BY_LABEL.setdefault(_k["label"], _k)

STAR_PALETTES = (
    (QColor(122, 222, 250), QColor(191, 181, 252), QColor(245, 173, 224), QColor(252, 232, 166)),
    (QColor(250, 166, 219), QColor(209, 173, 252), QColor(133, 217, 252), QColor(252, 219, 184)),
    (QColor(252, 232, 158), QColor(250, 181, 224), QColor(173, 186, 252), QColor(125, 224, 252)),
)

# Light-starry palette tokens shared across HUD & speech cards
LS_INK = QColor(15, 23, 42)
LS_TITLE = QColor(30, 41, 59)
LS_MUTED = QColor(51, 65, 85)
LS_INDIGO = QColor(79, 70, 229)
LS_PINK = QColor(219, 39, 119)
LS_GOLD_INK = QColor(180, 83, 9)
LS_LAVENDER_BORDER = QColor(255, 255, 255, 192)
LS_HAPPY_BORDER = QColor(255, 255, 255, 206)
LS_COZY_BORDER = QColor(255, 255, 255, 206)

_PLUGIN_ROOT = Path(__file__).resolve().parent.parent
_FINGER_MAX_LEN = (34.0, 40.0, 42.0, 40.0, 35.0)
_FINGER_BASE_R = (5.1, 4.5, 4.6, 4.3, 3.9)
_FINGER_TIP_R = (4.1, 3.7, 3.8, 3.5, 3.2)
_SKIN_INK = QColor("#6d4d6d")

from pet_overlays_stage import (_StageProj, _bilerp_quad, _catch_star_stage_pos, _draw_comfort_milk_tea, _draw_lace_cuff_collar, _draw_starry_card, _lerp_pt, _make_starry_gradient, _pt_tuple, _resolve_hand_style, draw_crystal_star)


def _fallback_arm_joints(proj: _StageProj, manifest: dict[str, Any], side: str) -> dict[str, Any]:
    raw_arms = manifest.get("armKinematics") or {}
    kin = raw_arms.get(side) or ({"shoulder": [412.0, 514.0], "elbow": [328.0, 646.0], "wrist": [356.0, 764.0]} if side == "L" else {"shoulder": [612.0, 514.0], "elbow": [696.0, 646.0], "wrist": [668.0, 764.0]})
    pose = proj.frame.get("left_arm_pose" if side == "L" else "right_arm_pose") or {}
    sh0 = (float(kin["shoulder"][0]), float(kin["shoulder"][1]))
    el0 = (float(kin["elbow"][0]), float(kin["elbow"][1]))
    wr0 = (float(kin["wrist"][0]), float(kin["wrist"][1]))
    sh_deg = float(pose.get("shoulder_deg", 0.0))
    el_deg = float(pose.get("elbow_deg", 0.0))
    wr_deg = float(pose.get("wrist_deg", 0.0))
    tap = float(pose.get("tap_depth", 0.0))

    def rot(pt: tuple[float, float], pv: tuple[float, float], deg: float) -> tuple[float, float]:
        rad = math.radians(deg)
        c, s = math.cos(rad), math.sin(rad)
        dx, dy = pt[0] - pv[0], pt[1] - pv[1]
        return (pv[0] + dx * c - dy * s, pv[1] + dx * s + dy * c)

    el1 = rot(el0, sh0, sh_deg)
    wr1 = rot(rot(wr0, sh0, sh_deg), el1, el_deg)
    wr_tap = (wr1[0], wr1[1] + tap * 2.5)
    reach_mix = max(0.0, min(1.0, float(proj.frame.get("reach_mix", 0.0))))
    reach_side = "R" if str(proj.frame.get("reach_side") or "left") == "right" else "L"
    idle_g = max(0.0, min(1.0, float(proj.frame.get("idle_gesture_l" if side == "L" else "idle_gesture_r", 0.0))))
    cute_fists_on = float(proj.frame.get("cute_fists_mix", 0.0)) > 0.005
    alpha = 0.0 if (idle_g > 0.005 or (reach_mix > 0.005 and reach_side == side) or cute_fists_on) else 1.0
    ang = math.atan2(wr_tap[1] - el1[1], wr_tap[0] - el1[0])
    return {"shoulder": sh0, "elbow": el1, "wrist": wr_tap, "forearm_angle": ang, "hand_angle": ang + math.radians(wr_deg), "alpha": alpha}


def _stroke_finger_capsules(
    painter: QPainter,
    fingers_px: list[dict[str, Any]],
    extra_pad_w: float,
    ink_color: QColor | None = None,
    fill_mode: bool = True,
    skin_stops: tuple[str, str, str] = ("#fff3ee", "#fde6dc", "#fad3c8"),
    blush_rgb: tuple[int, int, int] = (244, 143, 177),
) -> None:
    painter.setBrush(Qt.BrushStyle.NoBrush)
    for f in fingers_px:
        kx, ky, mx, my, tx, ty = f["kx"], f["ky"], f["mx"], f["my"], f["tx"], f["ty"]
        rb, rt = f["r_base"], f["r_tip"]
        blush = float(f.get("blush", 0.0))
        if ink_color is not None:
            painter.setPen(QPen(ink_color, max(0.4, rb * 2.0 + extra_pad_w), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
            painter.drawLine(QPointF(kx, ky), QPointF(mx, my))
            painter.setPen(QPen(ink_color, max(0.4, rt * 2.0 + extra_pad_w), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
            painter.drawLine(QPointF(mx, my), QPointF(tx, ty))
        else:
            grad = QLinearGradient(QPointF(kx, ky), QPointF(tx, ty))
            grad.setColorAt(0.0, QColor(skin_stops[0]))
            grad.setColorAt(0.56, QColor(skin_stops[1]))
            grad.setColorAt(1.0, QColor("#f8bcc0" if blush > 0.28 else skin_stops[2]))
            painter.setPen(QPen(grad, max(0.4, rb * 2.0), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
            painter.drawLine(QPointF(kx, ky), QPointF(mx, my))
            painter.setPen(QPen(grad, max(0.4, rt * 2.0), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
            painter.drawLine(QPointF(mx, my), QPointF(tx, ty))
            if fill_mode and blush > 0.05:
                painter.save()
                painter.setPen(Qt.PenStyle.NoPen)
                painter.setBrush(QColor(blush_rgb[0], blush_rgb[1], blush_rgb[2], round(46 * min(1.0, blush))))
                painter.drawEllipse(QPointF(tx, ty), rt * 0.86, rt * 0.86)
                painter.restore()
            if fill_mode and f.get("nail", True):
                dx2, dy2 = tx - mx, ty - my
                painter.save()
                painter.translate(mx + dx2 * 0.72, my + dy2 * 0.72)
                painter.rotate(math.degrees(math.atan2(dy2, dx2)))
                painter.setPen(Qt.PenStyle.NoPen)
                painter.setBrush(QColor(255, 255, 255, 208))
                painter.drawEllipse(QPointF(0.0, 0.0), rt * 0.42, rt * 0.28)
                painter.restore()


def _render_unified_hand(
    painter: QPainter,
    proj: _StageProj,
    palm_path: QPainterPath,
    palm_grad: QLinearGradient | QColor,
    fingers_raw: list[dict[str, Any]],
    *,
    blush_fn: Any = None,
) -> None:
    sc = proj.sc
    hs = _resolve_hand_style(proj.sim.manifest)
    fs = float(hs["finger_scale"])
    ink_col = QColor(hs["ink_color"])
    ink_w = max(0.50, min(1.65, 1.28 * sc))
    sep_w = max(0.34, min(0.82, 0.56 * sc))
    fingers_px = [
        {
            **f,
            "kx": proj.to_px_x(f["kx"]), "ky": proj.to_px_y(f["ky"]),
            "mx": proj.to_px_x(f["mx"]), "my": proj.to_px_y(f["my"]),
            "tx": proj.to_px_x(f["tx"]), "ty": proj.to_px_y(f["ty"]),
            "r_base": _FINGER_BASE_R[f.get("fi", 1)] * sc * fs * float(f.get("r_mul", 1.0)),
            "r_tip": _FINGER_TIP_R[f.get("fi", 1)] * sc * fs * float(f.get("r_mul", 1.0)),
        }
        for f in fingers_raw
    ]
    # Pass 1: Unified outer silhouette contour (prevents finger dark ink overlap)
    painter.save()
    painter.setBrush(ink_col)
    painter.setPen(QPen(ink_col, ink_w * 2.0, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    painter.drawPath(palm_path)
    _stroke_finger_capsules(painter, fingers_px, ink_w * 2.0, ink_color=ink_col, fill_mode=False)
    painter.restore()

    # Pass 2: Luminous porcelain-peach palm interior fill
    painter.save()
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(palm_grad)
    painter.drawPath(palm_path)
    if blush_fn is not None:
        blush_fn()
    painter.restore()

    # Pass 3: Delicate inner crease separator + bright porcelain-peach finger fills
    sep_col = QColor(ink_col.red(), ink_col.green(), ink_col.blue(), 108)
    for f in fingers_px:
        _stroke_finger_capsules(painter, [f], sep_w * 2.0, ink_color=sep_col, fill_mode=False)
        _stroke_finger_capsules(
            painter,
            [f],
            0.0,
            ink_color=None,
            fill_mode=True,
            skin_stops=hs["skin_stops"],
            blush_rgb=hs["blush_rgb"],
        )


def _paint_articulated_hand(
    painter: QPainter,
    proj: _StageProj,
    *,
    mode: str,
    side_sign: int,
    joint: dict[str, Any] | None = None,
    fingers: list[dict[str, Any]] | None = None,
    posture_mix: float = 0.0,
    kb_drop: float = 0.0,
    tap_pulse: float = 0.0,
    wrist_pt: tuple[float, float] | None = None,
    aim_ang: float = 0.0,
    grab_curl: float = 0.0,
    alpha: float = 1.0,
) -> None:
    if alpha <= 0.02:
        return
    sc = proj.sc
    is_v6 = is_hybrid_v6_manifest(proj.sim.manifest)
    hs = _resolve_hand_style(proj.sim.manifest)
    fs = float(hs["finger_scale"])
    stops = hs["skin_stops"]
    blush_rgb = hs["blush_rgb"]
    painter.save()
    painter.setOpacity(painter.opacity() * max(0.0, min(1.0, alpha)))

    if mode == "desk":
        if not joint or not fingers:
            painter.restore()
            return
        wr = joint["wrist"]
        ang = float(joint.get("forearm_angle", math.pi * 0.5))
        fx, fy = math.cos(ang), math.sin(ang)
        wx0, wy0 = float(wr[0]) - fx * 3.5, float(wr[1]) - fy * 3.5
        f_cx = sum(float(f["x"]) for f in fingers) / 5.0
        f_cy = sum(float(f["y"]) for f in fingers) / 5.0
        idle_px, idle_py = wx0 + fx * 15.0 * fs, wy0 + fy * 15.0 * fs
        desk_px = wx0 + (f_cx - wx0) * 0.56
        desk_py = max(wy0 + 10.0, min(f_cy - 10.0, wy0 + 16.0))
        palm_x = idle_px + (desk_px - idle_px) * posture_mix
        palm_y = idle_py + (desk_py - idle_py) * posture_mix
        tilt_rad = (ang - math.pi * 0.5) * (1.0 - posture_mix) + max(-0.20, min(0.20, (f_cx - wx0) * 0.008)) * posture_mix
        cr, sr = math.cos(tilt_rad), math.sin(tilt_rad)

        def rot_pt(lx: float, ly: float) -> tuple[float, float]:
            return (palm_x + lx * cr - ly * sr, palm_y + lx * sr + ly * cr)

        if posture_mix > 0.15:
            painter.save()
            painter.translate(proj.pt(palm_x, palm_y + 14.0 * fs + kb_drop))
            painter.rotate(math.degrees(tilt_rad))
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(79, 70, 229, round(20 * posture_mix)))
            painter.drawEllipse(QPointF(0.0, 0.0), 24.0 * sc * fs, 10.0 * sc * fs)
            painter.restore()

        wpx, wpy = -fy, fx
        if wpx * cr + wpy * sr < 0.0:
            wpx, wpy = -wpx, -wpy
        w_l = (wx0 - wpx * 16.0 * fs, wy0 - wpy * 16.0 * fs)
        w_r = (wx0 + wpx * 16.0 * fs, wy0 + wpy * 16.0 * fs)
        p_rl = rot_pt(-22.5 * fs, 2.0 * fs)
        p_rr = rot_pt(22.5 * fs, 2.0 * fs)
        p_bl = rot_pt(-20.0 * fs, 11.0 * fs)
        p_br = rot_pt(20.0 * fs, 11.0 * fs)
        p_mb = rot_pt(0.0, 14.0 * fs)

        p_path = QPainterPath(proj.pt(*w_l))
        p_path.quadTo(proj.pt(*p_rl), proj.pt(*p_bl))
        p_path.quadTo(proj.pt(*p_mb), proj.pt(*p_br))
        p_path.quadTo(proj.pt(*p_rr), proj.pt(*w_r))
        p_path.closeSubpath()

        p_grad = QLinearGradient(proj.pt(wx0, wy0), proj.pt(*p_mb))
        p_grad.setColorAt(0.0, QColor(stops[0]))
        p_grad.setColorAt(0.58, QColor(stops[1]))
        p_grad.setColorAt(1.0, QColor(stops[2]))

        def blush_desk() -> None:
            painter.save()
            painter.translate(proj.pt(palm_x, palm_y + 6.0 * fs))
            painter.rotate(math.degrees(tilt_rad))
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(blush_rgb[0], blush_rgb[1], blush_rgb[2], 36))
            painter.drawEllipse(QPointF(0.0, 0.0), 11.0 * sc * fs, 5.0 * sc * fs)
            painter.restore()

        k_layout = (
            (side_sign * -18.5 * fs, 2.0 * fs),
            (side_sign * -11.5 * fs, 7.2 * fs),
            (side_sign * -3.2 * fs, 8.8 * fs),
            (side_sign * 5.2 * fs, 8.0 * fs),
            (side_sign * 13.5 * fs, 5.4 * fs),
        )
        rest_off = (
            (side_sign * -5.5 * fs, 13.5 * fs),
            (side_sign * -1.8 * fs, 19.0 * fs),
            (side_sign * 0.8 * fs, 20.5 * fs),
            (side_sign * 2.8 * fs, 19.0 * fs),
            (side_sign * 4.5 * fs, 15.5 * fs),
        )
        fingers_raw: list[dict[str, Any]] = []
        for fi in range(5):
            f = fingers[fi]
            press = float(f.get("press", 0.0))
            lift = float(f.get("lift", 0.0))
            kx, ky = rot_pt(*k_layout[fi])
            rx, ry = rot_pt(k_layout[fi][0] + rest_off[fi][0], k_layout[fi][1] + rest_off[fi][1])
            hover_lift = (1.0 - press) * 7.5 + lift * 3.0
            dx, dy = float(f["x"]), float(f["y"]) + kb_drop - hover_lift
            tx = rx + (dx - rx) * posture_mix
            ty = ry + (dy - ry) * posture_mix
            vdx, vdy = tx - kx, ty - ky
            v_len = math.hypot(vdx, vdy) or 1.0
            max_l = _FINGER_MAX_LEN[fi] * fs
            if v_len > max_l:
                tx = kx + (vdx / v_len) * max_l
                ty = ky + (vdy / v_len) * max_l
            arch_up = (1.0 - 0.58 * press) * (4.0 if fi == 0 else 6.8) * fs
            mx, my = kx + (tx - kx) * 0.52, ky + (ty - ky) * 0.52 - arch_up
            fingers_raw.append({"fi": fi, "press": press, "kx": kx, "ky": ky, "mx": mx, "my": my, "tx": tx, "ty": ty, "blush": max(press, tap_pulse * 0.45)})

            if posture_mix > 0.12:
                surf_y = float(f["y"]) + kb_drop
                sh_a = round((0.08 + press * 0.22) * posture_mix * 255)
                painter.setPen(Qt.PenStyle.NoPen)
                painter.setBrush(QColor(49, 46, 129, sh_a))
                painter.drawEllipse(proj.pt(tx, surf_y + 1.5), (7.8 + (5.4 - 7.8) * press) * sc, (3.4 + (2.4 - 3.4) * press) * sc)
                if press > 0.45:
                    col = QColor(56, 189, 248, round(press * 184)) if side_sign < 0 else QColor(244, 114, 182, round(press * 184))
                    painter.setBrush(Qt.BrushStyle.NoBrush)
                    painter.setPen(QPen(col, max(0.8, 1.2 * sc)))
                    painter.drawEllipse(proj.pt(tx, surf_y), 7.5 * sc, 3.6 * sc)

        fingers_raw.sort(key=lambda item: (item["press"], -item["fi"]))
        _render_unified_hand(painter, proj, p_path, p_grad, fingers_raw, blush_fn=blush_desk)
        if is_v6:
            _draw_lace_cuff_collar(painter, proj, wx0, wy0, fx, fy, hs, half_span=15.0)
    elif mode == "grasp" and wrist_pt is not None:
        wx, wy = wrist_pt
        ux, uy = math.cos(aim_ang), math.sin(aim_ang)
        nx, ny = -uy * side_sign, ux * side_sign
        palm_len = (19.0 + (15.0 - 19.0) * grab_curl) * fs
        px0, py0 = wx + ux * palm_len, wy + uy * palm_len

        p_path = QPainterPath()
        p_path.addEllipse(QPointF(0.0, 0.0), 19.0 * sc * fs, 17.0 * sc * fs)
        xf = QTransform()
        xf.translate(proj.to_px_x(px0), proj.to_px_y(py0))
        xf.rotate(math.degrees(aim_ang))
        p_path = xf.map(p_path)

        p_grad = QLinearGradient(proj.pt(wx, wy), proj.pt(px0, py0))
        p_grad.setColorAt(0.0, QColor(stops[0]))
        p_grad.setColorAt(0.65, QColor(stops[1]))
        p_grad.setColorAt(1.0, QColor(stops[2]))

        def blush_grasp() -> None:
            painter.save()
            painter.translate(proj.pt(px0, py0))
            painter.rotate(math.degrees(aim_ang))
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(blush_rgb[0], blush_rgb[1], blush_rgb[2], 62))
            painter.drawEllipse(QPointF(3.5 * sc * fs, 0.0), 10.5 * sc * fs, 8.8 * sc * fs)
            painter.restore()

        splay_specs = ((2.0, -15.5, -0.92, -1.18, 38.0, 0.76), (15.0, -9.8, -0.26, -0.46, 50.0, 0.96), (17.0, -1.8, 0.02, -0.02, 54.0, 1.00), (15.0, 6.8, 0.28, 0.44, 49.0, 0.94), (10.0, 14.0, 0.56, 0.86, 40.0, 0.86))
        fingers_raw = []
        for fi in range(4, -1, -1):
            k_u, k_n, base_a, splay_a, reach, curl_in = splay_specs[fi]
            kx, ky = px0 + ux * (k_u * fs) + nx * (k_n * fs), py0 + uy * (k_u * fs) + ny * (k_n * fs)
            f_ang = aim_ang + (splay_a + (base_a * 0.45 - splay_a) * grab_curl) * side_sign
            out_len = (reach + (reach * 0.54 - reach) * grab_curl) * fs
            mx, my = kx + math.cos(f_ang) * out_len * 0.62, ky + math.sin(f_ang) * out_len * 0.62
            hook_sign = -side_sign if fi == 0 else side_sign
            hook_ang = f_ang + (-0.18 + grab_curl * curl_in * 1.15) * hook_sign
            seg2_len = reach * fs * (0.46 + (0.36 - 0.46) * grab_curl)
            fingers_raw.append({"fi": fi, "kx": kx, "ky": ky, "mx": mx, "my": my, "tx": mx + math.cos(hook_ang) * seg2_len, "ty": my + math.sin(hook_ang) * seg2_len, "r_mul": 1.08, "blush": 0.68})
        _render_unified_hand(painter, proj, p_path, p_grad, fingers_raw, blush_fn=blush_grasp)
        if is_v6:
            _draw_lace_cuff_collar(painter, proj, wx, wy, ux, uy, hs, half_span=14.0)
    elif mode in ("chin_cup", "paw_curl", "palm_warm", "desk_fold", "point_up", "fist") and wrist_pt is not None:
        wx, wy = wrist_pt
        ux, uy = math.cos(aim_ang), math.sin(aim_ang)
        nx, ny = -uy * side_sign, ux * side_sign
        palm_dist = (14.0 if mode == "desk_fold" else (13.0 if mode == "fist" else 16.0)) * fs
        px0, py0 = wx + ux * palm_dist, wy + uy * palm_dist
        palm_rx = (15.5 if mode == "fist" else (17.5 if mode == "paw_curl" else (16.5 if mode == "palm_warm" else 18.0))) * fs
        palm_ry = (14.5 if mode == "fist" else (16.0 if mode == "paw_curl" else (14.5 if mode == "desk_fold" else 15.5))) * fs

        p_path = QPainterPath()
        p_path.addEllipse(QPointF(0.0, 0.0), palm_rx * sc, palm_ry * sc)
        xf = QTransform()
        xf.translate(proj.to_px_x(px0), proj.to_px_y(py0))
        xf.rotate(math.degrees(aim_ang))
        p_path = xf.map(p_path)

        p_grad = QLinearGradient(proj.pt(wx, wy), proj.pt(px0, py0))
        p_grad.setColorAt(0.0, QColor(stops[0]))
        p_grad.setColorAt(0.60, QColor(stops[1]))
        p_grad.setColorAt(1.0, QColor(stops[2]))

        def blush_expr() -> None:
            painter.save()
            painter.translate(proj.pt(px0, py0))
            painter.rotate(math.degrees(aim_ang))
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(blush_rgb[0], blush_rgb[1], blush_rgb[2], 88 if mode in ("paw_curl", "fist") else 52))
            painter.drawEllipse(QPointF(2.0 * sc * fs, 0.0), 9.5 * sc * fs, 7.2 * sc * fs)
            painter.restore()

        fingers_raw = []
        if mode == "fist":
            specs = ((1, 10.0, -7.2, 0.95, 1.25, 10.5, 8.5), (2, 11.0, -1.8, 1.05, 1.28, 11.2, 9.0), (3, 10.0, 3.8, 1.05, 1.25, 10.5, 8.5), (4, 8.0, 8.8, 0.95, 1.20, 9.0, 7.5), (0, 3.5, -10.5, 0.55, 0.95, 11.5, 8.5))
            for fi, ku, kn, a1, ca, l1, l2 in specs:
                kx, ky = px0 + ux * (ku * fs) + nx * (kn * fs), py0 + uy * (ku * fs) + ny * (kn * fs)
                b1 = aim_ang + a1 * side_sign
                mx, my = kx + math.cos(b1) * (l1 * fs), ky + math.sin(b1) * (l1 * fs)
                b2 = b1 + ca * side_sign
                fingers_raw.append({"fi": fi, "kx": kx, "ky": ky, "mx": mx, "my": my, "tx": mx + math.cos(b2) * (l2 * fs), "ty": my + math.sin(b2) * (l2 * fs), "r_mul": 1.10, "blush": 0.65, "nail": False})
        elif mode == "chin_cup":
            specs = ((0, 1.5, -13.5, -0.55, -0.35, 19.0, 13.0), (1, 11.5, -8.5, -0.38, -0.62, 18.0, 13.0), (2, 13.5, -1.8, -0.32, -0.58, 19.0, 14.0), (3, 12.0, 5.0, -0.22, -0.52, 18.0, 13.0), (4, 8.5, 11.2, -0.10, -0.46, 15.0, 11.0))
            for fi, ku, kn, a1, a2, l1, l2 in specs:
                kx, ky = px0 + ux * (ku * fs) + nx * (kn * fs), py0 + uy * (ku * fs) + ny * (kn * fs)
                b1 = aim_ang + a1 * side_sign
                mx, my = kx + math.cos(b1) * (l1 * fs), ky + math.sin(b1) * (l1 * fs)
                b2 = b1 + a2 * side_sign
                fingers_raw.append({"fi": fi, "kx": kx, "ky": ky, "mx": mx, "my": my, "tx": mx + math.cos(b2) * (l2 * fs), "ty": my + math.sin(b2) * (l2 * fs), "r_mul": 1.06, "blush": 0.55})
        elif mode == "paw_curl":
            specs = ((0, 3.0, -12.0, -0.82, 0.52, 14.0, 10.0), (1, 11.0, -7.5, -0.28, 1.15, 13.0, 10.0), (2, 12.5, -1.5, -0.05, 1.18, 14.0, 11.0), (3, 11.5, 5.0, 0.16, 1.15, 13.0, 10.0), (4, 8.5, 10.8, 0.38, 1.10, 11.0, 9.0))
            for fi, ku, kn, a1, ca, l1, l2 in specs:
                kx, ky = px0 + ux * (ku * fs) + nx * (kn * fs), py0 + uy * (ku * fs) + ny * (kn * fs)
                b1 = aim_ang + a1 * side_sign
                mx, my = kx + math.cos(b1) * (l1 * fs), ky + math.sin(b1) * (l1 * fs)
                b2 = b1 + ca * (-side_sign if fi == 0 else side_sign)
                fingers_raw.append({"fi": fi, "kx": kx, "ky": ky, "mx": mx, "my": my, "tx": mx + math.cos(b2) * (l2 * fs), "ty": my + math.sin(b2) * (l2 * fs), "r_mul": 1.12, "blush": 0.72, "nail": False})
        elif mode == "palm_warm":
            specs = ((0, 3.0, -12.5, -0.52, 0.20, 17.0, 13.0), (1, 12.0, -7.5, -0.18, 0.28, 22.0, 16.0), (2, 13.5, -1.5, -0.04, 0.28, 24.0, 17.0), (3, 12.0, 5.0, 0.12, 0.28, 22.0, 16.0), (4, 9.0, 11.0, 0.28, 0.25, 18.0, 13.0))
            for fi, ku, kn, a1, c2, l1, l2 in specs:
                kx, ky = px0 + ux * (ku * fs) + nx * (kn * fs), py0 + uy * (ku * fs) + ny * (kn * fs)
                b1 = aim_ang + a1 * side_sign
                mx, my = kx + math.cos(b1) * (l1 * fs), ky + math.sin(b1) * (l1 * fs)
                b2 = b1 - c2 * side_sign
                fingers_raw.append({"fi": fi, "kx": kx, "ky": ky, "mx": mx, "my": my, "tx": mx + math.cos(b2) * (l2 * fs), "ty": my + math.sin(b2) * (l2 * fs), "r_mul": 1.05, "blush": 0.80})
        elif mode == "desk_fold":
            specs = ((0, 4.0, 11.5, 0.45, -0.15, 16.0, 12.0), (1, 12.0, -7.5, -0.12, 0.08, 21.0, 15.0), (2, 13.5, -2.0, 0.0, 0.08, 23.0, 16.0), (3, 12.5, 3.8, 0.10, 0.08, 21.0, 15.0), (4, 10.0, 9.2, 0.22, 0.08, 17.0, 12.0))
            for fi, ku, kn, a1, a2, l1, l2 in specs:
                kx, ky = px0 + ux * (ku * fs) + nx * (kn * fs), py0 + uy * (ku * fs) + ny * (kn * fs)
                b1 = aim_ang + a1 * side_sign
                mx, my = kx + math.cos(b1) * (l1 * fs), ky + math.sin(b1) * (l1 * fs)
                b2 = b1 + a2 * side_sign
                fingers_raw.append({"fi": fi, "kx": kx, "ky": ky, "mx": mx, "my": my, "tx": mx + math.cos(b2) * (l2 * fs), "ty": my + math.sin(b2) * (l2 * fs), "r_mul": 1.0, "blush": 0.25})
        elif mode == "point_up":
            specs = ((0, 3.0, -11.5, -0.58, 0.48, 14.0, 10.0), (2, 10.0, 0.5, 0.22, 1.15, 12.0, 9.0), (3, 9.0, 6.2, 0.34, 1.15, 11.0, 8.0), (4, 7.0, 11.5, 0.45, 1.10, 9.0, 7.0), (1, 13.0, -7.0, -0.04, 0.04, 24.0, 18.0))
            for fi, ku, kn, a1, c2, l1, l2 in specs:
                kx, ky = px0 + ux * (ku * fs) + nx * (kn * fs), py0 + uy * (ku * fs) + ny * (kn * fs)
                b1 = aim_ang + a1 * side_sign
                mx, my = kx + math.cos(b1) * (l1 * fs), ky + math.sin(b1) * (l1 * fs)
                b2 = b1 + (a1 * 0.1 if fi == 1 else c2 * (-side_sign if fi == 0 else side_sign))
                fingers_raw.append({"fi": fi, "kx": kx, "ky": ky, "mx": mx, "my": my, "tx": mx + math.cos(b2) * (l2 * fs), "ty": my + math.sin(b2) * (l2 * fs), "r_mul": 1.06 if fi == 1 else 1.0, "blush": 0.65 if fi == 1 else 0.35})
        _render_unified_hand(painter, proj, p_path, p_grad, fingers_raw, blush_fn=blush_expr)
        if is_v6:
            _draw_lace_cuff_collar(painter, proj, wx, wy, ux, uy, hs, half_span=13.5)
    painter.restore()


def _paint_cel_anime_arm(
    painter: QPainter,
    proj: _StageProj,
    skin: str,
    sh: tuple[float, float],
    el: tuple[float, float],
    wr: tuple[float, float],
    alpha: float = 1.0,
) -> None:
    if alpha <= 0.02 or is_hybrid_v6_manifest(proj.sim.manifest):
        return
    sc = proj.sc
    ink_w = max(1.1, 1.9 * sc)
    ink_col = QColor("#352754")
    is_aca = skin == "starry-academy"
    painter.save()
    painter.setOpacity(painter.opacity() * max(0.0, min(1.0, alpha)))

    up_start = (sh[0] + (el[0] - sh[0]) * 0.14, sh[1] + (el[1] - sh[1]) * 0.14)
    up_a, up_b = ("#eef2ff", "#dce3ff") if is_aca else ("#1e2246", "#31376e")
    _paint_sleeve_segment(painter, proj.to_px_x(up_start[0]), proj.to_px_y(up_start[1]), proj.to_px_x(el[0]), proj.to_px_y(el[1]), 10.5 * sc, 18.5 * sc, up_a, up_b, ink_col, ink_w)

    fdx, fdy = wr[0] - el[0], wr[1] - el[1]
    f_len = max(1.0, math.hypot(fdx, fdy))
    cuff_st = (el[0] + fdx * 0.62, el[1] + fdy * 0.62)
    fa_a, fa_b = ("#ffffff", "#e2e8ff") if is_aca else ("#31376e", "#242956")
    _paint_sleeve_segment(painter, proj.to_px_x(el[0]), proj.to_px_y(el[1]), proj.to_px_x(cuff_st[0]), proj.to_px_y(cuff_st[1]), 18.5 * sc, 22.0 * sc, fa_a, fa_b, ink_col, ink_w)

    cux, cuy = fdx / f_len, fdy / f_len
    cnx, cny = -cuy, cux
    painter.setBrush(QColor("#ffffff"))
    painter.setPen(QPen(QColor("#56416c"), max(0.75, 1.15 * sc)))
    for li in range(-2, 3):
        painter.drawEllipse(proj.pt(wr[0] + cnx * li * 7.8 + cux * 2.5, wr[1] + cny * li * 7.8 + cuy * 2.5), 4.6 * sc, 4.6 * sc)

    _paint_sleeve_segment(painter, proj.to_px_x(cuff_st[0]), proj.to_px_y(cuff_st[1]), proj.to_px_x(wr[0]), proj.to_px_y(wr[1]), 22.2 * sc, 25.0 * sc, "#232952", "#1e2246", ink_col, ink_w)
    for frac in (0.24, 0.45):
        bx = cuff_st[0] + (wr[0] - cuff_st[0]) * frac
        by = cuff_st[1] + (wr[1] - cuff_st[1]) * frac
        painter.setPen(QPen(QColor("#fbbf24"), max(1.1, 2.3 * sc)))
        painter.drawLine(proj.pt(bx - cnx * 20.0, by - cny * 20.0), proj.pt(bx + cnx * 20.0, by + cny * 20.0))
    aim_ang = math.atan2(cuy, cux)
    draw_crystal_star(painter, proj.to_px_x(cuff_st[0] + fdx * 0.70), proj.to_px_y(cuff_st[1] + fdy * 0.70), 5.8 * sc, aim_ang, 2, 0.92)
    painter.restore()


def _paint_idle_gesture_arms(
    painter: QPainter, proj: _StageProj, manifest: dict[str, Any], arm_joints: dict[str, Any], compact_perch: bool
) -> None:
    ia = str(proj.frame.get("idle_action") or "none")
    gl = max(0.0, min(1.0, float(proj.frame.get("idle_gesture_l", 0.0))))
    gr = max(0.0, min(1.0, float(proj.frame.get("idle_gesture_r", 0.0))))
    if ia == "none" or (gl <= 0.005 and gr <= 0.005):
        return
    t = float(proj.frame["t"])
    p = max(0.0, min(1.0, float(proj.frame.get("idle_action_progress", 0.45))))
    if is_hybrid_v6_manifest(manifest):
        ease_l = gl * gl * (3.0 - 2.0 * gl)
        ease_r = gr * gr * (3.0 - 2.0 * gr)
        nx, ny = proj.neck_anchor
        jl = arm_joints.get("L") or {}
        jr = arm_joints.get("R") or {}
        kin_map = manifest.get("armKinematics") or {}
        def_l = (kin_map.get("L") or {}).get("wrist") or (356.0, 718.0)
        def_r = (kin_map.get("R") or {}).get("wrist") or (644.0, 718.0)
        wr_l = tuple(float(v) for v in (jl.get("wrist") or def_l))
        wr_r = tuple(float(v) for v in (jr.get("wrist") or def_r))
        hs = _resolve_hand_style(manifest)
        stops = hs["skin_stops"]

        if ia == "chin_rest" and gr > 0.005:
            draw_crystal_star(
                painter,
                proj.to_px_x(nx + 100.0 + math.sin(t * 2.8) * 6.0),
                proj.to_px_y(ny - 80.0 + math.cos(t * 2.2) * 5.0),
                9.5 * proj.sc * (0.7 + 0.3 * ease_r),
                t * 2.1,
                2,
                0.92 * ease_r,
            )
        elif ia == "sip_milk_tea" and gr > 0.005 and not compact_perch:
            bob_y = math.sin(t * 3.8) * 4.5
            cup_x = wr_r[0] - 26.0
            cup_y = wr_r[1] - 20.0 + bob_y * 0.25
            if ease_r > 0.20:
                cup_a = min(1.0, (ease_r - 0.20) / 0.45)
                painter.save()
                painter.setOpacity(painter.opacity() * cup_a)
                _draw_comfort_milk_tea(
                    painter,
                    proj,
                    t,
                    0.0,
                    held_pose=True,
                    cx_override=cup_x,
                    cy_override=cup_y,
                    tilt_deg_override=-13.8,
                    straw_tip_dx=-9.0,
                    straw_tip_dy=-64.0,
                )
                painter.restore()
        elif ia == "warm_paws":
            m = max(ease_l, ease_r)
            if m > 0.005:
                painter.save()
                for bi in range(3):
                    bp = (t * 0.85 + bi * 0.33 + 0.12) % 1.0
                    ba = round(math.sin(bp * math.pi) * 218 * m)
                    painter.setBrush(QColor(255, 240, 248, ba))
                    painter.setPen(QPen(QColor(167, 139, 250, round(ba * 0.92)), max(1.0, 1.35 * proj.sc)))
                    painter.drawEllipse(
                        proj.pt(nx + math.sin(t * 3.0 + bi * 2.1) * 11.0, ny - 6.0 - bp * 44.0),
                        (10.0 + bp * 6.0) * proj.sc,
                        (6.5 + bp * 4.2) * proj.sc,
                    )
                painter.restore()
        elif ia == "peek_master" and gr > 0.005:
            hx = proj.to_px_x(proj.sim.anchor_head[0] + 108.0)
            hy = proj.to_px_y(proj.sim.anchor_head[1] - 12.0 - math.sin(p * math.pi) * 14.0)
            painter.save()
            painter.setFont(QFont("Microsoft YaHei UI", max(9, round(18.0 * proj.sc)), QFont.Weight.Bold))
            painter.setPen(QColor(244, 114, 182, round(242 * ease_r)))
            painter.drawText(QRectF(hx - 14.0 * proj.sc, hy - 14.0 * proj.sc, 28.0 * proj.sc, 28.0 * proj.sc), Qt.AlignmentFlag.AlignCenter, "♡")
            painter.restore()
        elif ia == "count_stars" and gr > 0.005:
            for bx, by, th, pal in ((nx + 134.0, ny - 214.0, 0.10, 0), (nx + 192.0, ny - 250.0, 0.35, 1), (nx + 246.0, ny - 222.0, 0.58, 2)):
                if p >= th:
                    pop = max(0.0, min(1.0, (p - th) / 0.16)) * ease_r
                    draw_crystal_star(
                        painter,
                        proj.to_px_x(bx),
                        proj.to_px_y(by + math.sin(t * 2.5 + pal) * 4.0),
                        19.5 * proj.sc * pop,
                        t * 1.4 + pal,
                        pal,
                        0.98 * pop,
                    )
        return
    skin = str(proj.frame.get("skin") or manifest.get("skin") or "starry-modest")
    is_aca = skin == "starry-academy"
    jl = arm_joints.get("L") or {}
    jr = arm_joints.get("R") or {}
    bsh_l = tuple(jl.get("shoulder") or ([412.0, 514.0] if is_aca else [398.0, 530.0]))
    bsh_r = tuple(jr.get("shoulder") or ([612.0, 514.0] if is_aca else [626.0, 530.0]))
    bel_l = tuple(jl.get("elbow") or (328.0, 646.0))
    bel_r = tuple(jr.get("elbow") or (696.0, 646.0))
    bwr_l = tuple(jl.get("wrist") or (356.0, 764.0))
    bwr_r = tuple(jr.get("wrist") or (668.0, 764.0))
    sh_l = (bsh_l[0] - 4.0, bsh_l[1] + 6.0)
    sh_r = (bsh_r[0] + 4.0, bsh_r[1] + 6.0)
    ease_l = gl * gl * (3.0 - 2.0 * gl)
    ease_r = gr * gr * (3.0 - 2.0 * gr)

    if ia == "chin_rest" and gr > 0.005:
        el = _lerp_pt(bel_r, (658.0, 762.0), ease_r)
        wr = _lerp_pt(bwr_r, (568.0, 434.0), ease_r)
        _paint_cel_anime_arm(painter, proj, skin, sh_r, el, wr, 1.0)
        _paint_articulated_hand(painter, proj, mode="chin_cup", side_sign=-1, wrist_pt=wr, aim_ang=math.atan2(396.0 - wr[1], 544.0 - wr[0]), alpha=1.0)
        draw_crystal_star(painter, proj.to_px_x(612.0 + math.sin(t * 2.8) * 6.0), proj.to_px_y(328.0 + math.cos(t * 2.2) * 5.0), 9.5 * proj.sc * (0.7 + 0.3 * ease_r), t * 2.1, 2, 0.92 * ease_r)
    elif ia == "sip_milk_tea" and gr > 0.005 and not compact_perch:
        bob_y = math.sin(t * 3.8) * 4.5
        el = _lerp_pt(bel_r, (684.0, 650.0), ease_r)
        wr = _lerp_pt(bwr_r, (576.0, 494.0 + bob_y), ease_r)
        cup_x, cup_y = 542.0, 462.0 + bob_y
        _paint_cel_anime_arm(painter, proj, skin, sh_r, el, wr, 1.0)
        if ease_r <= 0.35:
            _paint_articulated_hand(painter, proj, mode="grasp", side_sign=-1, wrist_pt=wr, aim_ang=math.atan2(cup_y - wr[1], cup_x - wr[0]), grab_curl=0.55, alpha=1.0)
        else:
            cup_a = min(1.0, (ease_r - 0.35) / 0.45)
            p_back = QPainterPath()
            p_back.addEllipse(QPointF(0.0, 0.0), 14.0 * proj.sc, 15.0 * proj.sc)
            xf = QTransform()
            xf.translate(proj.to_px_x(cup_x + 12.0), proj.to_px_y(cup_y + 4.0))
            xf.rotate(-13.8)
            p_back = xf.map(p_back)
            gb = QLinearGradient(proj.pt(*wr), proj.pt(cup_x, cup_y))
            gb.setColorAt(0.0, QColor("#fff4ee"))
            gb.setColorAt(1.0, QColor("#fad3c8"))
            _render_unified_hand(painter, proj, p_back, gb, [{"fi": 0, "kx": cup_x + 4.0, "ky": cup_y - 8.0, "mx": cup_x - 6.0, "my": cup_y - 12.0, "tx": cup_x - 13.0, "ty": cup_y - 9.0, "blush": 0.45}])
            painter.save()
            painter.setOpacity(painter.opacity() * cup_a)
            _draw_comfort_milk_tea(painter, proj, t, 0.0, held_pose=True, cx_override=cup_x, cy_override=cup_y, tilt_deg_override=-13.8, straw_tip_dx=-9.0, straw_tip_dy=-64.0)
            painter.restore()
            p_dot = QPainterPath()
            p_dot.addEllipse(proj.pt(cup_x + 17.0, cup_y + 4.0), 4.0 * proj.sc, 4.0 * proj.sc)
            front_f = [
                {"fi": 1, "kx": cup_x + 18.0, "ky": cup_y - 6.0, "mx": cup_x + 5.0, "my": cup_y - 5.0, "tx": cup_x - 7.0, "ty": cup_y - 3.0, "blush": 0.6},
                {"fi": 2, "kx": cup_x + 18.0, "ky": cup_y + 1.0, "mx": cup_x + 4.0, "my": cup_y + 2.0, "tx": cup_x - 8.0, "ty": cup_y + 4.0, "blush": 0.6},
                {"fi": 3, "kx": cup_x + 17.0, "ky": cup_y + 8.0, "mx": cup_x + 4.0, "my": cup_y + 9.0, "tx": cup_x - 7.0, "ty": cup_y + 10.0, "blush": 0.6},
                {"fi": 4, "kx": cup_x + 15.0, "ky": cup_y + 14.0, "mx": cup_x + 4.0, "my": cup_y + 15.0, "tx": cup_x - 5.0, "ty": cup_y + 15.0, "blush": 0.6},
            ]
            _render_unified_hand(painter, proj, p_dot, QColor("#fde6dc"), front_f)
    elif ia == "stretch_yawn":
        m = max(ease_l, ease_r)
        if m > 0.005:
            lift_x = math.sin(t * 2.5) * 4.0
            el_l = _lerp_pt(bel_l, (292.0 - lift_x, 378.0), m)
            wr_l = _lerp_pt(bwr_l, (238.0 - lift_x, 218.0), m)
            el_r = _lerp_pt(bel_r, (732.0 + lift_x, 378.0), m)
            wr_r = _lerp_pt(bwr_r, (786.0 + lift_x, 218.0), m)
            curl = 0.24 + 0.16 * (0.5 + 0.5 * math.sin(t * 3.5))
            _paint_cel_anime_arm(painter, proj, skin, sh_l, el_l, wr_l, 1.0)
            _paint_articulated_hand(painter, proj, mode="grasp", side_sign=-1, wrist_pt=wr_l, aim_ang=-2.08, grab_curl=curl, alpha=1.0)
            _paint_cel_anime_arm(painter, proj, skin, sh_r, el_r, wr_r, 1.0)
            _paint_articulated_hand(painter, proj, mode="grasp", side_sign=1, wrist_pt=wr_r, aim_ang=-1.06, grab_curl=curl, alpha=1.0)
    elif ia == "groom_paw" and gr > 0.005:
        rub_y, rub_x = math.sin(t * 7.8) * 9.0, math.cos(t * 7.8) * 5.0
        el = _lerp_pt(bel_r, (674.0, 628.0), ease_r)
        wr = _lerp_pt(bwr_r, (566.0 + rub_x, 444.0 + rub_y), ease_r)
        _paint_cel_anime_arm(painter, proj, skin, sh_r, el, wr, 1.0)
        _paint_articulated_hand(painter, proj, mode="paw_curl", side_sign=-1, wrist_pt=wr, aim_ang=math.atan2(395.0 - wr[1], 534.0 - wr[0]), alpha=1.0)
    elif ia == "warm_paws":
        m = max(ease_l, ease_r)
        if m > 0.005:
            wig = math.sin(t * 5.6) * 4.0
            el_l = _lerp_pt(bel_l, (368.0, 668.0), m)
            wr_l = _lerp_pt(bwr_l, (476.0, 444.0 + wig), m)
            el_r = _lerp_pt(bel_r, (656.0, 668.0), m)
            wr_r = _lerp_pt(bwr_r, (548.0, 444.0 - wig), m)
            _paint_cel_anime_arm(painter, proj, skin, sh_l, el_l, wr_l, 1.0)
            _paint_cel_anime_arm(painter, proj, skin, sh_r, el_r, wr_r, 1.0)
            _paint_articulated_hand(painter, proj, mode="palm_warm", side_sign=1, wrist_pt=wr_l, aim_ang=math.atan2(392.0 - wr_l[1], 494.0 - wr_l[0]), alpha=1.0)
            _paint_articulated_hand(painter, proj, mode="palm_warm", side_sign=-1, wrist_pt=wr_r, aim_ang=math.atan2(392.0 - wr_r[1], 530.0 - wr_r[0]), alpha=1.0)
            painter.save()
            for bi in range(3):
                bp = (t * 0.85 + bi * 0.33 + 0.12) % 1.0
                ba = round(math.sin(bp * math.pi) * 218 * m)
                painter.setBrush(QColor(255, 240, 248, ba))
                painter.setPen(QPen(QColor(167, 139, 250, round(ba * 0.92)), max(1.0, 1.35 * proj.sc)))
                painter.drawEllipse(proj.pt(512.0 + math.sin(t * 3.0 + bi * 2.1) * 11.0, 402.0 - bp * 44.0), (10.0 + bp * 6.0) * proj.sc, (6.5 + bp * 4.2) * proj.sc)
            painter.restore()
    elif ia == "desk_doze" and not compact_perch:
        m = max(ease_l, ease_r)
        if m > 0.005:
            el_l = _lerp_pt(bel_l, (306.0, 718.0), m)
            wr_l = _lerp_pt(bwr_l, (438.0, 742.0), m)
            el_r = _lerp_pt(bel_r, (718.0, 718.0), m)
            wr_r = _lerp_pt(bwr_r, (586.0, 742.0), m)
            _paint_cel_anime_arm(painter, proj, skin, sh_l, el_l, wr_l, 1.0)
            _paint_cel_anime_arm(painter, proj, skin, sh_r, el_r, wr_r, 1.0)
            _paint_articulated_hand(painter, proj, mode="desk_fold", side_sign=1, wrist_pt=wr_l, aim_ang=0.14, alpha=1.0)
            _paint_articulated_hand(painter, proj, mode="desk_fold", side_sign=-1, wrist_pt=wr_r, aim_ang=math.pi - 0.14, alpha=1.0)
    elif ia == "play_tail" and gr > 0.005:
        sw, sw_y = math.sin(t * 6.8) * 18.0, math.cos(t * 6.8) * 12.0
        el = _lerp_pt(bel_r, (704.0, 658.0), ease_r)
        wr = _lerp_pt(bwr_r, (776.0 + sw, 608.0 + sw_y), ease_r)
        curl = 0.42 + 0.42 * (0.5 + 0.5 * math.sin(t * 8.0))
        _paint_cel_anime_arm(painter, proj, skin, sh_r, el, wr, 1.0)
        _paint_articulated_hand(painter, proj, mode="grasp", side_sign=1, wrist_pt=wr, aim_ang=math.atan2(592.0 - wr[1], 842.0 - wr[0]), grab_curl=curl, alpha=1.0)
    elif ia == "catch_star" and gl > 0.005:
        sx0, sy0 = _catch_star_stage_pos(p)
        dx, dy = sx0 - sh_l[0], sy0 - sh_l[1]
        d = max(1.0, math.hypot(dx, dy))
        wr_goal = (sx0 - (dx / d) * 34.0, sy0 - (dy / d) * 34.0)
        wdx, wdy = wr_goal[0] - sh_l[0], wr_goal[1] - sh_l[1]
        w_d = max(30.0, min(306.0, math.hypot(wdx, wdy) or 1.0))
        uwx, uwy = wdx / (math.hypot(wdx, wdy) or 1.0), wdy / (math.hypot(wdx, wdy) or 1.0)
        l1, l2 = 165.0, 148.0
        a_ik = (l1 * l1 - l2 * l2 + w_d * w_d) / (2.0 * w_d)
        h_ik = math.sqrt(max(0.0, l1 * l1 - a_ik * a_ik))
        el_g = (sh_l[0] + uwx * a_ik - uwy * h_ik, sh_l[1] + uwy * a_ik + uwx * h_ik)
        wr_g = (sh_l[0] + uwx * w_d, sh_l[1] + uwy * w_d)
        el = _lerp_pt(bel_l, el_g, ease_l)
        wr = _lerp_pt(bwr_l, wr_g, ease_l)
        sm = lambda x: max(0.0, min(1.0, x)) ** 2 * (3.0 - 2.0 * max(0.0, min(1.0, x)))
        catch_open = sm((p - 0.36) / 0.24) * (1.0 - sm((p - 0.72) / 0.24) * 0.55)
        _paint_cel_anime_arm(painter, proj, skin, sh_l, el, wr, 1.0)
        _paint_articulated_hand(painter, proj, mode="grasp", side_sign=-1, wrist_pt=wr, aim_ang=math.atan2(sy0 - wr[1], sx0 - wr[0]), grab_curl=catch_open * 0.92, alpha=1.0)
    elif ia == "peek_master" and gr > 0.005:
        el = _lerp_pt(bel_r, (684.0, 656.0), ease_r)
        wr = _lerp_pt(bwr_r, (616.0, 486.0 + math.sin(t * 6.0) * 5.0), ease_r)
        _paint_cel_anime_arm(painter, proj, skin, sh_r, el, wr, 1.0)
        _paint_articulated_hand(painter, proj, mode="paw_curl", side_sign=1, wrist_pt=wr, aim_ang=-math.pi * 0.44, alpha=1.0)
        hx, hy = proj.to_px_x(proj.sim.anchor_head[0] + 108.0), proj.to_px_y(proj.sim.anchor_head[1] - 12.0 - math.sin(p * math.pi) * 14.0)
        painter.save()
        painter.setFont(QFont("Microsoft YaHei UI", max(9, round(18.0 * proj.sc)), QFont.Weight.Bold))
        painter.setPen(QColor(244, 114, 182, round(242 * ease_r)))
        painter.drawText(QRectF(hx - 14.0 * proj.sc, hy - 14.0 * proj.sc, 28.0 * proj.sc, 28.0 * proj.sc), Qt.AlignmentFlag.AlignCenter, "♡")
        painter.restore()
    elif ia == "count_stars" and gr > 0.005:
        tgt_x = 646.0 + (758.0 - 646.0) * p
        el = _lerp_pt(bel_r, (684.0, 620.0), ease_r)
        wr = _lerp_pt(bwr_r, (632.0, 452.0), ease_r)
        _paint_cel_anime_arm(painter, proj, skin, sh_r, el, wr, 1.0)
        _paint_articulated_hand(painter, proj, mode="point_up", side_sign=-1, wrist_pt=wr, aim_ang=math.atan2(176.0 - wr[1], tgt_x - wr[0]), alpha=1.0)
        for bx, by, th, pal in ((646.0, 194.0, 0.10, 0), (704.0, 158.0, 0.35, 1), (758.0, 186.0, 0.58, 2)):
            if p >= th:
                pop = max(0.0, min(1.0, (p - th) / 0.16)) * ease_r
                draw_crystal_star(painter, proj.to_px_x(bx), proj.to_px_y(by + math.sin(t * 2.5 + pal) * 4.0), 19.5 * proj.sc * pop, t * 1.4 + pal, pal, 0.98 * pop)


def _paint_cute_fists(
    painter: QPainter, proj: _StageProj, manifest: dict[str, Any], arm_joints: dict[str, Any]
) -> None:
    cf = max(0.0, min(1.0, float(proj.frame.get("cute_fists_mix", 0.0))))
    if cf <= 0.005 or is_hybrid_v6_manifest(manifest):
        return
    t = float(proj.frame["t"])
    m = cf * cf * (3.0 - 2.0 * cf)
    skin = str(proj.frame.get("skin") or manifest.get("skin") or "starry-modest")
    is_aca = skin == "starry-academy"
    jl = arm_joints.get("L") or {}
    jr = arm_joints.get("R") or {}
    bsh_l = tuple(jl.get("shoulder") or ([412.0, 514.0] if is_aca else [398.0, 530.0]))
    bsh_r = tuple(jr.get("shoulder") or ([612.0, 514.0] if is_aca else [626.0, 530.0]))
    bel_l = tuple(jl.get("elbow") or (328.0, 646.0))
    bel_r = tuple(jr.get("elbow") or (696.0, 646.0))
    bwr_l = tuple(jl.get("wrist") or (356.0, 764.0))
    bwr_r = tuple(jr.get("wrist") or (668.0, 764.0))
    sh_l = (bsh_l[0] - 4.0, bsh_l[1] + 6.0)
    sh_r = (bsh_r[0] + 4.0, bsh_r[1] + 6.0)
    bob = math.sin(t * 8.0) * 6.0
    el_l = _lerp_pt(bel_l, (366.0, 616.0), m)
    wr_l = _lerp_pt(bwr_l, (426.0, 444.0 + bob), m)
    el_r = _lerp_pt(bel_r, (658.0, 616.0), m)
    wr_r = _lerp_pt(bwr_r, (598.0, 444.0 - bob), m)
    _paint_cel_anime_arm(painter, proj, skin, sh_l, el_l, wr_l, 1.0)
    _paint_cel_anime_arm(painter, proj, skin, sh_r, el_r, wr_r, 1.0)
    _paint_articulated_hand(painter, proj, mode="fist", side_sign=-1, wrist_pt=wr_l, aim_ang=-math.pi * 0.42, alpha=1.0)
    _paint_articulated_hand(painter, proj, mode="fist", side_sign=1, wrist_pt=wr_r, aim_ang=-math.pi * 0.58, alpha=1.0)
    draw_crystal_star(painter, proj.to_px_x(392.0), proj.to_px_y(400.0 + bob), 9.0 * proj.sc * m, t * 2.5, 1, 0.92 * m)
    draw_crystal_star(painter, proj.to_px_x(632.0), proj.to_px_y(400.0 - bob), 9.0 * proj.sc * m, -t * 2.5, 2, 0.92 * m)


def _paint_sleeve_segment(
    painter: QPainter, x0: float, y0: float, x1: float, y1: float,
    r0: float, r1: float, fill_col_a: str, fill_col_b: str, stroke_col: QColor, line_w: float,
) -> None:
    dx, dy = x1 - x0, y1 - y0
    ln = max(1e-3, math.hypot(dx, dy))
    ux, uy = dx / ln, dy / ln
    nx, ny = -uy, ux
    path = QPainterPath(QPointF(x0 + nx * r0, y0 + ny * r0))
    path.lineTo(QPointF(x1 + nx * r1, y1 + ny * r1))
    path.quadTo(QPointF(x1 + ux * r1 * 0.72, y1 + uy * r1 * 0.72), QPointF(x1 - nx * r1, y1 - ny * r1))
    path.lineTo(QPointF(x0 - nx * r0, y0 - ny * r0))
    path.quadTo(QPointF(x0 - ux * r0 * 0.72, y0 - uy * r0 * 0.72), QPointF(x0 + nx * r0, y0 + ny * r0))
    path.closeSubpath()
    grad = QLinearGradient(QPointF(x0, y0), QPointF(x1, y1))
    grad.setColorAt(0.0, QColor(fill_col_a))
    grad.setColorAt(1.0, QColor(fill_col_b))
    painter.setBrush(grad)
    painter.setPen(QPen(stroke_col, line_w, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    painter.drawPath(path)


def _paint_extended_grasp_arm(
    painter: QPainter, proj: _StageProj, manifest: dict[str, Any], arm_joints: dict[str, Any],
) -> None:
    raw_mix = float(proj.frame.get("reach_mix", 0.0))
    if raw_mix <= 0.005:
        return
    mix = 1.0 - (1.0 - max(0.0, min(1.0, raw_mix))) ** 3
    side_str = str(proj.frame.get("reach_side") or "left")
    is_r = side_str == "right"
    side_key = "R" if is_r else "L"
    side_sign = 1 if is_r else -1
    joint = arm_joints.get(side_key) or {}
    grab_curl = float(proj.frame.get("reach_grab_curl", 0.0))
    raw_cx = float(proj.frame.get("cursor_target_bx", 804.0 if is_r else 220.0))
    raw_cy = float(proj.frame.get("cursor_target_by", 320.0))

    if is_hybrid_v6_manifest(manifest):
        # On hybrid-master-v6 both native raised curled cat paws live in the ArtMesh renderer (pose_right_tap + pose_left_tap).
        # Draw only a subtle starlight prey aura around the cursor target; zero vector hands.
        cpx, cpy = proj.to_px_x(raw_cx), proj.to_px_y(raw_cy)
        rad = 36.0 * proj.sc
        painter.save()
        painter.setOpacity(painter.opacity() * min(1.0, mix * 0.9))
        grad = QRadialGradient(cpx, cpy, rad)
        grad.setColorAt(0.0, QColor(244, 114, 182, 56))
        grad.setColorAt(0.55, QColor(125, 211, 252, 30))
        grad.setColorAt(1.0, QColor(125, 211, 252, 0))
        painter.setBrush(grad)
        painter.setPen(Qt.PenStyle.NoPen)
        painter.drawEllipse(QPointF(cpx, cpy), rad, rad)
        painter.restore()
        return

    base_sh = tuple(joint.get("shoulder") or ([612.0, 514.0] if is_r else [412.0, 514.0]))
    sh = (base_sh[0] + side_sign * 14.0, base_sh[1] + 18.0)
    idle_w = tuple(joint.get("wrist") or ([672.0, 764.0] if is_r else [352.0, 764.0]))

    cdx, cdy = raw_cx - sh[0], raw_cy - sh[1]
    c_dist = math.hypot(cdx, cdy) or 1.0
    clamped_dist = min(c_dist, 435.0)
    ux, uy = cdx / c_dist, cdy / c_dist
    goal_dist = max(120.0, min(315.0, clamped_dist - (34.0 + grab_curl * 26.0)))
    rx_goal, ry_goal = sh[0] + ux * goal_dist, sh[1] + uy * goal_dist
    wr_t = (idle_w[0] + (rx_goal - idle_w[0]) * mix, idle_w[1] + (ry_goal - idle_w[1]) * mix)

    kin_side = (manifest.get("armKinematics") or {}).get(side_key) or {}
    l1 = max(150.0, float(kin_side.get("upperArmLength") or 156.0))
    l2 = max(132.0, float(kin_side.get("forearmLength") or 124.0) + 22.0)
    wdx, wdy = wr_t[0] - sh[0], wr_t[1] - sh[1]
    w_raw = math.hypot(wdx, wdy) or 1.0
    d_ik = max(max(10.0, abs(l1 - l2) + 4.0), min(w_raw, max(16.0, l1 + l2 - 3.0)))
    uwx, uwy = wdx / w_raw, wdy / w_raw
    a_ik = (l1 * l1 - l2 * l2 + d_ik * d_ik) / (2.0 * d_ik)
    h_ik = math.sqrt(max(0.0, l1 * l1 - a_ik * a_ik))
    b_sign = -1.0 if is_r else 1.0
    el = (sh[0] + uwx * a_ik + (-uwy * b_sign) * h_ik, sh[1] + uwy * a_ik + (uwx * b_sign) * h_ik)
    wr = (sh[0] + uwx * d_ik, sh[1] + uwy * d_ik)
    aim_ang = math.atan2(raw_cy - wr[1], raw_cx - wr[0])

    sc = proj.sc
    ink_w = max(1.2, 2.0 * sc)
    ink_col = QColor("#352754")
    is_academy = str(proj.frame.get("skin") or "starry-modest") == "starry-academy"
    painter.save()
    painter.setOpacity(painter.opacity() * min(1.0, mix * 1.15))

    up_start = (sh[0] + (el[0] - sh[0]) * 0.16, sh[1] + (el[1] - sh[1]) * 0.16)
    up_a, up_b = ("#eef2ff", "#dce3ff") if is_academy else ("#1e2246", "#31376e")
    _paint_sleeve_segment(painter, proj.to_px_x(up_start[0]), proj.to_px_y(up_start[1]), proj.to_px_x(el[0]), proj.to_px_y(el[1]), 10.0 * sc, 20.0 * sc, up_a, up_b, ink_col, ink_w)

    fdx, fdy = wr[0] - el[0], wr[1] - el[1]
    f_len = max(1.0, math.hypot(fdx, fdy))
    cuff_st = (el[0] + fdx * 0.62, el[1] + fdy * 0.62)
    fa_a, fa_b = ("#ffffff", "#e2e8ff") if is_academy else ("#31376e", "#242956")
    _paint_sleeve_segment(painter, proj.to_px_x(el[0]), proj.to_px_y(el[1]), proj.to_px_x(cuff_st[0]), proj.to_px_y(cuff_st[1]), 20.0 * sc, 24.0 * sc, fa_a, fa_b, ink_col, ink_w)
    _paint_sleeve_segment(painter, proj.to_px_x(cuff_st[0]), proj.to_px_y(cuff_st[1]), proj.to_px_x(wr[0]), proj.to_px_y(wr[1]), 24.5 * sc, 28.0 * sc, "#232952", "#1e2246", ink_col, ink_w)

    cux, cuy = fdx / f_len, fdy / f_len
    cnx, cny = -cuy, cux
    for frac in (0.22, 0.42):
        bx = cuff_st[0] + (wr[0] - cuff_st[0]) * frac
        by = cuff_st[1] + (wr[1] - cuff_st[1]) * frac
        painter.setPen(QPen(QColor("#fbbf24"), max(1.2, 2.5 * sc)))
        painter.drawLine(proj.pt(bx - cnx * 22.0, by - cny * 22.0), proj.pt(bx + cnx * 22.0, by + cny * 22.0))
    painter.setBrush(QColor("#ffffff" if is_academy else "#e0e7ff"))
    painter.setPen(QPen(ink_col, max(0.9, 1.3 * sc)))
    for li in range(-2, 3):
        painter.drawEllipse(proj.pt(wr[0] + cnx * li * 8.5 + cux * 3.0, wr[1] + cny * li * 8.5 + cuy * 3.0), 5.2 * sc, 5.2 * sc)
    draw_crystal_star(painter, proj.to_px_x(cuff_st[0] + fdx * 0.25), proj.to_px_y(cuff_st[1] + fdy * 0.25), 6.2 * sc, aim_ang, 2, 0.92)

    _paint_articulated_hand(
        painter, proj, mode="grasp", side_sign=side_sign, wrist_pt=wr, aim_ang=aim_ang, grab_curl=grab_curl, alpha=1.0,
    )
    painter.restore()


def _paint_desk_key_popups(painter: QPainter, proj: _StageProj, kb_drop: float) -> None:
    t = float(proj.frame["t"])
    sc = proj.ui_s
    items: list[tuple[str, str, float, float]] = []
    seen: set[str] = set()
    for b in reversed(proj.sim.key_bubbles):
        if b.label not in seen:
            age = max(0.0, t - b.start_t)
            rem = max(0.0, b.dur - age)
            p = max(0.0, min(1.0, age / max(0.05, b.dur)))
            # Hold crisp opacity across 1.4s TTL, fading smoothly only in the last 0.35s
            fade = 1.0 if rem >= 0.35 else (rem / 0.35)
            items.append((b.label, b.side, p, max(0.0, min(1.0, fade))))
            seen.add(b.label)
    for code in proj.frame.get("desk_active_keys") or []:
        meta = DESK_KEY_BY_CODE.get(code)
        if meta and meta["label"] not in seen:
            items.append((meta["label"], meta["side"], 0.12, 1.0))
            seen.add(meta["label"])
    if not items:
        return

    painter.save()
    painter.setFont(QFont("Consolas", max(7, round(8.5 * sc)), QFont.Weight.Bold))
    fm = painter.fontMetrics()
    is_v6 = is_hybrid_v6_manifest(proj.sim.manifest)
    if is_v6:
        # Dedicated Row 2 directly beneath Row 1 status/WPM/listener/quota bar (never clipped mid-pill)
        whisper_on = bool(proj.frame.get("whisper_active") and proj.frame.get("whisper_text"))
        bh = 16.0 * sc
        if proj.stage_top >= 52.0 * sc and proj.stage_top < 110.0 * sc:
            base_bezel_y = -proj.stage_top + (37.5 if whisper_on else 56.0) * sc
        elif proj.stage_top >= 110.0 * sc:
            base_bezel_y = -11.0 * sc
        else:
            star_anchor = _pt_tuple(proj.geom.get("starRingCenter"), (500.0, 110.0))
            _, halo_top_y = proj.project_head_point(star_anchor[0], star_anchor[1] - 26.0, z=0.35)
            base_bezel_y = max(bh * 0.5 + 2.0 * sc, min(halo_top_y - bh * 0.85, bh * 0.5 + 8.0 * sc))
        gap = 4.5 * sc
        max_row_w = max(80.0, proj.sw - 12.0 * sc)
        cands: list[tuple[float, str, str, float, float]] = []
        total_w = 0.0
        for label, side, p, alpha in items[:6]:
            bw = max(20.0 * sc, fm.horizontalAdvance(label) + 10.0 * sc)
            next_w = total_w + bw + (gap if cands else 0.0)
            if cands and next_w > max_row_w:
                break
            cands.append((bw, label, side, p, alpha))
            total_w = next_w
        # Keep newest pills centered in reading order
        start_x = max(6.0 * sc, (proj.sw - total_w) * 0.5)
        cur_x = start_x
        base_opacity = painter.opacity()
        for bw, label, side, p, alpha in cands:
            cx = cur_x + bw * 0.5
            cy = base_bezel_y - min(p, 0.14) * 8.0 * sc
            r = QRectF(cx - bw * 0.5, cy - bh * 0.5, bw, bh)
            b_col = QColor(244, 114, 182, round(235 * alpha)) if side == "right" else QColor(56, 189, 248, round(235 * alpha)) if side == "space" else QColor(129, 140, 248, round(235 * alpha))
            t_col = QColor(190, 24, 93, round(252 * alpha)) if side == "right" else QColor(29, 78, 216, round(252 * alpha)) if side == "space" else QColor(30, 27, 75, round(252 * alpha))
            painter.setOpacity(base_opacity * alpha)
            painter.setBrush(_make_starry_gradient(r))
            painter.setPen(QPen(b_col, 1.25))
            painter.drawRoundedRect(r, 6.0 * sc, 6.0 * sc)
            painter.setPen(t_col)
            painter.drawText(r, Qt.AlignmentFlag.AlignCenter, label)
            cur_x += bw + gap
        painter.restore()
        return

    bezel_y = max((pt[1] for pt in proj.desk_kb_quad), default=894.0) + 24.0
    base_bezel_y = proj.to_px_y(bezel_y + kb_drop)

    candidates: list[tuple[float, float, float, str, str, float, float]] = []
    for label, side, p, alpha in items[:6]:
        km = _DESK_KEY_BY_LABEL.get(label)
        ku = (float(km["u"]) + float(km["uw"]) * 0.5) if km else 0.45
        kv = (float(km["v"]) + float(km["vh"]) * 0.5) if km else 0.5
        bx, _ = _bilerp_quad(proj.desk_kb_quad, ku, kv)
        bw = max(20.0 * sc, fm.horizontalAdvance(label) + (10.0 if is_v6 else 12.0) * sc)
        candidates.append((ku, proj.to_px_x(bx), bw, label, side, p, alpha))
    candidates.sort(key=lambda item: item[0])

    bh = (14.5 if is_v6 else 16.0) * sc
    placed_rows: list[list[tuple[float, float]]] = [[], []]
    margin_x = 12.0 * sc
    for _ku, anchor_x, bw, label, side, p, alpha in candidates:
        min_x = margin_x + bw * 0.5
        max_x = max(min_x, proj.sw - margin_x - bw * 0.5)
        cx = max(min_x, min(max_x, anchor_x))
        row = 0
        for r_idx in (0, 1):
            test_cx = max(min_x, min(max_x, anchor_x))
            for prev_cx, prev_bw in placed_rows[r_idx]:
                min_cc = (prev_bw + bw) * 0.5 + (4.0 if is_v6 else 8.0) * sc
                if not is_v6:
                    min_cc = max(40.0, min_cc)
                if abs(test_cx - prev_cx) < min_cc:
                    test_cx = prev_cx + min_cc
            if test_cx <= max_x or r_idx == 1:
                cx = min(max_x, test_cx)
                row = r_idx
                break
        placed_rows[row].append((cx, bw))
        row_dir = -1.0 if is_v6 else 1.0
        cy = base_bezel_y + row_dir * row * (bh + 4.0 * sc) - min(p, 0.35) * 4.0 * sc
        r = QRectF(cx - bw * 0.5, cy - bh * 0.5, bw, bh)

        b_col = QColor(244, 114, 182, round(230 * alpha)) if side == "right" else QColor(147, 197, 253, round(230 * alpha)) if side == "space" else QColor(196, 181, 253, round(230 * alpha))
        t_col = QColor(190, 24, 93, round(250 * alpha)) if side == "right" else QColor(29, 78, 216, round(250 * alpha)) if side == "space" else QColor(30, 27, 75, round(250 * alpha))
        grad = _make_starry_gradient(r)
        painter.setOpacity(painter.opacity() * max(0.0, min(1.0, alpha)))
        painter.setBrush(grad)
        painter.setPen(QPen(b_col, 1.2))
        painter.drawRoundedRect(r, 6.0 * sc, 6.0 * sc)
        painter.setPen(t_col)
        painter.drawText(r, Qt.AlignmentFlag.AlignCenter, label)
    painter.restore()


def _clamp_peripheral_sparkle(bx: float, by: float, proj: _StageProj) -> tuple[float, float]:
    mid_x = float(proj.hip_anchor[0])
    crown_y = float(getattr(proj.sim, "anchor_head", (mid_x, 260.0))[1]) - 130.0
    desk_cut_y = float(proj.geom.get("deskCutY", 724.0))
    if abs(bx - mid_x) < 145.0 and (crown_y - 16.0) < by < (desk_cut_y - 10.0):
        side = -1.0 if bx < mid_x else 1.0
        bx = mid_x + side * 154.0
    return (bx, by)


def _paint_stage_sparkles(painter: QPainter, proj: _StageProj, t: float) -> None:
    ent_x = float(proj.frame.get("entrance_offset_x", 0.0))
    ent_y = float(proj.frame.get("entrance_hop_y", 0.0))
    for star in proj.sim.orbit_stars:
        bob = math.sin(t * float(star["speed"]) + float(star["phase"])) * 7.0
        pulse = 0.88 + 0.14 * math.sin(t * 2.4 + float(star["phase"]))
        bx, by = _clamp_peripheral_sparkle(float(star["x"]), float(star["y"]) + bob, proj)
        sx, sy = proj.to_px_x(bx), proj.to_px_y(by)
        sr = float(star["r"]) * pulse * proj.sc
        if 4.0 <= sx <= proj.sw - 4.0 and 4.0 <= sy <= proj.sh - 4.0:
            draw_crystal_star(painter, sx, sy, sr, 0.05 * math.sin(t + float(star["phase"])), int(star["pal"]), 0.78)

    if proj.frame.get("headpat_active"):
        hc = proj.sim.anchor_head
        for dx, dy, rad, ph, pal in ((-158.0, -72.0, 13.0, 0.4, 2), (6.0, -148.0, 15.0, 1.8, 1), (158.0, -72.0, 13.0, 3.1, 2)):
            bx, by = _clamp_peripheral_sparkle(
                hc[0] + ent_x + dx + math.cos(t * 3.1 + ph) * 5.0,
                hc[1] + ent_y + dy + math.sin(t * 4.2 + ph) * 7.0,
                proj,
            )
            fx, fy = proj.to_px_x(bx), proj.to_px_y(by)
            draw_crystal_star(painter, fx, fy, rad * (0.92 + 0.15 * math.sin(t * 5.0 + ph)) * proj.sc, 0.18 * math.sin(t * 2.5 + ph), pal, 0.78)

    for sp in proj.sim.sparkles:
        p = sp.age / max(0.01, sp.dur)
        bx, by = _clamp_peripheral_sparkle(sp.x + sp.vx * sp.age, sp.y + sp.vy * sp.age, proj)
        draw_crystal_star(
            painter,
            proj.to_px_x(bx),
            proj.to_px_y(by),
            sp.size * (1.0 - p * 0.35) * proj.sc,
            sp.rot + p * 0.6,
            sp.palette,
            min(0.78, 1.0 - p * p),
        )


def paint_squeezed_peek(
    painter: QPainter,
    rect: QRectF,
    frame: dict[str, Any],
    *,
    sim: Any,
    layer_pixmaps: dict[str, tuple[QPixmap, tuple[int, int, int, int]]],
    scale_factor: float,
) -> None:
    """Render bottom-edge squeezed peek with twitching ears, real peek hands, and light-starry quote card."""
    sc = scale_factor
    t = float(frame["t"])
    geom = sim.manifest.get("geometry") or {}
    pivots = sim.manifest.get("pivots") or {}
    iris_max = sim.manifest.get("irisTravel") or {"maxX": 3.8, "maxY": 2.4}
    painter.save()
    painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)

    is_en = str(frame.get("language") or "zh") == "en"
    default_sq = "Squeezed under desk (>_<)" if is_en else "被挤到桌底啦 (>_<)"
    quote = (
        str(frame.get("squeeze_quote") or "").strip()
        or str(frame.get("whisper_text") or "").strip()
        or default_sq
    )
    if len(quote) > 18 and not is_en:
        quote = default_sq
    card = QRectF(rect.left() + 6 * sc, rect.top() + 2 * sc, rect.width() - 12 * sc, 37 * sc)
    border_col = _draw_starry_card(painter, card, 11.0 * sc, kind="happy", border_width=1.2)

    tail_cx = rect.left() + rect.width() * 0.54
    tail = QPainterPath(QPointF(tail_cx - 5 * sc, card.bottom() - 0.5))
    tail.lineTo(QPointF(tail_cx, card.bottom() + 6.0 * sc))
    tail.lineTo(QPointF(tail_cx + 5 * sc, card.bottom() - 0.5))
    tail.closeSubpath()
    painter.fillPath(tail, QColor(253, 242, 248, 246))
    painter.setPen(QPen(border_col, 1.0))
    painter.drawLine(QPointF(tail_cx - 5 * sc, card.bottom()), QPointF(tail_cx, card.bottom() + 6.0 * sc))
    painter.drawLine(QPointF(tail_cx, card.bottom() + 6.0 * sc), QPointF(tail_cx + 5 * sc, card.bottom()))

    quote = quote.replace("( >﹏< )", "\u00a0(>﹏<)")
    painter.setFont(QFont("Microsoft YaHei UI", max(9, round(9.2 * sc)), QFont.Weight.DemiBold))
    painter.setPen(LS_INK)
    painter.drawText(card.adjusted(5 * sc, 2 * sc, -5 * sc, -2 * sc), Qt.AlignmentFlag.AlignCenter | Qt.TextFlag.TextWordWrap, quote)

    ledge_y = rect.bottom() - 4.0 * sc
    peek_top = card.bottom() + 4.0 * sc
    peek_span = float(geom.get("peekSpan", 345.0))
    peek_cx = float(geom.get("peekCenterX", 512.0))
    peek_oy = float(geom.get("peekOriginY", 42.0))
    peek_scale = max(0.05, (ledge_y - peek_top) / max(1.0, peek_span))
    center_x = rect.left() + rect.width() * 0.54

    def to_px_x(bx: float) -> float:
        return center_x + (bx - peek_cx) * peek_scale

    def to_px_y(by: float) -> float:
        return peek_top + (by - peek_oy) * peek_scale

    def draw_peek_layer(name: str, *, rot_deg: float = 0.0, piv: tuple[float, float] | None = None, tx: float = 0.0, ty: float = 0.0, alpha: float = 1.0) -> None:
        if name not in layer_pixmaps or alpha <= 0.01:
            return
        pix, (ox, oy, ow, oh) = layer_pixmaps[name]
        painter.save()
        painter.setOpacity(painter.opacity() * max(0.0, min(1.0, alpha)))
        if abs(rot_deg) > 1e-3 and piv is not None:
            px, py = to_px_x(piv[0]), to_px_y(piv[1])
            painter.translate(px, py)
            painter.rotate(rot_deg)
            painter.translate(-px, -py)
        painter.drawPixmap(QRectF(to_px_x(ox + tx), to_px_y(oy + ty), ow * peek_scale, oh * peek_scale), pix, QRectF(0, 0, pix.width(), pix.height()))
        painter.restore()

    is_v6 = is_hybrid_v6_manifest(sim.manifest)
    painter.save()
    painter.setClipRect(QRectF(rect.left(), peek_top - 4 * sc, rect.width(), ledge_y - (peek_top - 4 * sc)))
    p_ear_l = _pt_tuple(pivots.get("ear_left"), (416.0, 178.0) if is_v6 else (418.0, 165.0))
    p_ear_r = _pt_tuple(pivots.get("ear_right"), (578.0, 178.0) if is_v6 else (606.0, 165.0))
    p_ahoge = _pt_tuple(pivots.get("ahoge"), (496.0, 128.0) if is_v6 else (506.0, 106.0))
    ear_wag = math.sin(t * 4.5) * 4.2
    draw_peek_layer("ear_left", rot_deg=float(frame.get("ear_l_deg", 0.0)) - ear_wag, piv=p_ear_l)
    draw_peek_layer("ear_right", rot_deg=float(frame.get("ear_r_deg", 0.0)) + ear_wag, piv=p_ear_r)
    draw_peek_layer("head_base")
    if is_v6:
        expr_weights = frame.get("expr_weights") or {}
        blink_mix = max(0.0, min(1.0, float(frame.get("blink_mix", 0.0))))
        wink_r = max(0.0, min(1.0, float(frame.get("wink_r", 0.0))))
        if "expr_blink" not in layer_pixmaps and "head_base" in layer_pixmaps and (blink_mix > 0.05 or wink_r > 0.05):
            eye_ap = sim.manifest.get("eyeAperture") or {}
            hpix, (hox, hoy, how, hoh) = layer_pixmaps["head_base"]
            for side in ("L", "R"):
                b_eye = blink_mix if side == "L" else max(blink_mix, wink_r)
                if b_eye <= 0.05:
                    continue
                ap = eye_ap.get(side) or {}
                ecx = float(ap.get("cx", 440.0 if side == "L" else 551.0))
                ecy = float(ap.get("cy", 300.0 if side == "L" else 294.0))
                erx = max(18.0, float(ap.get("rx", 24.0))) * 1.15
                sx0, sy0 = max(0.0, ecx - erx - hox), max(0.0, ecy - 16.0 - hoy)
                sx1, sy1 = min(float(how), ecx + erx - hox), min(float(hoh), ecy + 16.0 - hoy)
                if sx1 > sx0 and sy1 > sy0:
                    half_dh = (sy1 - sy0) * 0.5 * (1.0 - 0.55 * b_eye)
                    src_r = QRectF(
                        sx0 * (hpix.width() / max(1.0, float(how))),
                        sy0 * (hpix.height() / max(1.0, float(hoh))),
                        (sx1 - sx0) * (hpix.width() / max(1.0, float(how))),
                        (sy1 - sy0) * (hpix.height() / max(1.0, float(hoh))),
                    )
                    dst_r = QRectF(to_px_x(hox + sx0), to_px_y(ecy - half_dh), (sx1 - sx0) * peek_scale, half_dh * 2.0 * peek_scale)
                    painter.drawPixmap(dst_r, hpix, src_r)
        picked_expr: list[tuple[str, float]] = []
        rem = 1.0
        for ename in ("expr_happy_purr", "expr_sleepy", "expr_comfort", "expr_curious", "expr_focus"):
            w = max(0.0, min(1.0, float(expr_weights.get(ename, 0.0))))
            if ename in layer_pixmaps and w > 0.01 and rem > 0.01:
                a = min(w, rem)
                picked_expr.append((ename, a))
                rem -= a
        for ename, e_alpha in reversed(picked_expr):
            draw_peek_layer(ename, alpha=e_alpha)
        w_bl = max(0.0, min(1.0, float(expr_weights.get("expr_blink", max(blink_mix, wink_r)))))
        if "expr_blink" in layer_pixmaps and w_bl > 0.01:
            draw_peek_layer("expr_blink", alpha=w_bl)
        draw_peek_layer("ahoge", rot_deg=float(frame.get("ahoge_deg", 0.0)), piv=p_ahoge)
    else:
        lx_off = float(frame.get("look_x", 0.0)) * float(iris_max.get("maxX", 3.8)) * 0.7
        ly_off = float(frame.get("look_y", 0.0)) * float(iris_max.get("maxY", 2.4)) * 0.7
        draw_peek_layer("sclera_L")
        draw_peek_layer("sclera_R")
        draw_peek_layer("eye_iris_L", tx=lx_off, ty=ly_off)
        draw_peek_layer("eye_iris_R", tx=lx_off, ty=ly_off)
        draw_peek_layer("eye_highlight_L", tx=lx_off * 0.8, ty=ly_off * 0.8)
        draw_peek_layer("eye_highlight_R", tx=lx_off * 0.8, ty=ly_off * 0.8)
        draw_peek_layer("eye_lids_mask")
        draw_peek_layer("hair_bangs_front")
        draw_peek_layer("ahoge", rot_deg=float(frame.get("ahoge_deg", 0.0)), piv=p_ahoge)

        if "peek_hand_L" in layer_pixmaps:
            draw_peek_layer("peek_hand_L", rot_deg=math.sin(t * 3.8) * 2.5, piv=_pt_tuple(pivots.get("peek_hand_L"), (320.0, 380.0)), tx=math.sin(t * 2.8) * 1.2, ty=math.sin(t * 4.2) * 3.0)
        if "peek_hand_R" in layer_pixmaps:
            draw_peek_layer("peek_hand_R", rot_deg=-math.cos(t * 3.8) * 2.5, piv=_pt_tuple(pivots.get("peek_hand_R"), (704.0, 380.0)), tx=-math.sin(t * 2.8) * 1.2, ty=math.cos(t * 4.2) * 3.0)
    painter.restore()

    ledge_grad = QLinearGradient(center_x - 86 * sc, ledge_y, center_x + 86 * sc, ledge_y)
    ledge_grad.setColorAt(0.0, QColor(129, 140, 248, 0))
    ledge_grad.setColorAt(0.2, QColor(129, 140, 248, 195))
    ledge_grad.setColorAt(0.5, QColor(244, 114, 182, 220))
    ledge_grad.setColorAt(0.8, QColor(56, 189, 248, 195))
    ledge_grad.setColorAt(1.0, QColor(56, 189, 248, 0))
    painter.setPen(QPen(ledge_grad, max(1.5, 2.5 * sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    painter.drawLine(QPointF(center_x - 88 * sc, ledge_y), QPointF(center_x + 88 * sc, ledge_y))

    if (not is_v6) and ("peek_hand_L" not in layer_pixmaps or "peek_hand_R" not in layer_pixmaps):
        bob = math.sin(t * 4.2) * 1.2 * sc
        for side_sign in (-1.0, 1.0):
            painter.save()
            painter.translate(center_x + side_sign * 56.0 * sc, ledge_y - 4.0 * sc + bob * side_sign)
            painter.setBrush(QColor(255, 234, 232))
            painter.setPen(QPen(QColor(72, 42, 74), 1.1))
            painter.drawRoundedRect(QRectF(-11 * sc, -8 * sc, 22 * sc, 13 * sc), 6.5 * sc, 6.5 * sc)
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(244, 114, 182, 165))
            painter.drawEllipse(QPointF(0, 0.5 * sc), 4.2 * sc, 2.6 * sc)
            painter.restore()
    painter.restore()
