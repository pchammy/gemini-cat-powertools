"""HUD bubbles, capsule, key HUD, status/quota, and settings popups extracted from pet_overlays.py."""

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
    resolve_companion_rank,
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

from pet_overlays_stage import (_draw_starry_card, _heatmap_color, _make_starry_gradient)


def paint_whisper_pill(
    painter: QPainter,
    stage_rect: QRectF,
    text: str,
    kind: str,
    *,
    bubble_visible: bool,
    scale_factor: float,
) -> None:
    """Paint translucent light-starry whisper pill above or at top of stage."""
    sc = scale_factor
    painter.save()
    painter.setFont(QFont("Microsoft YaHei UI", max(8, round(8.5 * sc)), QFont.Weight.DemiBold))
    fm = painter.fontMetrics()
    tw = min(stage_rect.width() - 16, fm.horizontalAdvance(text) + round(20 * sc))
    th = round(23 * sc)
    px = stage_rect.left() + round(8 * sc)
    if not bubble_visible and stage_rect.top() >= 68 * sc:
        py = 49.0 * sc
    elif not bubble_visible and stage_rect.top() >= th + 4 * sc:
        py = stage_rect.top() - th - 2.0 * sc
    else:
        py = stage_rect.top() + round(4 * sc)
    pill_rect = QRectF(px, py, tw, th)
    _draw_starry_card(painter, pill_rect, th * 0.5, kind=kind, border_width=1.2)
    painter.setPen(LS_INK)
    painter.drawText(pill_rect, Qt.AlignmentFlag.AlignCenter, fm.elidedText(text, Qt.TextElideMode.ElideRight, round(tw - 14 * sc)))
    painter.restore()


def paint_key_bubbles(
    painter: QPainter,
    stage_rect: QRectF,
    frame: dict[str, Any],
    *,
    key_bubbles: list[Any],
    scale_factor: float,
) -> None:
    """Paint floating light-starry key badges in bubble HUD mode."""
    t = float(frame["t"])
    sc = scale_factor
    painter.save()
    painter.setFont(QFont("Consolas", max(8, round(9.5 * sc)), QFont.Weight.Bold))
    for idx, b in enumerate(key_bubbles):
        p = max(0.0, min(1.0, (t - b.start_t) / b.dur))
        alpha = 1.0 - p * p
        cx = stage_rect.left() + b.x_norm * stage_rect.width() + (idx % 2) * 8.0 * sc
        cy = stage_rect.top() + b.y_norm * stage_rect.height() - p * 26.0 * sc
        bw = max(24.0 * sc, painter.fontMetrics().horizontalAdvance(b.label) + 12.0 * sc)
        bh = 20.0 * sc
        r = QRectF(cx - bw * 0.5, cy - bh * 0.5, bw, bh)

        b_col = QColor(244, 114, 182, round(235 * alpha)) if b.side == "right" else QColor(147, 197, 253, round(235 * alpha)) if b.side == "space" else QColor(196, 181, 253, round(235 * alpha))
        t_col = QColor(190, 24, 93, round(250 * alpha)) if b.side == "right" else QColor(29, 78, 216, round(250 * alpha)) if b.side == "space" else QColor(30, 27, 75, round(250 * alpha))
        painter.setOpacity(painter.opacity() * max(0.0, min(1.0, alpha)))
        painter.setBrush(_make_starry_gradient(r))
        painter.setPen(QPen(b_col, 1.3))
        painter.drawRoundedRect(r, 7.0 * sc, 7.0 * sc)
        painter.setPen(t_col)
        painter.drawText(r, Qt.AlignmentFlag.AlignCenter, b.label)
    painter.restore()


def paint_task_bubble(
    painter: QPainter,
    rect: QRectF,
    event: dict[str, Any],
    *,
    bubble_pinned: bool,
    bubble_shown_at: float,
    bubble_duration_sec: float,
    scale_factor: float,
    lang: str = "zh",
) -> tuple[QRectF, QRectF]:
    """Paint light-starry task completion bubble and return clickable (pin_rect, close_rect)."""
    is_en = str(lang or "zh") == "en"
    sc = scale_factor
    painter.save()

    card = QRectF(rect.left(), rect.top(), rect.width(), rect.height() - 7.0 * sc)
    border_col = _draw_starry_card(painter, card, 13.0 * sc, kind="normal", border_width=1.35)

    tail_cx = card.left() + card.width() * 0.56
    tail = QPainterPath(QPointF(tail_cx - 6 * sc, card.bottom() - 0.5))
    tail.lineTo(QPointF(tail_cx, card.bottom() + 6.5 * sc))
    tail.lineTo(QPointF(tail_cx + 6 * sc, card.bottom() - 0.5))
    tail.closeSubpath()
    painter.fillPath(tail, QColor(245, 243, 255, 246))
    painter.setPen(QPen(border_col, 1.1))
    painter.drawLine(QPointF(tail_cx - 6 * sc, card.bottom()), QPointF(tail_cx, card.bottom() + 6.5 * sc))
    painter.drawLine(QPointF(tail_cx, card.bottom() + 6.5 * sc), QPointF(tail_cx + 6 * sc, card.bottom()))

    compact_w = rect.width() < 260.0 * sc
    pad_x = (8.0 if compact_w else 9.0) * sc
    pad_y = (5.5 if compact_w else 7.0) * sc
    inner = card.adjusted(pad_x, pad_y, -pad_x, -pad_y)

    head_h = (17.0 if compact_w else 20.0) * sc
    painter.setFont(QFont("Microsoft YaHei UI", max(8, round((8.4 if compact_w else 9.2) * sc)), QFont.Weight.Bold))
    painter.setPen(LS_INDIGO)
    title_w = (68.0 if is_en else (60.0 if compact_w else 72.0)) * sc
    painter.drawText(QRectF(inner.left(), inner.top(), title_w, head_h), Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft, "✦ Task Done" if is_en else "✦ 任务完成")

    painter.setFont(QFont("Microsoft YaHei UI", max(8, round(8.0 * sc)), QFont.Weight.DemiBold))
    close_w = (16.0 if compact_w else 18.0) * sc
    pin_w = (34.0 if (is_en or not compact_w) else 30.0) * sc
    btn_h = (15.5 if compact_w else 17.0) * sc
    close_rect = QRectF(inner.right() - close_w, inner.top() + 1 * sc, close_w, btn_h)
    pin_rect = QRectF(close_rect.left() - 4 * sc - pin_w, inner.top() + 1 * sc, pin_w, btn_h)

    painter.setBrush(QColor(79, 70, 229) if bubble_pinned else QColor(238, 242, 255))
    painter.setPen(QPen(QColor(79, 70, 229) if bubble_pinned else QColor(196, 181, 253), 1.0))
    painter.drawRoundedRect(pin_rect, 5 * sc, 5 * sc)
    painter.setPen(QColor(255, 255, 255) if bubble_pinned else LS_INDIGO)
    painter.drawText(pin_rect, Qt.AlignmentFlag.AlignCenter, ("Pinned" if bubble_pinned else "Pin") if is_en else ("已固" if bubble_pinned else "固定"))

    painter.setBrush(QColor(255, 255, 255, 230))
    painter.setPen(QPen(QColor(221, 214, 254), 1.0))
    painter.drawRoundedRect(close_rect, 5 * sc, 5 * sc)
    painter.setPen(LS_MUTED)
    painter.drawText(close_rect, Qt.AlignmentFlag.AlignCenter, "×")

    model_name = str(event.get("modelName") or "Gemini")
    painter.setFont(QFont("Microsoft YaHei UI", max(8, round(8.0 * sc))))
    fm_m = painter.fontMetrics()
    model_x = inner.left() + title_w + 2 * sc
    max_model_w = max(24.0 * sc, pin_rect.left() - model_x - 4 * sc)
    elided_model = fm_m.elidedText(model_name, Qt.TextElideMode.ElideRight, round(max_model_w - 8 * sc))
    pill_w = min(max_model_w, fm_m.horizontalAdvance(elided_model) + 10 * sc)
    model_rect = QRectF(model_x, inner.top() + 1 * sc, pill_w, btn_h)
    painter.setBrush(QColor(238, 242, 255))
    painter.setPen(QPen(QColor(196, 181, 253), 1.0))
    painter.drawRoundedRect(model_rect, 8 * sc, 8 * sc)
    painter.setPen(LS_TITLE)
    painter.drawText(model_rect, Qt.AlignmentFlag.AlignCenter, elided_model)

    sub_y = inner.top() + head_h + 1.5 * sc
    sub_h = (13.0 if compact_w else 15.0) * sc
    mood = pick_cost_mood(event.get("totalCostUsd") or 0.0)
    subj = str(event.get("taskTitle") or "").strip() or ("Completed a coding turn" if is_en else "完成一轮对话任务")
    painter.setFont(QFont("Microsoft YaHei UI", max(8, round((7.8 if compact_w else 8.2) * sc))))
    fm_s = painter.fontMetrics()
    mood_w = fm_s.horizontalAdvance(mood) + 6 * sc
    subj_w = max(36.0, inner.width() - mood_w - 4 * sc)
    painter.setPen(LS_MUTED)
    painter.drawText(QRectF(inner.left(), sub_y, subj_w, sub_h), Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft, fm_s.elidedText(subj, Qt.TextElideMode.ElideRight, round(subj_w)))
    painter.setPen(LS_PINK)
    painter.drawText(QRectF(inner.right() - mood_w, sub_y, mood_w, sub_h), Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignRight, mood)

    grid_y = sub_y + sub_h + (4.0 if compact_w else 6.0) * sc
    grid_h = max(36.0 * sc, inner.bottom() - grid_y - 5.5 * sc)
    gap = (4.0 if compact_w else 5.0) * sc
    col_w = (inner.width() - gap * 2) / 3.0

    total_tok = compute_event_total_tokens(event)
    in_tok = format_compact_tokens(event.get("inputTokens") or 0)
    out_tok = format_compact_tokens(event.get("outputTokens") or 0)
    is_fallback_price = str(event.get("pricingSource") or "") == "fallback_default"
    cost_val = f"~{format_usd(event.get('totalCostUsd') or 0.0)}"
    cost_sub = (
        ("Default est." if is_en else "默认价估算")
        if is_fallback_price
        else ("Preset est." if is_en else "预设估算·非账单")
    )
    metrics = (
        ("Tokens" if is_en else "Token", format_compact_tokens(total_tok), f"In {in_tok} / Out {out_tok}" if is_en else f"入 {in_tok} / 出 {out_tok}", False),
        ("Time" if is_en else "耗时", format_duration_ms(event.get("durationMs") or 0.0).replace(" ", "\u00a0"), "Duration" if is_en else "本轮用时", False),
        ("Cost" if is_en else "花费", cost_val, cost_sub, True),
    )
    for i, (lbl, val, sub, is_usd) in enumerate(metrics):
        mr = QRectF(inner.left() + i * (col_w + gap), grid_y, col_w, grid_h)
        if is_usd:
            painter.setBrush(QColor(255, 251, 235, 236))
            painter.setPen(QPen(QColor(251, 191, 36, 175), 1.0))
        else:
            painter.setBrush(QColor(255, 255, 255, 224))
            painter.setPen(QPen(QColor(221, 214, 254), 1.0))
        painter.drawRoundedRect(mr, 8 * sc, 8 * sc)

        compact_card = grid_h < 45.0 * sc
        lbl_y = mr.top() + (1.5 if compact_card else 2.5) * sc
        val_y = mr.top() + (10.0 if compact_card else 13.0) * sc
        sub_off = (11.0 if compact_card else 13.0) * sc
        painter.setFont(QFont("Microsoft YaHei UI", max(8, round((7.8 if compact_card else (8.0 if compact_w else 8.2)) * sc))))
        painter.setPen(LS_MUTED)
        painter.drawText(QRectF(mr.left() + 5 * sc, lbl_y, mr.width() - 8 * sc, 11 * sc), Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, lbl)
        painter.setFont(QFont("Consolas", max(8, round((8.5 if compact_card else (9.2 if compact_w else 10.5)) * sc)), QFont.Weight.Bold))
        painter.setPen(LS_GOLD_INK if is_usd else LS_INK)
        painter.drawText(QRectF(mr.left() + 5 * sc, val_y, mr.width() - 8 * sc, 15 * sc), Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, val)
        painter.setFont(QFont("Microsoft YaHei UI", max(7, round((7.2 if compact_card else (7.4 if compact_w else 7.8)) * sc))))
        painter.setPen(LS_MUTED)
        painter.drawText(QRectF(mr.left() + 5 * sc, mr.bottom() - sub_off, mr.width() - 8 * sc, 11 * sc), Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, painter.fontMetrics().elidedText(sub, Qt.TextElideMode.ElideRight, round(mr.width() - 8 * sc)))

    track = QRectF(inner.left(), inner.bottom() - 3 * sc, inner.width(), 2.5 * sc)
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(QColor(221, 214, 254, 140))
    painter.drawRoundedRect(track, 1.5, 1.5)
    frac = 1.0 if bubble_pinned else max(0.0, min(1.0, 1.0 - max(0.0, time.monotonic() - bubble_shown_at) / max(0.1, bubble_duration_sec)))
    if frac > 0.01:
        fill = QRectF(track.left(), track.top(), track.width() * frac, track.height())
        fg = QLinearGradient(fill.topLeft(), fill.topRight())
        fg.setColorAt(0.0, QColor(99, 102, 241))
        fg.setColorAt(0.55, QColor(56, 189, 248))
        fg.setColorAt(1.0, QColor(244, 114, 182))
        painter.setBrush(fg)
        painter.drawRoundedRect(fill, 1.5, 1.5)

    painter.restore()
    return pin_rect, close_rect


