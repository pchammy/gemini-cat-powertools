"""Non-mesh visual layers, props, FX, and light-starry HUD overlays for Gemini Cat Desktop Pet."""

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
    log_rate_limited,
    pick_cost_mood,
    resolve_language,
)

import logging
_LOG = logging.getLogger("gemini_cat.overlays")
_BOTTOM_FADE_SCRATCH: dict[tuple[int, int, float], QImage] = {}

from pet_overlays_stage import (DEFAULT_DESK_KB_QUAD, _DESK_KEY_BY_LABEL, STAR_PALETTES, LS_INK, LS_TITLE, LS_MUTED, LS_INDIGO, LS_PINK, LS_GOLD_INK, LS_LAVENDER_BORDER, LS_HAPPY_BORDER, LS_COZY_BORDER, _PLUGIN_ROOT, _FINGER_MAX_LEN, _FINGER_BASE_R, _FINGER_TIP_R, _SKIN_INK, _OPTIONAL_PROP_CACHE, _resolve_hand_style, _draw_lace_cuff_collar, _load_optional_prop_pixmap, _bilerp_quad, _pt_tuple, _poly_tuples, draw_crystal_star, _make_starry_gradient, _draw_starry_card, _StageProj, _draw_clean_empty_keyboard, _draw_empty_gaming_chair, _draw_perch_rim_shadow, _lerp_pt, _heatmap_color, _draw_collar_bell_bow, _draw_star_hairpins, _draw_gemini_star_ring, _draw_desk_mouse_prop, _draw_evolution_burst, _draw_turbo_ear_glow, _draw_night_sleep_cap, _catch_star_stage_pos, _draw_comfort_milk_tea, _draw_catch_star_prop, _draw_dizzy_spiral_eyes, _draw_claw_swipe_arc, _draw_bug_swat_fx, _draw_goodnight_ritual, _draw_starlight_fish_feast, _draw_scene_ambiance, _paint_desk_keyboard_overlay, _paint_center_key_glow_above_hands, paint_desk_keyboard_overlay)
from pet_overlays_arms import (_fallback_arm_joints, _stroke_finger_capsules, _render_unified_hand, _paint_articulated_hand, _paint_idle_gesture_arms, _paint_cute_fists, _paint_sleeve_segment, _paint_extended_grasp_arm, _paint_desk_key_popups, _clamp_peripheral_sparkle, _paint_stage_sparkles, paint_squeezed_peek)
from pet_overlays_hud import (paint_whisper_pill, paint_key_bubbles, paint_task_bubble, paint_micro_bubble, paint_capsule, paint_desk_ticker_pill, paint_key_hud, build_layer_pixmaps_and_icon, _quota_arc_color, paint_agent_status_and_quota, PrivacyNoticeDialog, TypingStatsPopup, _owner_style_tr, OwnerStyleNoticeDialog, _CheckMarkBox, OwnerStylePopup, _refresh_owner_popup_if_open, show_owner_style_notice_for, toggle_owner_style_popup_for, apply_owner_style_toggle_for, clear_owner_style_for)


def paint_stage_backdrop_overlays(
    painter: QPainter,
    stage_rect: QRectF,
    frame: dict[str, Any],
    *,
    sim: Any,
    manifest: dict[str, Any],
    layer_pixmaps: dict[str, tuple[QPixmap, tuple[int, int, int, int]]],
    scale_factor: float,
    compact_perch: bool = False,
) -> None:
    """Render overlays that sit behind the Live2D character stage."""
    proj = _StageProj.from_stage(stage_rect, sim, manifest, layer_pixmaps, frame, scale_factor)
    t = float(frame["t"])
    cat_visible = bool(frame.get("cat_visible", True))
    ent_x = float(frame.get("entrance_offset_x", 0.0))
    walking_in = cat_visible and abs(ent_x) > 1.5
    evo_flash = float(frame.get("evolution_flash") or 0.0)

    painter.save()
    painter.translate(stage_rect.left(), stage_rect.top())
    if cat_visible and evo_flash > 0.01:
        _draw_evolution_burst(painter, proj, evo_flash, t)
    if compact_perch:
        if cat_visible:
            _draw_perch_rim_shadow(painter, proj)
    elif not cat_visible or walking_in:
        _draw_empty_gaming_chair(painter, proj, float(frame.get("chair_tx", 0.0)), float(frame.get("chair_ty", 0.0)))
    painter.restore()