def paint_micro_bubble(painter: QPainter, rect: QRectF, event: dict[str, Any], *, scale_factor: float) -> None:
    """Paint compact light-starry summary pill above capsule mode."""
    sc = scale_factor
    painter.save()
    total_tok = format_compact_tokens(compute_event_total_tokens(event))
    usd_str = f"~{format_usd(event.get('totalCostUsd') or 0.0)}"
    dur_str = format_duration_ms(event.get("durationMs") or 0.0).replace(" ", "\u00a0")
    pill = QRectF(rect.left(), rect.top() + 4 * sc, rect.width(), 26 * sc)
    _draw_starry_card(painter, pill, 11 * sc, kind="normal", border_width=1.2)
    painter.setFont(QFont("Consolas", max(8, round(8.5 * sc)), QFont.Weight.Bold))
    painter.setPen(LS_INK)
    painter.drawText(pill, Qt.AlignmentFlag.AlignCenter, f"✦ {usd_str} · {total_tok} tok · {dur_str}")
    painter.restore()


def paint_capsule(
    painter: QPainter,
    rect: QRectF,
    *,
    bubble_event: dict[str, Any] | None,
    locked: bool,
    scale_factor: float,
    lang: str = "zh",
) -> None:
    """Paint light-starry floating capsule pill."""
    is_en = str(lang or "zh") == "en"
    sc = scale_factor
    painter.save()
    _draw_starry_card(painter, rect, rect.height() * 0.5, kind="normal", border_width=1.3)

    dot_r = 7.0 * sc
    dot_rect = QRectF(rect.left() + 10 * sc, rect.center().y() - dot_r * 0.5, dot_r, dot_r)
    dot_grad = QLinearGradient(dot_rect.topLeft(), dot_rect.bottomRight())
    dot_grad.setColorAt(0.0, QColor(96, 165, 250))
    dot_grad.setColorAt(1.0, QColor(244, 114, 182))
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(dot_grad)
    painter.drawEllipse(dot_rect)

    painter.setFont(QFont("Microsoft YaHei UI", max(8, round(9 * sc)), QFont.Weight.DemiBold))
    name_text = "✦ Gemini Cat" if is_en else "✦ Gemini 娘"
    name_w = painter.fontMetrics().horizontalAdvance(name_text) + 4 * sc
    name_rect = QRectF(dot_rect.right() + 6 * sc, rect.top(), name_w, rect.height())
    painter.setPen(LS_INK)
    painter.drawText(name_rect, Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft, name_text)

    act_rect = QRectF(rect.right() - 40 * sc, rect.center().y() - 9 * sc, 32 * sc, 18 * sc)
    usd_txt = f"~{format_usd(bubble_event.get('totalCostUsd'))}" if bubble_event else ("Idle" if is_en else "待命中")
    usd_left = name_rect.right() + 4 * sc
    usd_w = max(44.0 * sc, act_rect.left() - usd_left - 6 * sc)
    painter.setFont(QFont("Consolas", max(8, round(9 * sc)), QFont.Weight.Bold))
    painter.setPen(LS_GOLD_INK)
    painter.drawText(QRectF(usd_left, rect.top(), usd_w, rect.height()), Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft, usd_txt)

    painter.setBrush(QColor(238, 242, 255))
    painter.setPen(QPen(QColor(196, 181, 253), 1.0))
    painter.drawRoundedRect(act_rect, 9 * sc, 9 * sc)
    painter.setFont(QFont("Microsoft YaHei UI", max(8, round(8.0 * sc))))
    painter.setPen(LS_INDIGO)
    painter.drawText(act_rect, Qt.AlignmentFlag.AlignCenter, ("Lock" if locked else "Open") if is_en else ("锁定" if locked else "展开"))
    painter.restore()