def paint_stage_foreground_overlays(
    painter: QPainter,
    stage_rect: QRectF,
    frame: dict[str, Any],
    *,
    sim: Any,
    manifest: dict[str, Any],
    layer_pixmaps: dict[str, tuple[QPixmap, tuple[int, int, int, int]]],
    key_hud_mode: str,
    show_key_bubbles: bool,
    scale_factor: float,
    compact_perch: bool = False,
    arm_joints: dict[str, Any] | None = None,
    show_key_heatmap: bool = False,
    key_counts: dict[str, int] | None = None,
    skip_desk_overlay: bool = False,
) -> None:
    """Render accessories, desk key projection, idle props, and special FX in front of the mesh stage."""
    proj = _StageProj.from_stage(stage_rect, sim, manifest, layer_pixmaps, frame, scale_factor)
    t = float(frame["t"])
    cat_visible = bool(frame.get("cat_visible", True))
    ent_x = float(frame.get("entrance_offset_x", 0.0))
    walking_in = cat_visible and abs(ent_x) > 1.5
    ornament = str((frame.get("milestone") or {}).get("ornament") or "bell_bow")
    scene_mode = str(frame.get("scene_mode") or "casual")
    idle_action = str(frame.get("idle_action") or "none")

    painter.save()
    painter.translate(stage_rect.left(), stage_rect.top())

    if not cat_visible:
        if not compact_perch and not bool(frame.get("simplify_props", False)):
            _draw_clean_empty_keyboard(painter, proj)
            if scene_mode == "comfort":
                _draw_comfort_milk_tea(painter, proj, t, 0.0)
            if key_hud_mode == "desk":
                _paint_desk_keyboard_overlay(painter, proj, 0.0, show_key_heatmap=show_key_heatmap, key_counts=key_counts)
        _paint_stage_sparkles(painter, proj, t)
        painter.restore()
        return

    # Note: in hybrid-master-v6 manifests, pose_left_tap holds the viewer-RIGHT arm + mouse and
    # pose_right_tap holds the viewer-LEFT poised hand (kept for backward compatibility with existing tests/atlases).
    pose_mix = float(frame.get("action_pose_mix", 0.0))
    pose_clear = pose_mix < 0.35

    if pose_clear and ornament in ("bell_bow", "kitten_bows") and not bool(frame.get("bell_bow_rendered_in_stage")):
        painter.save()
        proj.apply_transform(painter, scale_mode="body")
        _draw_collar_bell_bow(painter, proj, float(frame.get("body_tx", 0.0)) * 0.65, float(frame.get("body_ty", 0.0)) * 0.7, t)
        painter.restore()

    if pose_clear and scene_mode == "turbo":
        ear_tips = proj.geom.get("earTips")
        tip_l = _pt_tuple(ear_tips[0], (348.0, 66.0)) if isinstance(ear_tips, (list, tuple)) and len(ear_tips) >= 2 else (348.0, 66.0)
        tip_r = _pt_tuple(ear_tips[1], (672.0, 66.0)) if isinstance(ear_tips, (list, tuple)) and len(ear_tips) >= 2 else (672.0, 66.0)
        p_ear_l = _pt_tuple(proj.pivots.get("ear_left"), (418.0, 165.0))
        p_ear_r = _pt_tuple(proj.pivots.get("ear_right"), (606.0, 165.0))
        for lname, epiv, erot, tip, col in (
            ("ear_left", p_ear_l, float(frame.get("ear_l_deg", 0.0)), tip_l, QColor(56, 189, 248)),
            ("ear_right", p_ear_r, float(frame.get("ear_r_deg", 0.0)), tip_r, QColor(244, 114, 182)),
        ):
            _draw_turbo_ear_glow(painter, proj, tip, col, t, layer_name=lname, rot_deg=erot, piv=epiv)

    if pose_clear and frame.get("dizzy_active"):
        _draw_dizzy_spiral_eyes(painter, proj, t)

    if pose_clear and ornament in ("star_ribbon", "teen_clips"):
        _draw_star_hairpins(painter, proj, t)
    # Round 3: halo ring disabled in live rendering (def _draw_gemini_star_ring preserved for tests)

    if pose_clear and scene_mode == "night":
        _draw_night_sleep_cap(painter, proj, t)

    kb_drop = 0.0 if (walking_in or compact_perch) else (
        max(float(frame.get("left_tap_pulse", 0.0)), float(frame.get("right_tap_pulse", 0.0))) * 0.55
        + float(frame.get("kb_tap_offset", 0.0))
    )
    if not compact_perch and pose_clear:
        if walking_in:
            _draw_clean_empty_keyboard(painter, proj)
        if scene_mode == "comfort" and idle_action != "sip_milk_tea":
            _draw_comfort_milk_tea(painter, proj, t, kb_drop, held_pose=False)
        if key_hud_mode == "desk" and not skip_desk_overlay:
            _paint_desk_keyboard_overlay(painter, proj, kb_drop, show_key_heatmap=show_key_heatmap, key_counts=key_counts)
        if not walking_in:
            _draw_desk_mouse_prop(painter, proj, kb_drop)
        if key_hud_mode == "desk" and show_key_bubbles and not walking_in:
            _paint_desk_key_popups(painter, proj, kb_drop)

    is_v6 = is_hybrid_v6_manifest(manifest)
    resolved_joints = {
        "L": (arm_joints or {}).get("L") or _fallback_arm_joints(proj, manifest, "L"),
        "R": (arm_joints or {}).get("R") or _fallback_arm_joints(proj, manifest, "R"),
    }
    show_articulated = (
        not is_v6
        and not walking_in
        and not bool(frame.get("squeezed"))
        and not compact_perch
        and float(frame.get("cute_fists_mix", 0.0)) < 0.35
        and bool(frame.get("use_articulated_hands", True))
    )
    if show_articulated:
        fingers = frame.get("fingers") or {}
        posture_mix = float(frame.get("typing_posture_mix", 0.0))
        reach_mix = float(frame.get("reach_mix", 0.0))
        reach_side_k = "R" if str(frame.get("reach_side") or "left") == "right" else "L"
        idle_gl = float(frame.get("idle_gesture_l", 0.0))
        idle_gr = float(frame.get("idle_gesture_r", 0.0))
        knead_on = is_v6 and idle_action == "wipe_keyboard" and float((frame.get("pose_weights") or {}).get("pose_knead_kb", 0.0)) > 0.25 and "pose_knead_kb" in layer_pixmaps
        desk_l_alpha = float(resolved_joints["L"].get("alpha", 1.0))
        desk_r_alpha = float(resolved_joints["R"].get("alpha", 1.0))
        if (reach_mix > 0.05 and reach_side_k == "L") or (idle_gl > 0.05 and idle_action in ("stretch_yawn", "warm_paws", "desk_doze", "catch_star")) or knead_on:
            desk_l_alpha = 0.0
        if (reach_mix > 0.05 and reach_side_k == "R") or (idle_gr > 0.05 and idle_action in ("stretch_yawn", "warm_paws", "desk_doze", "chin_rest", "sip_milk_tea", "groom_paw", "play_tail", "peek_master", "count_stars")) or knead_on:
            desk_r_alpha = 0.0
        _paint_articulated_hand(
            painter, proj, mode="desk", side_sign=-1, joint=resolved_joints["L"],
            fingers=fingers.get("left"), posture_mix=posture_mix, kb_drop=kb_drop,
            tap_pulse=float(frame.get("left_tap_pulse", 0.0)), alpha=desk_l_alpha,
        )
        _paint_articulated_hand(
            painter, proj, mode="desk", side_sign=1, joint=resolved_joints["R"],
            fingers=fingers.get("right"), posture_mix=posture_mix, kb_drop=kb_drop,
            tap_pulse=float(frame.get("right_tap_pulse", 0.0)), alpha=desk_r_alpha,
        )
    if not walking_in and pose_mix < 0.35:
        _paint_idle_gesture_arms(painter, proj, manifest, resolved_joints, compact_perch)
    if not walking_in and not compact_perch and float(frame.get("reach_mix", 0.0)) > 0.005 and not is_v6:
        _paint_extended_grasp_arm(painter, proj, manifest, resolved_joints)
    if not walking_in and float(frame.get("cute_fists_mix", 0.0)) > 0.005:
        if is_v6:
            cf = max(0.0, min(1.0, float(frame.get("cute_fists_mix", 0.0))))
            m_cf = cf * cf * (3.0 - 2.0 * cf)
            bob = math.sin(t * 8.0) * 6.0
            nx = proj.neck_anchor[0]
            draw_crystal_star(painter, proj.to_px_x(nx - 110.0), proj.to_px_y(proj.neck_anchor[1] - 10.0 + bob), 9.0 * proj.sc * m_cf, t * 2.5, 1, 0.92 * m_cf)
            draw_crystal_star(painter, proj.to_px_x(nx + 110.0), proj.to_px_y(proj.neck_anchor[1] - 10.0 - bob), 9.0 * proj.sc * m_cf, -t * 2.5, 2, 0.92 * m_cf)
        else:
            _paint_cute_fists(painter, proj, manifest, resolved_joints)

    if pose_clear and idle_action == "catch_star":
        _draw_catch_star_prop(painter, proj, t)
    elif pose_clear and idle_action == "ear_radar":
        ear_tips = proj.geom.get("earTips")
        tips = (
            (_pt_tuple(ear_tips[0], (348.0, 66.0)), _pt_tuple(ear_tips[1], (672.0, 66.0)))
            if isinstance(ear_tips, (list, tuple)) and len(ear_tips) >= 2
            else ((348.0, 66.0), (672.0, 66.0))
        )
        p_ia = max(0.0, min(1.0, float(frame.get("idle_action_progress", 0.5))))
        env_er = math.sin(p_ia * math.pi)
        act_i = 0 if math.sin(t * 9.5) >= 0.0 else 1
        tip = tips[act_i]
        ear_lname = "ear_left" if act_i == 0 else "ear_right"
        ear_piv = _pt_tuple(proj.pivots.get(ear_lname), (418.0, 165.0) if act_i == 0 else (606.0, 165.0))
        ear_rot = float(frame.get("ear_l_deg" if act_i == 0 else "ear_r_deg", 0.0))
        tx0, ty0 = proj.project_head_point(tip[0], tip[1] - 10.0, layer_name=ear_lname, rot_deg=ear_rot, piv=ear_piv)
        sx0, sy0 = proj.project_head_point(tip[0], tip[1] - 14.0, layer_name=ear_lname, rot_deg=ear_rot, piv=ear_piv)
        draw_crystal_star(painter, sx0, sy0, 11.5 * proj.sc * (0.7 + 0.3 * env_er), t * 3.5, 2, 0.94 * env_er)
        painter.save()
        painter.setBrush(Qt.BrushStyle.NoBrush)
        for ri in range(2):
            pa = (t * 1.8 + ri * 0.5) % 1.0
            rad_a = (14.0 + pa * 26.0) * proj.sc
            al_a = round(math.sin(pa * math.pi) * 220 * env_er)
            painter.setPen(QPen(QColor(56, 189, 248, al_a) if ri == 0 else QColor(251, 191, 36, al_a), max(1.2, 2.2 * proj.sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
            start_deg = 125 * 16 if act_i == 0 else -15 * 16
            painter.drawArc(QRectF(tx0 - rad_a, ty0 - rad_a, rad_a * 2.0, rad_a * 2.0), start_deg, 70 * 16)
        painter.restore()
    elif idle_action == "wipe_keyboard" and not compact_perch:
        p_ia = max(0.0, min(1.0, float(frame.get("idle_action_progress", 0.5))))
        env_wk = math.sin(p_ia * math.pi)
        swp = math.sin(p_ia * math.pi * 2.5)
        for gi in (-1, 0, 1):
            u = 0.5 + max(-0.44, min(0.44, swp * 0.36 + gi * 0.18))
            gx, gy = _bilerp_quad(proj.desk_kb_quad, u, 0.45 + (gi % 2) * 0.16)
            tw = max(0.0, math.sin(t * 10.0 + gi * 2.1))
            draw_crystal_star(painter, proj.to_px_x(gx), proj.to_px_y(gy), (10.5 + tw * 6.0) * proj.sc, t * 3.0 + gi, (gi + 3) % 3, 0.94 * env_wk)
    elif idle_action == "music_bob":
        p_ia = max(0.0, min(1.0, float(frame.get("idle_action_progress", 0.5))))
        env_mb = math.sin(p_ia * math.pi)
        painter.save()
        painter.setFont(QFont("Microsoft YaHei UI", max(14, round(26.0 * proj.sc)), QFont.Weight.Bold))
        note_base = ((314.0, 224.0), (714.0, 182.0), (758.0, 266.0))
        for ni, g_str in enumerate(("♪", "♫", "♪")):
            u = (t * 0.65 + p_ia * 0.9 + 0.18 + ni * 0.28) % 1.0
            na = round(math.sin(u * math.pi) * 248 * env_mb)
            nx = proj.to_px_x(note_base[ni][0] + math.sin(t * 4.5 + ni * 1.7) * 10.0)
            ny = proj.to_px_y(note_base[ni][1] - u * 44.0)
            painter.setPen(QColor(236, 72, 153, na) if ni == 1 else (QColor(2, 132, 199, na) if ni == 0 else QColor(124, 58, 237, na)))
            painter.drawText(QRectF(nx - 24.0 * proj.sc, ny - 24.0 * proj.sc, 48.0 * proj.sc, 48.0 * proj.sc), Qt.AlignmentFlag.AlignCenter, g_str)
        painter.restore()
    elif idle_action == "desk_doze":
        p_ia = max(0.0, min(1.0, float(frame.get("idle_action_progress", 0.5))))
        env_dz = math.sin(p_ia * math.pi)
        painter.save()
        painter.setBrush(Qt.BrushStyle.NoBrush)
        for zi, (bx, by, zrad) in enumerate(((696.0, 212.0, 26.0), (738.0, 160.0, 21.0), (774.0, 114.0, 16.5))):
            u = (t * 0.55 + p_ia * 0.85 + 0.18 + zi * 0.26) % 1.0
            za = math.sin(u * math.pi) * 0.98 * env_dz
            if za <= 0.03:
                continue
            zx = proj.to_px_x(bx + math.sin(t * 2.1 + zi * 1.4) * 5.0)
            zy = proj.to_px_y(by - u * 26.0)
            zs = zrad * proj.sc
            zpath = QPainterPath()
            zpath.moveTo(zx - zs * 0.45, zy - zs * 0.48)
            zpath.lineTo(zx + zs * 0.48, zy - zs * 0.48)
            zpath.lineTo(zx - zs * 0.48, zy + zs * 0.48)
            zpath.lineTo(zx + zs * 0.50, zy + zs * 0.48)
            painter.setPen(QPen(QColor(255, 255, 255, round(za * 240)), max(3.0, zs * 0.38), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
            painter.drawPath(zpath)
            fg_col = QColor(79, 70, 229, round(za * 248)) if zi == 0 else QColor(124, 58, 237, round(za * 248))
            painter.setPen(QPen(fg_col, max(1.6, zs * 0.22), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
            painter.drawPath(zpath)
        painter.restore()
    elif pose_clear and idle_action == "double_blink_daze":
        p_ia = max(0.0, min(1.0, float(frame.get("idle_action_progress", 0.5))))
        env_db = math.sin(p_ia * math.pi)
        cx_db = proj.neck_anchor[0]
        cy_db = _pt_tuple(proj.geom.get("starRingCenter"), (cx_db, 108.0))[1] + 28.0
        for ni in range(3):
            ang_d = t * 1.8 + (ni * math.pi * 2.0) / 3.0
            draw_crystal_star(painter, proj.to_px_x(cx_db + math.cos(ang_d) * 154.0), proj.to_px_y(cy_db + math.sin(ang_d) * 28.0), (12.0 + ni * 1.8) * proj.sc, t * 2.0 + ni, ni % 3, 0.95 * env_db)
    if float(frame.get("claw_slash_progress", -1.0)) >= 0.0:
        _draw_claw_swipe_arc(painter, proj, arm_joints=resolved_joints)
    if str(frame.get("bug_phase") or "none") != "none":
        _draw_bug_swat_fx(painter, proj, kb_drop)
    if str(frame.get("fish_phase") or "none") != "none":
        _draw_starlight_fish_feast(painter, proj, t)

    _draw_scene_ambiance(painter, proj, scene_mode, t)
    _paint_stage_sparkles(painter, proj, t)
    if str(frame.get("goodnight_phase") or "none") in ("recap", "lantern_wave", "fade_out"):
        _draw_goodnight_ritual(painter, proj)
    painter.restore()


def paint_stage_with_bottom_fade(
    painter: QPainter,
    stage_rect: QRectF,
    draw_fn: Any,
    *,
    enabled: bool = False,
) -> None:
    """Render stage and softly feather the bottom 16% to transparent for cropped framings."""
    if not enabled or stage_rect.width() <= 1.0 or stage_rect.height() <= 1.0:
        draw_fn(painter, stage_rect)
        return
    dpr = 1.0
    try:
        dev = painter.device()
        if dev is not None and hasattr(dev, "devicePixelRatioF"):
            dpr = max(1.0, float(dev.devicePixelRatioF()))
    except Exception as exc:
        log_rate_limited(_LOG, "bottom_fade_dpr", logging.DEBUG, "devicePixelRatioF fallback to 1.0: %s", exc)
        dpr = 1.0
    iw = max(2, round(stage_rect.width() * dpr))
    ih = max(2, round(stage_rect.height() * dpr))
    buf_key = (iw, ih, round(dpr, 3))
    img = _BOTTOM_FADE_SCRATCH.get(buf_key)
    if img is None or img.isNull():
        if len(_BOTTOM_FADE_SCRATCH) >= 4:
            _BOTTOM_FADE_SCRATCH.clear()
        img = QImage(iw, ih, QImage.Format.Format_ARGB32_Premultiplied)
        img.setDevicePixelRatio(dpr)
        _BOTTOM_FADE_SCRATCH[buf_key] = img
    img.fill(Qt.GlobalColor.transparent)
    ip = QPainter(img)
    ip.setRenderHint(QPainter.RenderHint.Antialiasing, True)
    ip.setRenderHint(QPainter.RenderHint.TextAntialiasing, True)
    ip.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)
    local_rect = QRectF(0.0, 0.0, stage_rect.width(), stage_rect.height())
    draw_fn(ip, local_rect)
    ip.setCompositionMode(QPainter.CompositionMode.CompositionMode_DestinationIn)
    fade = QLinearGradient(0.0, stage_rect.height() * 0.84, 0.0, stage_rect.height())
    fade.setColorAt(0.0, QColor(0, 0, 0, 255))
    fade.setColorAt(1.0, QColor(0, 0, 0, 0))
    ip.fillRect(local_rect, fade)
    ip.end()
    painter.drawImage(stage_rect.topLeft(), img)


def paint_hud_and_bubbles(
    painter: QPainter,
    window: Any,
    m: dict[str, int],
    stage_rect: QRectF,
    frame: dict[str, Any],
    *,
    compact_perch: bool,
    show_key_heatmap: bool = False,
    key_counts: dict[str, int] | None = None,
) -> tuple[QRectF, QRectF]:
    """Paint whisper pill, floating key bubbles, task bubble, and lower HUD ticker/deck."""
    sc = window.scale_factor
    lang = str(frame.get("language") or "zh")
    if frame.get("whisper_active") and frame.get("whisper_text"):
        paint_whisper_pill(
            painter, stage_rect, str(frame["whisper_text"]), str(frame.get("whisper_kind", "normal")),
            bubble_visible=window.bubble_visible, scale_factor=sc,
        )
    if not compact_perch and window.key_hud_mode == "bubble" and window.show_key_bubbles:
        paint_key_bubbles(painter, stage_rect, frame, key_bubbles=window.sim.key_bubbles, scale_factor=sc)

    pin_rect, close_rect = window._bubble_pin_rect, window._bubble_close_rect
    if window.bubble_visible and window.bubble_event is not None:
        pin_rect, close_rect = paint_task_bubble(
            painter, QRectF(6, 4, m["w"] - 12, m["bubble_h"] - 10), window.bubble_event,
            bubble_pinned=window.bubble_pinned, bubble_shown_at=window.bubble_shown_at,
            bubble_duration_sec=window.bubble_duration_sec, scale_factor=sc, lang=lang,
        )
    if not compact_perch:
        if window.key_hud_mode == "desk":
            paint_desk_ticker_pill(
                painter, QRectF(10 * sc, m["hud_y"] + 3 * sc, m["w"] - 20 * sc, m["hud_h"] - 5 * sc),
                frame, sim=window.sim, locked=window.locked, scale_factor=sc,
            )
        elif window.key_hud_mode in ("full", "compact"):
            paint_key_hud(
                painter, QRectF(4, m["hud_y"], m["w"] - 8, m["hud_h"] - 2),
                frame, sim=window.sim, locked=window.locked, scale_factor=sc, compact=(window.key_hud_mode == "compact"),
                show_key_heatmap=show_key_heatmap, key_counts=key_counts,
            )
    owner_payload = getattr(window, "_owner_style_payload", None)
    listener_rect = QRectF()
    usage_rect = QRectF()
    speed_rect = QRectF()
    window._agent_badge_rect = paint_agent_status_and_quota(
        painter, stage_rect,
        agent_state=getattr(window, "_agent_state", None),
        quota_snapshot=getattr(window, "_quota_snapshot", None),
        bubble_event=window.bubble_event,
        last_run_usage=getattr(window, "_last_run_usage", None),
        scale_factor=sc, lang=lang, t=float(frame.get("t", 0.0)),
        cpm=int(frame.get("cpm") if frame.get("cpm") is not None else 0),
        wpm=int(frame.get("wpm") if frame.get("wpm") is not None else 0),
        speed_unit=str(frame.get("speed_unit") or getattr(window, "speed_unit", "wpm")),
        owner_style=owner_payload,
        bubble_visible=bool(window.bubble_visible),
        out_listener_rect=listener_rect,
        out_usage_rect=usage_rect,
        out_speed_rect=speed_rect,
    )
    window._listener_badge_rect = listener_rect
    window._usage_pill_rect = usage_rect
    window._speed_pill_rect = speed_rect
    return pin_rect, close_rect