def paint_desk_ticker_pill(
    painter: QPainter,
    rect: QRectF,
    frame: dict[str, Any],
    *,
    sim: Any,
    locked: bool,
    scale_factor: float,
) -> None:
    """Paint slim light-starry combo & recent-typed ticker tucked under desk."""
    sc = scale_factor
    is_en = str(frame.get("language") or "zh") == "en"
    painter.save()
    pill_h = min(rect.height(), 25.0 * sc)
    pill = QRectF(rect.left(), rect.center().y() - pill_h * 0.5, rect.width(), pill_h)
    _draw_starry_card(painter, pill, pill_h * 0.5, kind="normal", border_width=1.2)

    pad_x = 6.0 * sc
    inner = pill.adjusted(pad_x, 2.0 * sc, -pad_x, -2.0 * sc)
    combo_text = format_combo_label(sim.extended_pressed_codes)
    if is_en and combo_text in ("待机", "等待按键"):
        combo_text = "Keys"
    if len(combo_text) > 15:
        combo_text = combo_text.replace("Space", "␣")
    is_active = len(sim.extended_pressed_codes) > 0
    painter.setFont(QFont("Microsoft YaHei UI", max(8, round(8.0 * sc)), QFont.Weight.Bold))
    fm = painter.fontMetrics()
    combo_w = min(inner.width() * 0.48, max(50.0 * sc, fm.horizontalAdvance(combo_text) + 12 * sc))
    combo_r = QRectF(inner.left(), inner.top(), combo_w, inner.height())
    if is_active:
        cgrad = QLinearGradient(combo_r.topLeft(), combo_r.bottomRight())
        cgrad.setColorAt(0.0, QColor(79, 70, 229))
        cgrad.setColorAt(1.0, QColor(236, 72, 153))
        painter.setBrush(cgrad)
        painter.setPen(Qt.PenStyle.NoPen)
    else:
        painter.setBrush(QColor(238, 242, 255))
        painter.setPen(QPen(QColor(196, 181, 253), 0.9))
    painter.drawRoundedRect(combo_r, combo_r.height() * 0.5, combo_r.height() * 0.5)
    painter.setPen(QColor(255, 255, 255) if is_active else LS_MUTED)
    painter.drawText(combo_r, Qt.AlignmentFlag.AlignCenter, fm.elidedText(combo_text, Qt.TextElideMode.ElideRight, round(combo_w - 6 * sc)))

    scene_badge = {"academic": "学", "turbo": "冲", "night": "夜", "comfort": "茶"}.get(str(frame.get("scene_mode") or "casual"), "✦")
    if is_en:
        scene_badge = {"academic": "A", "turbo": "T", "night": "N", "comfort": "C"}.get(str(frame.get("scene_mode") or "casual"), "✦")
    unit_lbl = " hits" if is_en else "击"
    right_txt = f"{scene_badge}·{sim.total_presses}{unit_lbl}" + (" 🔒" if locked else "")
    painter.setFont(QFont("Microsoft YaHei UI", max(8, round(8.0 * sc)), QFont.Weight.DemiBold))
    right_w = min(inner.width() * 0.30, painter.fontMetrics().horizontalAdvance(right_txt) + 10 * sc)
    right_r = QRectF(inner.right() - right_w, inner.top(), right_w, inner.height())
    painter.setPen(LS_INDIGO)
    painter.drawText(right_r, Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignRight, right_txt)

    center_txt = "Local key counts" if is_en else "仅本地键位计数"
    center_r = QRectF(combo_r.right() + 6 * sc, inner.top(), max(0.0, right_r.left() - combo_r.right() - 10 * sc), inner.height())
    painter.setFont(QFont("Microsoft YaHei UI", max(8, round(8.2 * sc))))
    painter.setPen(LS_MUTED)
    if painter.fontMetrics().horizontalAdvance(center_txt) <= center_r.width() + 2.0:
        painter.drawText(center_r, Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft, painter.fontMetrics().elidedText(center_txt, Qt.TextElideMode.ElideRight, round(center_r.width())))
    painter.restore()


def paint_key_hud(
    painter: QPainter,
    rect: QRectF,
    frame: dict[str, Any],
    *,
    sim: Any,
    locked: bool,
    scale_factor: float,
    compact: bool,
    show_key_heatmap: bool = False,
    key_counts: dict[str, int] | None = None,
) -> None:
    """Paint light-starry 21-key or compact 2-row keyboard HUD."""
    sc = scale_factor
    t = float(frame["t"])
    is_en = str(frame.get("language") or "zh") == "en"
    hm_max = 0
    hm_counts: dict[str, int] = {}
    if show_key_heatmap:
        for row in KEY_ROWS:
            for k in row:
                c = int((key_counts or {}).get(k["code"], 0)) + int(sim.hit_counts.get(k["code"], 0))
                if c > 0:
                    hm_counts[k["code"]] = c
                    if c > hm_max:
                        hm_max = c
    painter.save()
    _draw_starry_card(painter, rect, 13.0 * sc, kind="normal", border_width=1.3)

    pad_x = 8.0 * sc
    pad_y = (6.0 if compact else 7.0) * sc
    inner = rect.adjusted(pad_x, pad_y, -pad_x, -(pad_y + 2.0 * sc))

    head_h = 20.0 * sc
    combo_text = format_combo_label(sim.pressed_codes)
    if is_en and combo_text in ("待机", "等待按键"):
        combo_text = "Idle"
    is_active = len(sim.pressed_codes) > 0
    painter.setFont(QFont("Microsoft YaHei UI", max(7, round(8.0 * sc)), QFont.Weight.Bold))
    combo_w = min(inner.width() * 0.38, max(44.0 * sc, painter.fontMetrics().horizontalAdvance(combo_text) + 12 * sc))
    combo_rect = QRectF(inner.left(), inner.top(), combo_w, head_h)
    if is_active:
        cgrad = QLinearGradient(combo_rect.topLeft(), combo_rect.bottomRight())
        cgrad.setColorAt(0.0, QColor(79, 70, 229))
        cgrad.setColorAt(1.0, QColor(56, 189, 248))
        painter.setBrush(cgrad)
        painter.setPen(Qt.PenStyle.NoPen)
    else:
        painter.setBrush(QColor(238, 242, 255))
        painter.setPen(QPen(QColor(196, 181, 253), 1.0))
    painter.drawRoundedRect(combo_rect, head_h * 0.5, head_h * 0.5)
    painter.setPen(QColor(255, 255, 255) if is_active else LS_MUTED)
    painter.drawText(combo_rect, Qt.AlignmentFlag.AlignCenter, painter.fontMetrics().elidedText(combo_text, Qt.TextElideMode.ElideRight, round(combo_w - 6 * sc)))

    chip_text = ("Locked · Pass" if locked else "Drag · Listen") if is_en else ("已锁定 · 穿透" if locked else "可拖拽 · 监听")
    chip_w = min(78.0 * sc, inner.width() * 0.34)
    chip_rect = QRectF(inner.right() - chip_w, inner.top() + 1 * sc, chip_w, head_h - 2 * sc)

    painter.setFont(QFont("Consolas", max(7, round(8.0 * sc))))
    painter.setPen(LS_MUTED)
    hits_lbl = f"{sim.total_presses} hits" if is_en else f"{sim.total_presses} 击"
    hits_w = max(18.0 * sc, chip_rect.left() - combo_rect.right() - 8 * sc)
    painter.drawText(QRectF(combo_rect.right() + 5 * sc, inner.top(), hits_w, head_h), Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft, painter.fontMetrics().elidedText(hits_lbl, Qt.TextElideMode.ElideRight, round(hits_w)))
    if locked:
        painter.setBrush(QColor(253, 242, 248))
        painter.setPen(QPen(QColor(244, 114, 182), 1.0))
        chip_fg = LS_PINK
    else:
        painter.setBrush(QColor(238, 242, 255))
        painter.setPen(QPen(QColor(196, 181, 253), 1.0))
        chip_fg = LS_INDIGO
    painter.drawRoundedRect(chip_rect, chip_rect.height() * 0.5, chip_rect.height() * 0.5)
    painter.setFont(QFont("Microsoft YaHei UI", max(7, round(7.5 * sc)), QFont.Weight.DemiBold))
    painter.setPen(chip_fg)
    painter.drawText(chip_rect, Qt.AlignmentFlag.AlignCenter, chip_text)

    trail_h = (13.0 if compact else 20.0) * sc
    trail_rect = QRectF(inner.left(), inner.top() + head_h + 4 * sc, inner.width(), trail_h)
    painter.setBrush(QColor(241, 245, 249, 215))
    painter.setPen(QPen(QColor(221, 214, 254), 1.0))
    painter.drawRoundedRect(trail_rect, 6 * sc, 6 * sc)

    window_sec = 1.4
    painter.save()
    clip_path = QPainterPath()
    clip_path.addRoundedRect(trail_rect.adjusted(1, 1, -1, -1), 5 * sc, 5 * sc)
    painter.setClipPath(clip_path)
    for tr in sim.trails:
        end_t = tr.end_t if tr.end_t is not None else t
        x1 = trail_rect.right() - (t - end_t) / window_sec * trail_rect.width()
        x0 = trail_rect.right() - (t - tr.start_t) / window_sec * trail_rect.width()
        cx0, cx1 = max(trail_rect.left() + 1, x0), min(trail_rect.right() - 1, x1)
        bw = cx1 - cx0
        if bw < 2:
            continue
        lane_h = trail_rect.height() * (0.28 if tr.side == "space" else 0.34)
        ly = (
            trail_rect.top() + 2 * sc
            if tr.side == "left"
            else trail_rect.bottom() - lane_h - 2 * sc
            if tr.side == "right"
            else trail_rect.center().y() - lane_h * 0.5
        )
        br = QRectF(cx0, ly, bw, lane_h)
        tgrad = QLinearGradient(br.topLeft(), br.topRight())
        if tr.side == "right":
            tgrad.setColorAt(0.0, QColor(244, 114, 182, 225))
            tgrad.setColorAt(1.0, QColor(192, 132, 252, 240))
        elif tr.side == "space":
            tgrad.setColorAt(0.0, QColor(167, 139, 250, 220))
            tgrad.setColorAt(1.0, QColor(56, 189, 248, 240))
        else:
            tgrad.setColorAt(0.0, QColor(79, 70, 229, 220))
            tgrad.setColorAt(1.0, QColor(129, 140, 248, 245))
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(tgrad)
        painter.drawRoundedRect(br, lane_h * 0.5, lane_h * 0.5)
    painter.restore()

    rows = [KEY_ROWS[1], KEY_ROWS[3]] if compact else KEY_ROWS
    grid_top = trail_rect.bottom() + 5 * sc
    grid_h = max(20.0, inner.bottom() - grid_top)
    row_gap, col_gap = 4.0 * sc, 4.0 * sc
    row_h = (grid_h - row_gap * (len(rows) - 1)) / len(rows)

    for r_idx, row in enumerate(rows):
        ry = grid_top + r_idx * (row_h + row_gap)
        total_span = sum(float(k["span"]) for k in row)
        usable_w = inner.width() - col_gap * (len(row) - 1)
        cur_x = inner.left()
        for k in row:
            kw = usable_w * (float(k["span"]) / total_span)
            kr = QRectF(cur_x, ry, kw, row_h)
            cur_x += kw + col_gap

            pressed = k["code"] in sim.pressed_codes
            if not pressed:
                painter.setPen(Qt.PenStyle.NoPen)
                painter.setBrush(QColor(221, 214, 254))
                painter.drawRoundedRect(kr.adjusted(0, 1.5 * sc, 0, 1.5 * sc), 6 * sc, 6 * sc)
                if show_key_heatmap and hm_counts.get(k["code"], 0) > 0:
                    painter.setBrush(_heatmap_color(hm_counts[k["code"]], hm_max))
                else:
                    painter.setBrush(QColor(255, 255, 255, 240))
                painter.setPen(QPen(QColor(196, 181, 253), 1.0))
                cap_draw = kr
            else:
                cap_draw = kr.adjusted(0, 1.2 * sc, 0, 1.2 * sc)
                kgrad = QLinearGradient(cap_draw.topLeft(), cap_draw.bottomRight())
                if k["side"] == "right":
                    kgrad.setColorAt(0.0, QColor(236, 72, 153))
                    kgrad.setColorAt(1.0, QColor(219, 39, 119))
                elif k["side"] == "space":
                    kgrad.setColorAt(0.0, QColor(99, 102, 241))
                    kgrad.setColorAt(0.55, QColor(56, 189, 248))
                    kgrad.setColorAt(1.0, QColor(244, 114, 182))
                else:
                    kgrad.setColorAt(0.0, QColor(79, 70, 229))
                    kgrad.setColorAt(1.0, QColor(99, 102, 241))
                painter.setBrush(kgrad)
                painter.setPen(QPen(QColor(255, 255, 255, 200), 1.0))
            painter.drawRoundedRect(cap_draw, 6 * sc, 6 * sc)

            painter.setFont(QFont("Microsoft YaHei UI", max(7, round(8.5 * sc)), QFont.Weight.DemiBold))
            painter.setPen(QColor(255, 255, 255) if pressed else LS_INK)
            painter.drawText(cap_draw, Qt.AlignmentFlag.AlignCenter, k["label"])

            cnt = sim.hit_counts.get(k["code"], 0)
            if cnt > 0:
                painter.setFont(QFont("Consolas", max(6, round(6.5 * sc))))
                painter.setPen(QColor(255, 255, 255, 215) if pressed else QColor(100, 116, 139, 195))
                painter.drawText(cap_draw.adjusted(2 * sc, 1 * sc, -3 * sc, -1 * sc), Qt.AlignmentFlag.AlignTop | Qt.AlignmentFlag.AlignRight, str(cnt) if cnt < 1000 else "999+")
    painter.restore()


def build_layer_pixmaps_and_icon(
    atlas_path: Path, manifest: dict[str, Any]
) -> tuple[Path, QPixmap, dict[str, tuple[QPixmap, tuple[int, int, int, int]]], QIcon]:
    """Resolve atlas pixmap, slice layer sub-pixmaps for squeezed peek/overlays, and build tray icon."""
    resolved = atlas_path
    atlas = QPixmap(str(resolved))
    if atlas.isNull() and resolved.suffix.lower() == ".webp" and resolved.with_suffix(".png").exists():
        resolved = resolved.with_suffix(".png")
        atlas = QPixmap(str(resolved))
    layer_pixmaps: dict[str, tuple[QPixmap, tuple[int, int, int, int]]] = {}
    for name, meta in (manifest.get("layers") or {}).items():
        ax, ay, aw, ah = meta["atlas"]
        ox, oy, ow, oh = meta["orig"]
        layer_pixmaps[name] = (atlas.copy(ax, ay, aw, ah), (ox, oy, ow, oh))
    head_meta = (manifest.get("layers") or {}).get("head_base")
    if head_meta and not atlas.isNull():
        hx, hy, hw, hh = head_meta["atlas"]
        side = min(hw, hh)
        crop = atlas.copy(hx + (hw - side) // 2, hy, side, side).scaled(
            64, 64, Qt.AspectRatioMode.KeepAspectRatio, Qt.TransformationMode.SmoothTransformation
        )
        icon = QIcon(crop)
    else:
        icon = QIcon()
    return resolved, atlas, layer_pixmaps, icon


def _quota_arc_color(frac: float) -> QColor:
    warn = float(SHARED_RULES.get("quotaWarnFraction") or 0.2)
    crit = float(SHARED_RULES.get("quotaCriticalFraction") or 0.05)
    if frac <= crit:
        return QColor(225, 29, 72)
    if frac <= warn:
        return QColor(217, 119, 6)
    return QColor(14, 165, 233)


def paint_agent_status_and_quota(
    painter: QPainter,
    stage_rect: QRectF,
    *,
    agent_state: dict[str, Any] | None,
    quota_snapshot: dict[str, dict[str, Any]] | None,
    bubble_event: dict[str, Any] | None = None,
    scale_factor: float = 1.0,
    lang: str = "zh",
    t: float = 0.0,
    wpm: int = 0,
    owner_style: dict[str, Any] | None = None,
    bubble_visible: bool = False,
    out_listener_rect: QRectF | None = None,
) -> QRectF:
    """Paint Row 1 HUD bar: Agent badge, clickable 0T/AI listener status pill, WPM pill, and Quota ring/%."""
    _ = bubble_event
    sc = max(0.75, float(scale_factor or 1.0))
    is_en = str(lang or "zh") == "en"
    badge_rect = QRectF()

    # Anchor Row 1 cleanly at the top edge of the compact HUD slot when no task bill card occupies it
    row_top = (4.0 * sc) if (not bubble_visible and stage_rect.top() >= 48.0 * sc) else (stage_rect.top() + 4.0 * sc)
    row_h = 20.0 * sc
    cur_x = stage_rect.left() + 6.0 * sc

    # Right cluster: compact Quota ring + inline % pill (reserved first so left pills never collide)
    right_limit = stage_rect.right() - 6.0 * sc
    gem = (quota_snapshot or {}).get("gemini") or {}
    q5 = (gem.get("5h") or {}).get("fraction")
    qw = (gem.get("weekly") or {}).get("fraction")
    if isinstance(q5, (int, float)) or isinstance(qw, (int, float)):
        painter.save()
        sz = row_h
        pct_txt = f"{round((q5 if isinstance(q5, (int, float)) else qw) * 100)}%"
        painter.setFont(QFont("Consolas", max(7, round(7.6 * sc)), QFont.Weight.Bold))
        fm_q = painter.fontMetrics()
        pw_q = sz + fm_q.horizontalAdvance(pct_txt) + 10.0 * sc
        pill_q = QRectF(right_limit - pw_q, row_top, pw_q, row_h)
        painter.setBrush(QColor(255, 255, 255, 232))
        painter.setPen(QPen(QColor(196, 181, 253, 185), 1.0))
        painter.drawRoundedRect(pill_q, row_h * 0.5, row_h * 0.5)
        ring_box = QRectF(pill_q.left() + 2.0 * sc, row_top + 2.0 * sc, row_h - 4.0 * sc, row_h - 4.0 * sc)
        outer = ring_box.adjusted(0.8 * sc, 0.8 * sc, -0.8 * sc, -0.8 * sc)
        inner = ring_box.adjusted(3.6 * sc, 3.6 * sc, -3.6 * sc, -3.6 * sc)
        for rect_arc, val, pen_w in ((outer, qw, 1.9 * sc), (inner, q5, 1.7 * sc)):
            if not isinstance(val, (int, float)):
                continue
            fv = max(0.0, min(1.0, float(val)))
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.setPen(QPen(QColor(203, 213, 225, 165), pen_w, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
            painter.drawArc(rect_arc, 0, 360 * 16)
            painter.setPen(QPen(_quota_arc_color(fv), pen_w, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
            painter.drawArc(rect_arc, 90 * 16, round(-fv * 360 * 16))
        painter.setPen(LS_INK)
        painter.drawText(
            QRectF(ring_box.right() + 2.0 * sc, row_top, pill_q.right() - ring_box.right() - 6.0 * sc, row_h),
            Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignCenter,
            pct_txt,
        )
        painter.restore()
        right_limit = pill_q.left() - 4.0 * sc

    st_name = str((agent_state or {}).get("state") or "idle")
    if st_name != "idle" and (right_limit - cur_x) >= 36.0 * sc:
        palette = {
            "thinking": (QColor(238, 242, 255, 236), QColor(99, 102, 241), "Think" if is_en else "思考中"),
            "running_tool": (QColor(236, 254, 255, 238), QColor(8, 145, 178), "Tool" if is_en else "工具"),
            "waiting_approval": (QColor(255, 251, 235, 245), QColor(217, 119, 6), "Approve" if is_en else "待审批"),
            "error": (QColor(255, 241, 242, 244), QColor(225, 29, 72), "Err" if is_en else "报错"),
            "done": (QColor(236, 253, 245, 238), QColor(5, 150, 105), "Done" if is_en else "完成"),
        }
        bg_c, fg_c, label = palette.get(st_name, palette["thinking"])
        painter.save()
        painter.setFont(QFont("Microsoft YaHei UI", max(7, round(7.6 * sc)), QFont.Weight.Bold))
        fm = painter.fontMetrics()
        pw = min(max(36.0 * sc, (right_limit - cur_x) * 0.56), fm.horizontalAdvance(label) + 18.0 * sc)
        badge_rect = QRectF(cur_x, row_top, pw, row_h)
        pulse = 0.72 + 0.28 * math.sin(t * 5.2) if st_name == "waiting_approval" else 1.0
        border_c = QColor(fg_c)
        border_c.setAlpha(round(205 * pulse))
        painter.setBrush(bg_c)
        painter.setPen(QPen(border_c, 1.25))
        painter.drawRoundedRect(badge_rect, row_h * 0.5, row_h * 0.5)
        dot_r = 5.4 * sc
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(border_c)
        painter.drawEllipse(QRectF(badge_rect.left() + 5.5 * sc, badge_rect.center().y() - dot_r * 0.5, dot_r, dot_r))
        painter.setPen(fg_c)
        painter.drawText(
            QRectF(badge_rect.left() + 13.0 * sc, row_top, badge_rect.width() - 16.0 * sc, row_h),
            Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft,
            fm.elidedText(label, Qt.TextElideMode.ElideRight, round(badge_rect.width() - 16.0 * sc)),
        )
        painter.restore()
        cur_x = badge_rect.right() + 4.0 * sc

    _ = owner_style
    if out_listener_rect is not None:
        out_listener_rect.setRect(0.0, 0.0, 0.0, 0.0)

    # Compact live WPM pill on Row 1
    wpm_val = max(0, int(wpm or 0))
    if (right_limit - cur_x) >= 34.0 * sc:
        w_txt = f"{wpm_val} WPM"
        painter.save()
        painter.setFont(QFont("Consolas", max(6, round(7.0 * sc)), QFont.Weight.Bold))
        fm_w = painter.fontMetrics()
        ww = fm_w.horizontalAdvance(w_txt) + 10.0 * sc
        if ww <= (right_limit - cur_x):
            w_rect = QRectF(cur_x, row_top, ww, row_h)
            painter.setBrush(QColor(238, 242, 255, 228) if wpm_val > 0 else QColor(255, 255, 255, 200))
            painter.setPen(QPen(QColor(129, 140, 248, 190 if wpm_val > 0 else 120), 1.0))
            painter.drawRoundedRect(w_rect, row_h * 0.5, row_h * 0.5)
            painter.setPen(QColor(67, 56, 202) if wpm_val > 0 else LS_MUTED)
            painter.drawText(w_rect, Qt.AlignmentFlag.AlignCenter, w_txt)
        painter.restore()
    return badge_rect


class PrivacyNoticeDialog(QWidget):
    """Compact light-starry privacy & CDP/hook risk disclosure modal for Gemini 娘."""

    def __init__(self, *, language: str = "auto", on_accept: Any = None, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._on_accept = on_accept
        is_en = resolve_language(language) == "en"
        self.setWindowFlags(Qt.WindowType.Tool | Qt.WindowType.FramelessWindowHint | Qt.WindowType.WindowStaysOnTopHint)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setFixedSize(368, 260)
        root = QVBoxLayout(self)
        root.setContentsMargins(16, 14, 16, 14)
        root.setSpacing(10)
        title = QLabel("About & Privacy · Gemini Cat" if is_en else "关于与隐私说明 · Gemini 娘")
        title.setStyleSheet("color:#1e1b4b;font-family:'Microsoft YaHei UI';font-size:14px;font-weight:700;")
        body = QLabel(
            "1. Keystrokes are counted locally for animation & typing stats only (never uploaded).\n"
            "2. The optional in-page overlay uses Chromium CDP injection scoped to main hub pages (advanced feature; disable anytime if your policy forbids CDP).\n"
            "3. Agent status & quota rings read local plugin files only."
            if is_en
            else "1. 按键监听仅在本地驱动动画与统计次数，不上传或保存明文内容。\n"
            "2. 页面内浮层通过 Chromium CDP 注入，仅作用域为主站对话页（属高级机制；若环境禁止请关闭）。\n"
            "3. Agent 状态徽章与配额环仅读取本机插件状态文件。"
        )
        body.setWordWrap(True)
        body.setStyleSheet("color:#334155;font-family:'Microsoft YaHei UI';font-size:12px;line-height:1.5;")
        btn = QPushButton("Got it" if is_en else "我知道了")
        btn.setCursor(Qt.CursorShape.PointingHandCursor)
        btn.setStyleSheet("background:#4f46e5;color:#fff;border:none;border-radius:10px;padding:7px 18px;font-weight:700;font-size:12px;")
        btn.clicked.connect(self._accept)
        root.addWidget(title)
        root.addWidget(body, 1)
        row = QHBoxLayout()
        row.addStretch(1)
        row.addWidget(btn)
        root.addLayout(row)

    def _accept(self) -> None:
        if callable(self._on_accept):
            self._on_accept()
        self.close()

    def paintEvent(self, _event) -> None:  # noqa: N802
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        _draw_starry_card(p, QRectF(4, 4, self.width() - 8, self.height() - 8), 16.0, kind="normal", border_width=1.4)


class TypingStatsPopup(QWidget):
    """Pearl-lavender light-starry keyboard/typing telemetry popup matching Overlay & Quota card."""

    def __init__(self, tracker: Any, *, language: str = "auto", parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._tracker = tracker
        self._language = language
        self._lifetime_tokens = 0
        self.setWindowFlags(
            Qt.WindowType.Tool
            | Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
        )
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setFixedSize(340, 344)

        root = QVBoxLayout(self)
        root.setContentsMargins(14, 12, 14, 12)
        root.setSpacing(7)

        hdr = QHBoxLayout()
        hdr.setSpacing(6)
        self._title_lbl = QLabel()
        self._title_lbl.setStyleSheet("color:#312e81;font-family:'Microsoft YaHei UI';font-size:13px;font-weight:700;")
        hdr.addWidget(self._title_lbl, 1)

        btn_qss = (
            "QPushButton{background:#eef2ff;color:#4f46e5;border:1px solid #c4b5fd;border-radius:7px;"
            "padding:2px 8px;font-family:'Microsoft YaHei UI';font-size:11px;font-weight:600;}"
            "QPushButton:hover{background:#e0e7ff;}"
        )
        self._refresh_btn = QPushButton()
        self._refresh_btn.setStyleSheet(btn_qss)
        self._refresh_btn.clicked.connect(lambda: self.refresh_stats())
        self._reset_btn = QPushButton()
        self._reset_btn.setStyleSheet(btn_qss)
        self._reset_btn.clicked.connect(self._on_reset)
        self._close_btn = QPushButton("×")
        self._close_btn.setFixedWidth(24)
        self._close_btn.setStyleSheet(btn_qss)
        self._close_btn.clicked.connect(self.hide)
        hdr.addWidget(self._refresh_btn)
        hdr.addWidget(self._reset_btn)
        hdr.addWidget(self._close_btn)
        root.addLayout(hdr)

        self._summary_lbl = QLabel()
        self._summary_lbl.setWordWrap(True)
        self._summary_lbl.setStyleSheet(
            "background:rgba(255,255,255,220);border:1px solid #ddd6fe;border-radius:9px;"
            "padding:8px;color:#1e1b4b;font-family:'Microsoft YaHei UI';font-size:11px;"
        )
        root.addWidget(self._summary_lbl)

        self._body_lbl = QLabel()
        self._body_lbl.setWordWrap(True)
        self._body_lbl.setAlignment(Qt.AlignmentFlag.AlignTop | Qt.AlignmentFlag.AlignLeft)
        self._body_lbl.setStyleSheet(
            "background:rgba(255,255,255,220);border:1px solid #ddd6fe;border-radius:9px;"
            "padding:8px;color:#312e81;font-family:'Consolas','Microsoft YaHei UI';font-size:11px;"
        )
        root.addWidget(self._body_lbl, 1)
        self.refresh_stats(language)

    def _on_reset(self) -> None:
        if self._tracker is not None and hasattr(self._tracker, "reset_stats"):
            self._tracker.reset_stats()
        self.refresh_stats()

    def refresh_stats(
        self,
        language: str | None = None,
        *,
        lifetime_tokens: int | None = None,
    ) -> None:
        if language is not None:
            self._language = language
        if lifetime_tokens is not None:
            self._lifetime_tokens = max(0, int(lifetime_tokens))
        is_en = resolve_language(self._language) == "en"
        stats = self._tracker.load_stats() if self._tracker is not None else {}
        t_k = int(stats.get("todayKeystrokes") or 0)
        t_c = int(stats.get("todayChars") or 0)
        a_k = int(stats.get("totalKeystrokes") or 0)
        a_c = int(stats.get("totalChars") or 0)
        top_k = sorted((stats.get("keyCounts") or {}).items(), key=lambda kv: -int(kv[1]))[:6]
        top_c = sorted((stats.get("charCounts") or {}).items(), key=lambda kv: -int(kv[1]))[:6]
        rank = resolve_companion_rank(self._lifetime_tokens, a_k)
        rank_title = str(rank["en"] if is_en else rank["zh"])
        rank_pct = int(round(float(rank["progress"]) * 100))
        rank_prog_txt = (
            ("MAX" if is_en else "已满阶 · 永不衰减")
            if rank["is_max"]
            else (f"{rank_pct}% to next" if is_en else f"距下阶 {rank_pct}% · 零衰减")
        )

        self._title_lbl.setText("✦ Typing & Key Stats" if is_en else "✦ 码字与按键统计")
        self._refresh_btn.setText("Refresh" if is_en else "刷新")
        self._reset_btn.setText("Reset" if is_en else "清零")
        if is_en:
            self._summary_lbl.setText(
                f"Today: <b>{t_k:,}</b> keys · <b>{t_c:,}</b> letters<br>"
                f"Lifetime: <b>{a_k:,}</b> keys · <b>{a_c:,}</b> letters<br>"
                f"<span style='color:{rank['accent']};font-weight:700;'>{rank['badge']} Rank Lv.{rank['rank']} {rank_title}</span>"
                f" <span style='color:#64748b;'>({rank_prog_txt})</span>"
            )
            k_line = "  ".join(f"{k}:{v}" for k, v in top_k) or "(none yet)"
            c_line = "  ".join(f"{c.upper()}:{v}" for c, v in top_c) or "(none yet)"
            self._body_lbl.setText(f"Top Keys:\n{k_line}\n\nTop Letters:\n{c_line}")
        else:
            self._summary_lbl.setText(
                f"今日累计：<b>{t_k:,}</b> 击 · <b>{t_c:,}</b> 字母<br>"
                f"历史总计：<b>{a_k:,}</b> 击 · <b>{a_c:,}</b> 字母<br>"
                f"<span style='color:{rank['accent']};font-weight:700;'>{rank['badge']} 羁绊 Lv.{rank['rank']} {rank_title}</span>"
                f" <span style='color:#64748b;'>（{rank_prog_txt}）</span>"
            )
            k_line = "  ".join(f"{k}:{v}" for k, v in top_k) or "（暂无记录）"
            c_line = "  ".join(f"{c.upper()}:{v}" for c, v in top_c) or "（暂无记录）"
            self._body_lbl.setText(f"高频按键 Top 6：\n{k_line}\n\n高频字母 Top 6：\n{c_line}")

    def paintEvent(self, _event) -> None:  # noqa: N802
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        _draw_starry_card(p, QRectF(4, 4, self.width() - 8, self.height() - 8), 14.0, kind="normal", border_width=1.4)


def _owner_style_tr(language: str) -> dict[str, str]:
    en = resolve_language(language) == "en"
    tbl = (I18N_BUNDLE.get("ownerStyle") or {}).get("en" if en else "zh") or {}
    return {str(k): str(v) for k, v in tbl.items()}


class OwnerStyleNoticeDialog(QWidget):
    """Explicit opt-in declaration dialog covering local .md persona writes and optional AI token cost."""

    def __init__(self, *, language: str = "auto", on_accept: Any = None, on_disable: Any = None, pending_enable: bool = False, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._on_accept = on_accept
        self._on_disable = on_disable
        self._pending_enable = bool(pending_enable)
        t = _owner_style_tr(language)
        self.setWindowFlags(Qt.WindowType.Tool | Qt.WindowType.FramelessWindowHint | Qt.WindowType.WindowStaysOnTopHint)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setFixedSize(412, 294)
        root = QVBoxLayout(self)
        root.setContentsMargins(16, 14, 16, 14)
        root.setSpacing(10)
        title = QLabel(t.get("noticeTitle") or "Privacy & Token Declaration · Enable Personalized Catgirl?")
        title.setWordWrap(True)
        title.setStyleSheet("color:#065f46;font-family:'Microsoft YaHei UI';font-size:13px;font-weight:700;")
        body = QLabel(t.get("noticeBody") or "Enabling scans redacted user messages locally and may consume AI tokens.")
        body.setWordWrap(True)
        body.setStyleSheet("color:#334155;font-family:'Microsoft YaHei UI';font-size:11px;line-height:1.45;")
        dis_btn = QPushButton(t.get("noticeDisableBtn") or ("Keep OFF" if self._pending_enable else "Disable"))
        dis_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        dis_btn.setStyleSheet("background:#f1f5f9;color:#475569;border:1px solid #cbd5e1;border-radius:9px;padding:6px 14px;font-weight:600;font-size:12px;")
        dis_btn.clicked.connect(self._disable)
        ok_btn = QPushButton(t.get("noticeOkBtn") or ("Accept & Enable" if self._pending_enable else "Got it"))
        ok_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        ok_btn.setStyleSheet("background:#10b981;color:#fff;border:none;border-radius:9px;padding:6px 18px;font-weight:700;font-size:12px;")
        ok_btn.clicked.connect(self._accept)
        root.addWidget(title)
        root.addWidget(body, 1)
        row = QHBoxLayout()
        row.addWidget(dis_btn)
        row.addStretch(1)
        row.addWidget(ok_btn)
        root.addLayout(row)

    def _disable(self) -> None:
        if callable(self._on_disable):
            self._on_disable()
        self.close()

    def _accept(self) -> None:
        if callable(self._on_accept):
            self._on_accept()
        self.close()

    def paintEvent(self, _event) -> None:  # noqa: N802
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        _draw_starry_card(p, QRectF(4, 4, self.width() - 8, self.height() - 8), 16.0, kind="happy", border_width=1.4)


class _CheckMarkBox(QCheckBox):
    """Consistent crisp rounded checkbox with painted white checkmark across all Windows themes."""

    def __init__(self, accent_hex: str = "#10b981", text_hex: str = "#1e1b4b", parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._accent = QColor(accent_hex)
        self._text_color = QColor(text_hex)
        self.setCursor(Qt.CursorShape.PointingHandCursor)

    def sizeHint(self):  # type: ignore[override]
        sh = super().sizeHint()
        sh.setHeight(max(22, sh.height()))
        return sh

    def paintEvent(self, _event) -> None:  # noqa: N802
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        sz = 15.0
        box = QRectF(1.0, (self.height() - sz) * 0.5, sz, sz)
        if self.isChecked():
            p.setBrush(self._accent)
            p.setPen(QPen(self._accent.darker(115), 1.1))
            p.drawRoundedRect(box, 4.0, 4.0)
            pen = QPen(QColor(255, 255, 255), 2.1, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin)
            p.setPen(pen)
            p.drawLine(QPointF(box.left() + 3.6, box.center().y() + 0.4), QPointF(box.left() + 6.4, box.bottom() - 3.6))
            p.drawLine(QPointF(box.left() + 6.4, box.bottom() - 3.6), QPointF(box.right() - 3.2, box.top() + 3.8))
        else:
            p.setBrush(QColor(255, 255, 255, 240))
            p.setPen(QPen(QColor(196, 181, 253), 1.4))
            p.drawRoundedRect(box, 4.0, 4.0)
        p.setFont(self.font())
        p.setPen(self._text_color)
        p.drawText(
            QRectF(box.right() + 7.0, 0.0, max(0.0, self.width() - box.right() - 8.0), float(self.height())),
            Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft,
            self.text(),
        )


class OwnerStylePopup(QWidget):
    """Memory & Persona card: opt-in toggle, .md persona editor shortcut, traces/phrases, clear, and guarded AI distill."""

    def __init__(self, store: Any, *, language: str = "auto", on_changed: Any = None, on_request_enable: Any = None, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._store = store
        self._language = language
        self._on_changed = on_changed
        self._on_request_enable = on_request_enable
        self._busy_refresh = False
        self.setWindowFlags(Qt.WindowType.Tool | Qt.WindowType.FramelessWindowHint | Qt.WindowType.WindowStaysOnTopHint)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setFixedWidth(382)

        root = QVBoxLayout(self)
        root.setContentsMargins(14, 12, 14, 12)
        root.setSpacing(6)
        btn_qss = (
            "QPushButton{background:#eef2ff;color:#4f46e5;border:1px solid #c4b5fd;border-radius:7px;"
            "padding:3px 8px;font-family:'Microsoft YaHei UI';font-size:11px;font-weight:600;}"
            "QPushButton:hover{background:#e0e7ff;}"
        )

        hdr = QHBoxLayout()
        self._title_lbl = QLabel()
        self._title_lbl.setStyleSheet("color:#312e81;font-family:'Microsoft YaHei UI';font-size:13px;font-weight:700;")
        self._mode_lbl = QLabel()
        self._mode_lbl.setStyleSheet("background:#ecfdf5;color:#065f46;border:1px solid #6ee7b7;border-radius:8px;padding:2px 6px;font-size:10px;font-weight:700;")
        self._close_btn = QPushButton("×")
        self._close_btn.setFixedWidth(24)
        self._close_btn.setStyleSheet(btn_qss)
        self._close_btn.clicked.connect(self.hide)
        hdr.addWidget(self._title_lbl, 1)
        hdr.addWidget(self._mode_lbl)
        hdr.addWidget(self._close_btn)
        root.addLayout(hdr)

        self._enable_chk = _CheckMarkBox("#10b981", "#1e1b4b")
        self._enable_chk.setFont(QFont("Microsoft YaHei UI", 9, QFont.Weight.DemiBold))
        self._enable_chk.toggled.connect(self._on_toggle_enabled)
        root.addWidget(self._enable_chk)

        self._stats_lbl = QLabel()
        self._stats_lbl.setWordWrap(True)
        self._stats_lbl.setStyleSheet(
            "background:rgba(255,255,255,225);border:1px solid #ddd6fe;border-radius:9px;"
            "padding:7px;color:#1e1b4b;font-family:'Microsoft YaHei UI';font-size:11px;"
        )
        root.addWidget(self._stats_lbl)

        self._details_lbl = QLabel()
        self._details_lbl.setWordWrap(True)
        self._details_lbl.setAlignment(Qt.AlignmentFlag.AlignTop | Qt.AlignmentFlag.AlignLeft)
        self._details_lbl.setStyleSheet(
            "background:rgba(255,255,255,220);border:1px solid #ddd6fe;border-radius:9px;"
            "padding:7px;color:#312e81;font-family:'Microsoft YaHei UI';font-size:10.5px;"
        )
        root.addWidget(self._details_lbl)

        btn_row = QHBoxLayout()
        self._refresh_btn = QPushButton()
        self._refresh_btn.setStyleSheet(btn_qss)
        self._refresh_btn.clicked.connect(lambda: self.refresh(fetch=True))
        self._open_md_btn = QPushButton()
        self._open_md_btn.setStyleSheet("QPushButton{background:#ecfdf5;color:#047857;border:1px solid #6ee7b7;border-radius:7px;padding:3px 9px;font-family:'Microsoft YaHei UI';font-size:11px;font-weight:700;}QPushButton:hover{background:#d1fae5;}")
        self._open_md_btn.clicked.connect(self._on_open_md)
        self._clear_btn = QPushButton()
        self._clear_btn.setStyleSheet("QPushButton{background:#fff1f2;color:#be123c;border:1px solid #fda4af;border-radius:7px;padding:3px 9px;font-family:'Microsoft YaHei UI';font-size:11px;font-weight:600;}QPushButton:hover{background:#ffe4e6;}")
        self._clear_btn.clicked.connect(self._on_clear)
        btn_row.addWidget(self._refresh_btn)
        btn_row.addWidget(self._open_md_btn)
        btn_row.addStretch(1)
        btn_row.addWidget(self._clear_btn)
        root.addLayout(btn_row)

        self._md_tip_lbl = QLabel()
        self._md_tip_lbl.setWordWrap(True)
        self._md_tip_lbl.setStyleSheet("background:rgba(248,250,252,220);border:1px dashed #cbd5e1;border-radius:7px;padding:5px 7px;color:#334155;font-family:'Microsoft YaHei UI';font-size:10px;")
        root.addWidget(self._md_tip_lbl)

        ai_title = QLabel()
        self._ai_title_lbl = ai_title
        ai_title.setStyleSheet("color:#6b21a8;font-family:'Microsoft YaHei UI';font-size:11.5px;font-weight:700;margin-top:4px;")
        root.addWidget(ai_title)

        self._ai_chk = _CheckMarkBox("#9333ea", "#4c1d95")
        self._ai_chk.setFont(QFont("Microsoft YaHei UI", 9))
        self._ai_chk.toggled.connect(self._on_toggle_ai)
        root.addWidget(self._ai_chk)

        self._auto_ai_chk = _CheckMarkBox("#7c3aed", "#4c1d95")
        self._auto_ai_chk.setFont(QFont("Microsoft YaHei UI", 8))
        self._auto_ai_chk.toggled.connect(self._on_toggle_auto_ai)
        root.addWidget(self._auto_ai_chk)

        cfg_row = QHBoxLayout()
        self._ai_model_edit = QLineEdit()
        self._ai_model_edit.setPlaceholderText("gemini-2.5-flash")
        self._ai_model_edit.setStyleSheet("background:#fff;border:1px solid #d8b4fe;border-radius:6px;padding:3px 6px;font-size:10.5px;color:#1e1b4b;")
        self._ai_model_edit.editingFinished.connect(self._on_save_ai_meta)
        cap_lbl = QLabel("上限")
        self._ai_cap_lbl = cap_lbl
        cap_lbl.setStyleSheet("color:#6b21a8;font-family:'Microsoft YaHei UI';font-size:10.5px;")
        self._ai_cap_spin = QSpinBox()
        self._ai_cap_spin.setRange(0, 50)
        self._ai_cap_spin.setFixedWidth(68)
        self._ai_cap_spin.setStyleSheet("background:#fff;border:1px solid #d8b4fe;border-radius:6px;padding:2px 4px;font-size:11px;color:#1e1b4b;")
        self._ai_cap_spin.valueChanged.connect(self._on_save_ai_meta)
        cfg_row.addWidget(self._ai_model_edit, 1)
        cfg_row.addWidget(cap_lbl)
        cfg_row.addWidget(self._ai_cap_spin)
        root.addLayout(cfg_row)

        key_row = QHBoxLayout()
        self._key_edit = QLineEdit()
        self._key_edit.setEchoMode(QLineEdit.EchoMode.Password)
        self._key_edit.setStyleSheet("background:#fff;border:1px solid #d8b4fe;border-radius:6px;padding:2px 6px;font-size:10.5px;")
        self._save_key_btn = QPushButton("Save Key")
        self._save_key_btn.setStyleSheet(btn_qss)
        self._save_key_btn.clicked.connect(self._on_save_key)
        key_row.addWidget(self._key_edit, 1)
        key_row.addWidget(self._save_key_btn)
        root.addLayout(key_row)

        self._ai_info_lbl = QLabel()
        self._ai_info_lbl.setWordWrap(True)
        self._ai_info_lbl.setStyleSheet("color:#64748b;font-family:'Microsoft YaHei UI';font-size:10px;")
        root.addWidget(self._ai_info_lbl)

        self._distill_btn = QPushButton()
        self._distill_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self._distill_btn.setStyleSheet("QPushButton{background:#9333ea;color:#fff;border:none;border-radius:8px;padding:5px 10px;font-family:'Microsoft YaHei UI';font-size:11px;font-weight:700;}QPushButton:hover{background:#7e22ce;}")
        self._distill_btn.clicked.connect(self.trigger_distill_with_confirm)
        root.addWidget(self._distill_btn)
        self.refresh(fetch=False)

    def _emit_changed(self, payload: dict[str, Any]) -> None:
        if callable(self._on_changed):
            self._on_changed(payload)

    def _on_toggle_enabled(self, checked: bool) -> None:
        if self._busy_refresh or self._store is None:
            return
        if checked and callable(self._on_request_enable):
            self._busy_refresh = True
            try:
                self._enable_chk.setChecked(False)
            finally:
                self._busy_refresh = False
            self._on_request_enable()
            return
        payload = self._store.update_config({"enabled": bool(checked)})
        self._emit_changed(payload)
        self.refresh(fetch=False, payload=payload)

    def _on_open_md(self) -> None:
        if self._store is None:
            return
        res = self._store.open_persona_md()
        if res.get("ok"):
            self._ai_info_lbl.setText("已打开 catgirl-persona.md 喵~" if resolve_language(self._language) != "en" else "Opened catgirl-persona.md nya~")
        else:
            self._ai_info_lbl.setText(str(res.get("error") or "Failed to open .md"))

    def _on_toggle_ai(self, checked: bool) -> None:
        if self._busy_refresh or self._store is None:
            return
        payload = self._store.update_config({"aiDistillEnabled": bool(checked)})
        self._emit_changed(payload)
        self.refresh(fetch=False, payload=payload)

    def _on_toggle_auto_ai(self, checked: bool) -> None:
        if self._busy_refresh or self._store is None:
            return
        payload = self._store.update_config({"autoDistillEnabled": bool(checked)})
        self._emit_changed(payload)
        self.refresh(fetch=False, payload=payload)

    def _on_save_ai_meta(self) -> None:
        if self._busy_refresh or self._store is None:
            return
        payload = self._store.update_config({"aiModel": self._ai_model_edit.text().strip(), "aiDailyCap": int(self._ai_cap_spin.value())})
        self._emit_changed(payload)

    def _on_save_key(self) -> None:
        raw = self._key_edit.text().strip()
        if not raw or self._store is None:
            return
        payload = self._store.update_config({"aiApiKey": raw})
        self._key_edit.clear()
        self._emit_changed(payload)
        self.refresh(fetch=False, payload=payload)

    def _on_clear(self) -> None:
        if self._store is None:
            return
        payload = self._store.clear_traces()
        self._emit_changed(payload)
        self.refresh(fetch=False, payload=payload)
        t = _owner_style_tr(self._language)
        self._ai_info_lbl.setText(t.get("clearedToast") or "Cleared.")

    def trigger_distill_with_confirm(self) -> None:
        if self._store is None:
            return
        t = _owner_style_tr(self._language)
        payload = self._store.cached_payload()
        cfg = payload.get("config") or {}
        if not cfg.get("aiDistillEnabled"):
            self._ai_info_lbl.setText(t.get("aiErrorDisabled") or "AI distill is disabled.")
            return
        model = str(cfg.get("aiModel") or "gemini-2.5-flash")
        cnt = int(cfg.get("aiDailyCount") or 0)
        cap = int(cfg.get("aiDailyCap") or 5)
        body = (t.get("aiConfirmBody") or "Model: {model}\nEst. ~1,000-2,500 tokens/run\nToday: {count} / {cap}").format(model=model, count=cnt, cap=cap)
        ans = QMessageBox.warning(self, t.get("aiConfirmTitle") or "Confirm AI Distill?", body, QMessageBox.StandardButton.Ok | QMessageBox.StandardButton.Cancel, QMessageBox.StandardButton.Cancel)
        if ans != QMessageBox.StandardButton.Ok:
            return
        res = self._store.run_ai_distill(confirm_token_cost=True, model=model)
        if res.get("ok"):
            self._emit_changed(res)
            self.refresh(fetch=False, payload=res)
            self._ai_info_lbl.setText((t.get("aiSuccessToast") or "Done ({tokens} tok)").replace("{tokens}", str(res.get("tokensUsed") or 0)))
        else:
            err = str(res.get("error") or "failed")
            err_map = {"missing_api_key": t.get("aiErrorMissingKey"), "daily_cap_exceeded": t.get("aiErrorCapExceeded"), "ai_distill_disabled": t.get("aiErrorDisabled"), "confirmation_required": t.get("aiErrorConfirmRequired")}
            self._ai_info_lbl.setText(str(err_map.get(err) or (t.get("aiErrorFailed") or f"Failed: {err}")))

    def refresh(self, language: str | None = None, *, fetch: bool = True, payload: dict[str, Any] | None = None) -> None:
        if language is not None:
            self._language = language
        if payload is None and self._store is not None:
            payload = self._store.fetch() if fetch else self._store.cached_payload()
        payload = payload or {}
        cfg = payload.get("config") or {}
        prof = payload.get("profile") or {}
        t = _owner_style_tr(self._language)
        en = resolve_language(self._language) == "en"

        self._busy_refresh = True
        try:
            self._title_lbl.setText(t.get("cardTitle") or "Memory & Persona (.md)")
            is_on = bool(cfg.get("enabled", False))
            ai_on = is_on and bool(cfg.get("aiDistillEnabled"))
            if not is_on:
                self._mode_lbl.setText(t.get("badgeOff") or "OFF (Stock)")
                self._mode_lbl.setStyleSheet("background:#f1f5f9;color:#475569;border:1px solid #cbd5e1;border-radius:8px;padding:2px 6px;font-size:10px;font-weight:700;")
            elif ai_on:
                self._mode_lbl.setText(t.get("badgeAiManual") or "AI Distill Ready")
                self._mode_lbl.setStyleSheet("background:#f3e8ff;color:#6b21a8;border:1px solid #d8b4fe;border-radius:8px;padding:2px 6px;font-size:10px;font-weight:700;")
            else:
                self._mode_lbl.setText(t.get("badgeZeroToken") or "Local 0 Token")
                self._mode_lbl.setStyleSheet("background:#ecfdf5;color:#065f46;border:1px solid #6ee7b7;border-radius:8px;padding:2px 6px;font-size:10px;font-weight:700;")
            self._enable_chk.setText(t.get("toggleLabel") or "Enable personalized habit memory & .md persona")
            self._enable_chk.setChecked(is_on)
            traces = int(prof.get("totalTraces") or 0)
            avg_l = float(prof.get("avgLen") or 0.0)
            md_lines = int(payload.get("personaTotalLines") or prof.get("personaTotalLines") or 0)
            ts = int(prof.get("lastUpdatedAt") or 0)
            ts_str = time.strftime("%H:%M", time.localtime(ts / 1000.0)) if ts > 0 else "-"
            punct = prof.get("punctuationProfile") or {}
            p_str = f"~{round(float(punct.get('tildeRate') or 0)*100)}% !{round(float(punct.get('exclaimRate') or 0)*100)}% …{round(float(punct.get('ellipsisRate') or 0)*100)}%"
            self._stats_lbl.setText(
                f"{t.get('traceCountLabel') or 'Traces'}: <b>{traces}</b> · {t.get('mdLinesLabel') or '.md Lines'}: <b>{md_lines}</b> · {t.get('avgLenLabel') or 'Avg'}: <b>{avg_l:.0f}</b> · {ts_str}<br>"
                f"{t.get('punctLabel') or 'Punct'}: {p_str}"
            )
            phrases = [str(x.get("phrase") or x) if isinstance(x, dict) else str(x) for x in (prof.get("topPhrases") or [])[:8]]
            rules_sum = str(prof.get("personaRulesSummary") or "").strip()
            if not traces and not phrases and not rules_sum:
                self._details_lbl.setText(t.get("emptyHint") or "No traces yet.")
            else:
                lines_html = [f"<b>{t.get('phrasesLabel') or 'Phrases'}:</b> {', '.join(phrases) or '-'}"]
                if rules_sum:
                    lines_html.append(f"<b>.md:</b> {rules_sum}")
                self._details_lbl.setText("<br>".join(lines_html))
            self._refresh_btn.setText("Refresh" if en else "刷新")
            self._open_md_btn.setText(t.get("openMdBtn") or ("Open .md" if en else "打开 .md 人设文件"))
            self._clear_btn.setText(t.get("clearBtn") or "Clear Memory & Lines")
            self._md_tip_lbl.setText(t.get("antigravityTip") or "")
            self._ai_title_lbl.setText(t.get("aiSectionTitle") or "AI Persona Distill (.md)")
            self._ai_chk.setText(t.get("aiEnableLabel") or "Allow manual AI distill (confirm only)")
            self._ai_chk.setChecked(bool(cfg.get("aiDistillEnabled")))
            self._auto_ai_chk.setText(t.get("aiAutoEnableLabel") or "Also auto-distill every 15 msgs (up to 40 snippets)")
            self._auto_ai_chk.setEnabled(bool(cfg.get("aiDistillEnabled")))
            self._auto_ai_chk.setChecked(bool(cfg.get("aiDistillEnabled")) and bool(cfg.get("autoDistillEnabled")))
            self._ai_model_edit.setText(str(cfg.get("aiModel") or "gemini-2.5-flash"))
            self._ai_cap_lbl.setText("Cap" if en else "上限")
            self._ai_cap_spin.setValue(int(cfg.get("aiDailyCap") if cfg.get("aiDailyCap") is not None else 5))
            has_key = bool(cfg.get("hasApiKey"))
            self._key_edit.setPlaceholderText(t.get("aiApiKeySaved") if has_key else (t.get("aiApiKeyLabel") or "Gemini API Key"))
            self._save_key_btn.setText("Save" if en else "保存")
            self._ai_info_lbl.setText(
                f"{t.get('aiEstimateLabel') or '~1,000-2,500 tok/run'} · {int(cfg.get('aiDailyCount') or 0)}/{int(cfg.get('aiDailyCap') or 5)} · "
                f"{(t.get('aiApiKeySaved') if has_key else t.get('aiApiKeyMissing')) or ''}"
            )
            self._distill_btn.setText(t.get("aiDistillBtn") or "Manual AI Distill (Confirm)")
        finally:
            self._busy_refresh = False
        lay = self.layout()
        if lay is not None:
            lay.activate()
        self.resize(382, max(380, self.sizeHint().height()))

    def paintEvent(self, _event) -> None:  # noqa: N802
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        _draw_starry_card(p, QRectF(4, 4, self.width() - 8, self.height() - 8), 14.0, kind="normal", border_width=1.4)


def _refresh_owner_popup_if_open(win: Any) -> None:
    if win._owner_style_popup is not None and win._owner_style_popup.isVisible():
        win._owner_style_popup.refresh(win.language, fetch=False, payload=win._owner_style_payload)


def show_owner_style_notice_for(win: Any, *, pending_enable: bool = False) -> None:
    if win._owner_style_notice is not None:
        win._owner_style_notice.close()
        win._owner_style_notice.deleteLater()
        win._owner_style_notice = None

    def _accept_cb() -> None:
        patch = {"enabled": True, "noticeDismissed": True} if pending_enable else {"noticeDismissed": True}
        win._apply_owner_style_payload(win._owner_style_store.update_config(patch))
        _refresh_owner_popup_if_open(win)

    def _disable_cb() -> None:
        win._apply_owner_style_payload(win._owner_style_store.update_config({"enabled": False, "noticeDismissed": True}))
        _refresh_owner_popup_if_open(win)

    win._owner_style_notice = OwnerStyleNoticeDialog(
        language=win.language,
        pending_enable=pending_enable,
        on_accept=_accept_cb,
        on_disable=_disable_cb,
    )
    win._owner_style_notice.show()
    win._owner_style_notice.raise_()


def toggle_owner_style_popup_for(win: Any, *, distill: bool = False) -> None:
    if win._owner_style_popup is None:
        win._owner_style_popup = OwnerStylePopup(
            win._owner_style_store,
            language=win.language,
            on_changed=win._apply_owner_style_payload,
            on_request_enable=lambda: show_owner_style_notice_for(win, pending_enable=True),
        )
    if (not distill) and win._owner_style_popup.isVisible():
        win._owner_style_popup.hide()
        return
    win._owner_style_popup.refresh(win.language, fetch=bool(win.enable_global_hooks))
    win._place_side_popup(win._owner_style_popup, 378, 504)
    if distill:
        if not win.is_owner_style_enabled():
            show_owner_style_notice_for(win, pending_enable=True)
            return
        win._owner_style_popup.trigger_distill_with_confirm()


def apply_owner_style_toggle_for(win: Any, enabled: bool) -> None:
    win._apply_owner_style_payload(win._owner_style_store.update_config({"enabled": bool(enabled)}))
    if win._owner_style_popup is not None and win._owner_style_popup.isVisible():
        win._owner_style_popup.refresh(win.language, fetch=False, payload=win._owner_style_payload)


def clear_owner_style_for(win: Any) -> None:
    win._apply_owner_style_payload(win._owner_style_store.clear_traces())
    if win._owner_style_popup is not None and win._owner_style_popup.isVisible():
        win._owner_style_popup.refresh(win.language, fetch=False, payload=win._owner_style_payload)
    win.sim.set_whisper("Cleared chat memory nya ✨" if resolve_language(win.language) == "en" else "已清空全部记忆与痕迹喵 ✨", 2.4, "happy")
