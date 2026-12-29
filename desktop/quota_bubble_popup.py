"""Standalone lightweight bottom-right starry notification bubble for quota alerts (NO cat figure)."""

from __future__ import annotations

import argparse
import logging
import os
from pathlib import Path
import sys
import time
import weakref

_LOG = logging.getLogger("gemini_cat.quota_popup")

from PyQt6.QtCore import QPoint, QPointF, QRectF, Qt, QTimer
from PyQt6.QtGui import (
    QColor,
    QCursor,
    QFont,
    QFontMetrics,
    QImage,
    QLinearGradient,
    QPainter,
    QPainterPath,
    QPen,
    QPixmap,
    QRadialGradient,
)
from PyQt6.QtWidgets import QApplication, QWidget

from pet_core import resolve_language
from pet_platform import get_foreground_window_info, get_ui_font_family, is_fullscreen_app_active

_UI_FONT = get_ui_font_family()
_ACTIVE_POPUPS: list[weakref.ReferenceType["QuotaBubblePopup"]] = []


def _build_star_path(cx: float, cy: float, outer_r: float, inner_r: float | None = None) -> QPainterPath:
    ir = inner_r if inner_r is not None else outer_r * 0.34
    path = QPainterPath()
    pts = [
        QPointF(cx, cy - outer_r),
        QPointF(cx + ir, cy - ir),
        QPointF(cx + outer_r, cy),
        QPointF(cx + ir, cy + ir),
        QPointF(cx, cy + outer_r),
        QPointF(cx - ir, cy + ir),
        QPointF(cx - outer_r, cy),
        QPointF(cx - ir, cy - ir),
    ]
    path.moveTo(pts[0])
    for pt in pts[1:]:
        path.lineTo(pt)
    path.closeSubpath()
    return path


class QuotaBubblePopup(QWidget):
    """Translucent pearl-lavender starry desktop notification card without any cat body."""

    CARD_W = 376
    CARD_H = 116
    SHADOW_PAD = 10

    def __init__(
        self,
        *,
        title: str = "",
        message: str = "",
        kind: str = "normal",
        logo_path: str = "",
        duration_sec: float = 12.0,
        language: str = "auto",
        quit_on_close: bool = False,
        skip_on_fullscreen: bool = False,
        dismiss_on_click: bool = False,
        stack_index: int | None = None,
    ) -> None:
        super().__init__()
        self.quit_on_close = bool(quit_on_close)
        self.skip_on_fullscreen = bool(skip_on_fullscreen)
        self.dismiss_on_click = bool(dismiss_on_click)
        self._explicit_stack_index = stack_index
        self._stack_index = 0
        is_en = resolve_language(language) == "en"
        default_title = "★ Gemini 5h Quota Refreshed nya!" if is_en else "★ Gemini 5小时额度刷新啦喵！"
        default_msg = (
            "Weekly pool still has plenty of room, and your 5h quota is refilled — time to Vibe Code nya ✨"
            if is_en
            else "7天大池子还很充足，5小时额度已经补满可以继续 Vibe Coding 啦喵 ✨"
        )
        self.title_text = str(title or default_title)
        self.message_text = str(message or default_msg)
        raw_kind = str(kind or "normal").strip().lower()
        self.kind = raw_kind if raw_kind in ("normal", "warning", "critical", "bonus") else "normal"
        self.logo_path = str(logo_path or "")
        self.duration_sec = max(1.0, float(duration_sec or 12.0))

        self.anim_opacity = 1.0
        self.slide_offset_y = 0.0
        self._slide_px = 0.0
        self._base_pos: QPoint | None = None
        self._elapsed_ms = 0
        self._intro_done = False
        self._hold_started_at = 0.0
        self._hold_remaining_ms = int(self.duration_sec * 1000)
        self._anim_phase_started_at = 0.0
        self._closing = False
        self._close_elapsed_ms = 0
        self._hovered = False
        self._close_hovered = False

        self._logo_pixmap: QPixmap | None = None
        self._load_logo()

        self.setFixedSize(self.CARD_W + self.SHADOW_PAD * 2, self.CARD_H + self.SHADOW_PAD * 2)
        self.setWindowFlags(
            Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
            | Qt.WindowType.Tool
            | Qt.WindowType.WindowDoesNotAcceptFocus
        )
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
        self.setMouseTracking(True)

        self._tick_timer = QTimer(self)
        self._tick_timer.setInterval(16)
        self._tick_timer.timeout.connect(self._on_tick)

        self._hold_timer = QTimer(self)
        self._hold_timer.setSingleShot(True)
        self._hold_timer.timeout.connect(self._begin_closing)

    def _load_logo(self) -> None:
        self._logo_pixmap = None
        if not self.logo_path:
            return
        p = Path(self.logo_path)
        if not p.exists() or p.suffix.lower() == ".svg":
            return
        pix = QPixmap(str(p))
        if not pix.isNull():
            self._logo_pixmap = pix

    def card_rect(self) -> QRectF:
        # Keep card & soft shadow inside widget bounds so bottom ~10px never clips.
        max_dy = max(0.0, float(self.height() - self.CARD_H - self.SHADOW_PAD - 8))
        dy = max(-float(self.SHADOW_PAD - 2), min(float(self.slide_offset_y), max_dy))
        return QRectF(self.SHADOW_PAD, self.SHADOW_PAD + dy, self.CARD_W, self.CARD_H)

    def close_btn_rect(self) -> QRectF:
        c = self.card_rect()
        return QRectF(c.right() - 30.0, c.top() + 10.0, 20.0, 20.0)

    def _prune_active_popups(self) -> list["QuotaBubblePopup"]:
        alive: list[QuotaBubblePopup] = []
        keep_refs: list[weakref.ReferenceType[QuotaBubblePopup]] = []
        for ref in _ACTIVE_POPUPS:
            obj = ref()
            if obj is not None and obj is not self and obj.isVisible():
                alive.append(obj)
                keep_refs.append(ref)
        _ACTIVE_POPUPS[:] = keep_refs
        return alive

    def _next_stack_index(self) -> int:
        if self._explicit_stack_index is not None:
            return max(0, int(self._explicit_stack_index))
        used = {p._stack_index for p in self._prune_active_popups()}
        idx = 0
        while idx in used:
            idx += 1
        return idx

    def position_bottom_right(self, *, stack_index: int | None = None) -> None:
        screen = QApplication.screenAt(QCursor.pos()) or QApplication.primaryScreen()
        if screen is None:
            return
        idx = self._stack_index if stack_index is None else max(0, int(stack_index))
        self._stack_index = idx
        avail = screen.availableGeometry()
        stack_step = self.CARD_H + 12
        x = avail.right() - self.CARD_W - 18 - self.SHADOW_PAD
        y = avail.bottom() - self.CARD_H - 16 - self.SHADOW_PAD - idx * stack_step
        self._base_pos = QPoint(max(avail.left(), x), max(avail.top(), y))
        self.move(self._base_pos.x(), self._base_pos.y() + int(round(self._slide_px)))

    def _begin_closing(self, *, initial_elapsed_ms: int = 0) -> None:
        if self._closing:
            return
        self._hold_timer.stop()
        self._closing = True
        self._close_elapsed_ms = max(0, int(initial_elapsed_ms))
        self._anim_phase_started_at = time.monotonic() - (self._close_elapsed_ms / 1000.0)
        if not self._tick_timer.isActive():
            self._tick_timer.start()

    def start_popup(self) -> None:
        if self.skip_on_fullscreen:
            fg_hwnd, _fg_title, fg_rect, fg_pid = get_foreground_window_info()
            if is_fullscreen_app_active(fg_hwnd, fg_rect, own_pid=os.getpid(), fg_pid=fg_pid):
                if self.quit_on_close:
                    QApplication.quit()
                return
        self._stack_index = self._next_stack_index()
        self._slide_px = 18.0
        self.slide_offset_y = 0.0
        self.anim_opacity = 0.0
        self.position_bottom_right(stack_index=self._stack_index)
        _ACTIVE_POPUPS.append(weakref.ref(self))
        self._intro_done = False
        self._closing = False
        self._elapsed_ms = 0
        self._hold_remaining_ms = max(500, int(self.duration_sec * 1000) - 260)
        self._anim_phase_started_at = time.monotonic()
        self.show()
        self._tick_timer.start()

    def _on_tick(self) -> None:
        if not self._closing:
            if self._anim_phase_started_at > 0.0:
                self._elapsed_ms = max(0, round((time.monotonic() - self._anim_phase_started_at) * 1000.0))
            else:
                self._elapsed_ms += 16
            intro_p = min(1.0, self._elapsed_ms / 260.0)
            ease = 1.0 - (1.0 - intro_p) ** 3
            self.anim_opacity = ease
            self._slide_px = 18.0 * (1.0 - ease)
            self.slide_offset_y = 0.0
            if self._base_pos is not None:
                self.move(self._base_pos.x(), self._base_pos.y() + int(round(self._slide_px)))
            if intro_p >= 1.0 and not self._intro_done:
                self._intro_done = True
                self.anim_opacity = 1.0
                self._slide_px = 0.0
                self.slide_offset_y = 0.0
                if self._base_pos is not None:
                    self.move(self._base_pos)
                # Stop 62.5 FPS timer while static; wait with a single-shot hold timer instead.
                self._tick_timer.stop()
                if not self._hovered:
                    self._hold_started_at = time.monotonic()
                    self._hold_timer.start(max(1, self._hold_remaining_ms))
        else:
            if self._anim_phase_started_at > 0.0:
                self._close_elapsed_ms = max(self._close_elapsed_ms, round((time.monotonic() - self._anim_phase_started_at) * 1000.0))
            else:
                self._close_elapsed_ms += 16
            out_p = min(1.0, self._close_elapsed_ms / 280.0)
            self.anim_opacity = max(0.0, 1.0 - out_p)
            self._slide_px = 10.0 * out_p
            self.slide_offset_y = 0.0
            if self._base_pos is not None:
                self.move(self._base_pos.x(), self._base_pos.y() + int(round(self._slide_px)))
            if out_p >= 1.0:
                self._tick_timer.stop()
                self._hold_timer.stop()
                self.close()
                if self.quit_on_close:
                    QApplication.quit()
                return
        self.update()

    def closeEvent(self, event) -> None:  # noqa: N802
        self._tick_timer.stop()
        self._hold_timer.stop()
        _ACTIVE_POPUPS[:] = [ref for ref in _ACTIVE_POPUPS if ref() is not None and ref() is not self]
        super().closeEvent(event)

    def enterEvent(self, event) -> None:  # noqa: N802
        self._hovered = True
        if self._intro_done and not self._closing and self._hold_timer.isActive():
            elapsed_ms = round((time.monotonic() - self._hold_started_at) * 1000.0)
            self._hold_remaining_ms = max(400, self._hold_remaining_ms - elapsed_ms)
            self._hold_timer.stop()
        super().enterEvent(event)

    def leaveEvent(self, event) -> None:  # noqa: N802
        self._hovered = False
        self._close_hovered = False
        if self._intro_done and not self._closing and not self._hold_timer.isActive():
            self._hold_started_at = time.monotonic()
            self._hold_timer.start(max(400, self._hold_remaining_ms))
        self.update()
        super().leaveEvent(event)

    def keyPressEvent(self, event) -> None:  # noqa: N802
        if event.key() == Qt.Key.Key_Escape:
            self._begin_closing(initial_elapsed_ms=220)
            event.accept()
            return
        super().keyPressEvent(event)

    def mouseMoveEvent(self, event) -> None:  # noqa: N802
        over_close = self.close_btn_rect().contains(event.position())
        if over_close != self._close_hovered:
            self._close_hovered = over_close
            self.setCursor(Qt.CursorShape.PointingHandCursor if over_close else Qt.CursorShape.ArrowCursor)
            self.update()
        super().mouseMoveEvent(event)

    def mousePressEvent(self, event) -> None:  # noqa: N802
        if event.button() == Qt.MouseButton.RightButton:
            self._begin_closing(initial_elapsed_ms=220)
            event.accept()
            return
        if event.button() == Qt.MouseButton.LeftButton:
            if self.close_btn_rect().contains(event.position()) or (
                self.dismiss_on_click and self.card_rect().contains(event.position())
            ):
                self._begin_closing(initial_elapsed_ms=220)
                event.accept()
                return
        super().mousePressEvent(event)

    def paint_card(self, painter: QPainter, opacity: float = 1.0) -> None:
        painter.save()
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)
        painter.setOpacity(max(0.0, min(1.0, opacity)))

        card = self.card_rect()
        palettes = {
            "normal": {
                "shadow_rgb": (124, 58, 237),
                "shadow_boost": 0,
                "bg": (QColor(255, 255, 255, 248), QColor(245, 243, 255, 244), QColor(238, 242, 255, 242)),
                "border": QColor("#c4b5fd"),
                "border_w": 1.6,
                "stripe": None,
                "aura1": QColor(167, 139, 250, 38),
                "aura2": QColor(244, 114, 182, 34),
                "stars": ("#fbbf24", "#a78bfa", "#38bdf8", "#f472b6"),
                "crest_end": QColor("#EDE9FE"),
                "star_pen": QColor("#6D28D9"),
                "star_fill": QColor("#A78BFA"),
                "ring": (QColor("#FDE68A"), QColor("#C4B5FD"), QColor("#8B5CF6")),
                "close_hover_bg": QColor(196, 181, 253, 95),
                "close_hover_fg": QColor("#312E81"),
                "title": QColor("#312E81"),
                "msg": QColor("#475569"),
            },
            "bonus": {
                "shadow_rgb": (217, 119, 6),
                "shadow_boost": 2,
                "bg": (QColor(255, 253, 244, 248), QColor(250, 245, 255, 245), QColor(253, 242, 248, 243)),
                "border": QColor("#fbbf24"),
                "border_w": 1.7,
                "stripe": (QColor("#f59e0b"), QColor("#ec4899")),
                "aura1": QColor(251, 191, 36, 46),
                "aura2": QColor(244, 114, 182, 34),
                "stars": ("#fbbf24", "#a78bfa", "#38bdf8", "#f472b6"),
                "crest_end": QColor("#FEF3C7"),
                "star_pen": QColor("#92400E"),
                "star_fill": QColor("#FBBF24"),
                "ring": (QColor("#FDE68A"), QColor("#F59E0B"), QColor("#DDD6FE")),
                "close_hover_bg": QColor(251, 191, 36, 82),
                "close_hover_fg": QColor("#78350F"),
                "title": QColor("#92400E"),
                "msg": QColor("#57534E"),
            },
            "warning": {
                "shadow_rgb": (217, 119, 6),
                "shadow_boost": 8,
                "bg": (QColor(255, 252, 235, 250), QColor(254, 243, 199, 246), QColor(255, 237, 213, 244)),
                "border": QColor("#f59e0b"),
                "border_w": 1.9,
                "stripe": (QColor("#f59e0b"), QColor("#d97706")),
                "aura1": QColor(245, 158, 11, 56),
                "aura2": QColor(251, 146, 60, 38),
                "stars": ("#d97706", "#f59e0b", "#fbbf24", "#ea580c"),
                "crest_end": QColor("#FDE68A"),
                "star_pen": QColor("#92400E"),
                "star_fill": QColor("#F59E0B"),
                "ring": (QColor("#FDE68A"), QColor("#F59E0B"), QColor("#D97706")),
                "close_hover_bg": QColor(245, 158, 11, 78),
                "close_hover_fg": QColor("#78350F"),
                "title": QColor("#92400E"),
                "msg": QColor("#78350F"),
            },
            "critical": {
                "shadow_rgb": (190, 18, 60),
                "shadow_boost": 10,
                "bg": (QColor(255, 245, 246, 250), QColor(255, 228, 230, 246), QColor(254, 205, 211, 244)),
                "border": QColor("#e11d48"),
                "border_w": 2.0,
                "stripe": (QColor("#e11d48"), QColor("#be123c")),
                "aura1": QColor(244, 63, 94, 54),
                "aura2": QColor(225, 29, 72, 34),
                "stars": ("#e11d48", "#fb7185", "#be123c", "#f43f5e"),
                "crest_end": QColor("#FECDD3"),
                "star_pen": QColor("#9F1239"),
                "star_fill": QColor("#E11D48"),
                "ring": (QColor("#FDA4AF"), QColor("#E11D48"), QColor("#9F1239")),
                "close_hover_bg": QColor(244, 63, 94, 78),
                "close_hover_fg": QColor("#881337"),
                "title": QColor("#9F1239"),
                "msg": QColor("#881337"),
            },
        }
        pal = palettes.get(self.kind, palettes["normal"])
        sr, sg, sb = pal["shadow_rgb"]

        # Soft layered shadow matching light-starry Gemini cards (kept inside widget margin)
        for spread, alpha in ((6.0, 16), (4.0, 24), (2.0, 34)):
            sh = card.adjusted(-spread, -spread * 0.4 + 1.5, spread, spread * 0.8 + 1.5)
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(sr, sg, sb, min(255, alpha + pal["shadow_boost"])))
            painter.drawRoundedRect(sh, 18.0 + spread * 0.5, 18.0 + spread * 0.5)

        # Translucent pearl-starry surface tailored to kind
        bg_grad = QLinearGradient(card.topLeft(), card.bottomRight())
        bg_grad.setColorAt(0.0, pal["bg"][0])
        bg_grad.setColorAt(0.55, pal["bg"][1])
        bg_grad.setColorAt(1.0, pal["bg"][2])

        painter.setBrush(bg_grad)
        painter.setPen(QPen(pal["border"], pal["border_w"]))
        painter.drawRoundedRect(card, 18.0, 18.0)

        # Subtle inner specular rim, semantic accent bar & pastel starlight glow
        painter.save()
        clip = QPainterPath()
        clip.addRoundedRect(card.adjusted(1.0, 1.0, -1.0, -1.0), 17.0, 17.0)
        painter.setClipPath(clip)

        aura_r = QRadialGradient(card.left() + 48.0, card.center().y(), 110.0)
        aura_r.setColorAt(0.0, pal["aura1"])
        aura_r.setColorAt(1.0, QColor(255, 255, 255, 0))
        painter.fillRect(card, aura_r)

        aura_r2 = QRadialGradient(card.right() - 28.0, card.top() + 20.0, 96.0)
        aura_r2.setColorAt(0.0, pal["aura2"])
        aura_r2.setColorAt(1.0, QColor(255, 255, 255, 0))
        painter.fillRect(card, aura_r2)

        if pal["stripe"] is not None:
            st_grad = QLinearGradient(card.left(), card.top(), card.left(), card.bottom())
            st_grad.setColorAt(0.0, pal["stripe"][0])
            st_grad.setColorAt(1.0, pal["stripe"][1])
            painter.fillRect(QRectF(card.left(), card.top(), 4.5, card.height()), st_grad)

        painter.setPen(QPen(QColor(255, 255, 255, 200), 1.1))
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.drawRoundedRect(card.adjusted(1.5, 1.5, -1.5, -1.5), 16.5, 16.5)

        # 4-point mini crystal stars in corners
        sc = pal["stars"]
        stars = (
            (card.right() - 48.0, card.top() + 18.0, 6.2, QColor(sc[0])),
            (card.right() - 22.0, card.bottom() - 20.0, 5.2, QColor(sc[1])),
            (card.left() + 66.0, card.top() + 18.0, 4.4, QColor(sc[2])),
            (card.left() + 16.0, card.bottom() - 16.0, 4.0, QColor(sc[3])),
        )
        painter.setPen(Qt.PenStyle.NoPen)
        for sx, sy, sr, scol in stars:
            painter.setBrush(scol)
            painter.drawPath(_build_star_path(sx, sy, sr))
        painter.restore()

        # Left circular 48x48 portrait avatar / star crest
        logo_size = 48.0
        logo_rect = QRectF(
            card.left() + 16.0,
            card.center().y() - logo_size * 0.5,
            logo_size,
            logo_size,
        )
        crest_bg = QLinearGradient(logo_rect.topLeft(), logo_rect.bottomRight())
        crest_bg.setColorAt(0.0, QColor("#FFFFFF"))
        crest_bg.setColorAt(1.0, pal["crest_end"])
        painter.setBrush(crest_bg)
        painter.setPen(Qt.PenStyle.NoPen)
        painter.drawEllipse(logo_rect)

        avatar_rect = logo_rect.adjusted(1.5, 1.5, -1.5, -1.5)
        inner_logo = logo_rect.adjusted(5.0, 5.0, -5.0, -5.0)
        if self._logo_pixmap is not None and not self._logo_pixmap.isNull():
            painter.save()
            lclip = QPainterPath()
            lclip.addEllipse(avatar_rect)
            painter.setClipPath(lclip)
            target_px = max(1, int(round(avatar_rect.width() * 2.5)))
            scaled = self._logo_pixmap.scaled(
                target_px,
                target_px,
                Qt.AspectRatioMode.KeepAspectRatioByExpanding,
                Qt.TransformationMode.SmoothTransformation,
            )
            sx = max(0.0, (scaled.width() - target_px) * 0.5)
            sy = max(0.0, (scaled.height() - target_px) * 0.5)
            painter.drawPixmap(avatar_rect, scaled, QRectF(sx, sy, target_px, target_px))
            painter.restore()
        else:
            cx, cy = inner_logo.center().x(), inner_logo.center().y()
            painter.setPen(QPen(pal["star_pen"], 1.2))
            painter.setBrush(pal["star_fill"])
            painter.drawPath(_build_star_path(cx, cy, 13.0, 4.6))

        # Subtle starry ring border framing the circular badge
        ring_grad = QLinearGradient(logo_rect.topLeft(), logo_rect.bottomRight())
        ring_grad.setColorAt(0.0, pal["ring"][0])
        ring_grad.setColorAt(0.5, pal["ring"][1])
        ring_grad.setColorAt(1.0, pal["ring"][2])
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.setPen(QPen(ring_grad, 1.8))
        painter.drawEllipse(logo_rect)
        painter.setPen(QPen(QColor(255, 255, 255, 185), 0.9))
        painter.drawEllipse(logo_rect.adjusted(1.2, 1.2, -1.2, -1.2))

        # Close 'x' button (subtle top-right)
        cbtn = self.close_btn_rect()
        if self._close_hovered:
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(pal["close_hover_bg"])
            painter.drawEllipse(cbtn)
        cc = cbtn.center()
        painter.setPen(
            QPen(
                QColor("#64748B") if not self._close_hovered else pal["close_hover_fg"],
                1.5,
                Qt.PenStyle.SolidLine,
                Qt.PenCapStyle.RoundCap,
            )
        )
        painter.drawLine(QPointF(cc.x() - 3.8, cc.y() - 3.8), QPointF(cc.x() + 3.8, cc.y() + 3.8))
        painter.drawLine(QPointF(cc.x() + 3.8, cc.y() - 3.8), QPointF(cc.x() - 3.8, cc.y() + 3.8))

        # Title + wrapped 2-line message (>= 11px logical font)
        text_left = logo_rect.right() + 14.0
        text_right = cbtn.left() - 8.0
        text_w = max(80.0, text_right - text_left)

        title_font = QFont(_UI_FONT)
        title_font.setPointSizeF(10.0)
        title_font.setWeight(QFont.Weight.Bold)
        painter.setFont(title_font)
        fm = QFontMetrics(title_font)
        elided_title = fm.elidedText(self.title_text, Qt.TextElideMode.ElideRight, int(text_w))
        title_rect = QRectF(text_left, card.top() + 18.0, text_w, 24.0)
        painter.setPen(pal["title"])
        painter.drawText(title_rect, Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, elided_title)

        msg_font = QFont(_UI_FONT)
        msg_font.setPointSizeF(9.0)
        painter.setFont(msg_font)
        msg_rect = QRectF(text_left, card.top() + 45.0, text_w, card.height() - 56.0)
        painter.setPen(pal["msg"])
        painter.drawText(
            msg_rect,
            Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignTop | Qt.TextFlag.TextWordWrap,
            self.message_text,
        )

        painter.restore()

    def paintEvent(self, _event) -> None:  # noqa: N802
        painter = QPainter(self)
        self.paint_card(painter, self.anim_opacity)

    def render_to_file(self, out_path: str | Path, dpr: float = 2.0) -> Path:
        out = Path(out_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        self.anim_opacity = 1.0
        self.slide_offset_y = 0.0
        img = QImage(
            int(round(self.width() * dpr)),
            int(round(self.height() * dpr)),
            QImage.Format.Format_ARGB32_Premultiplied,
        )
        img.setDevicePixelRatio(dpr)
        img.fill(Qt.GlobalColor.transparent)
        painter = QPainter(img)
        self.paint_card(painter, 1.0)
        painter.end()
        if not img.save(str(out), "PNG"):
            raise RuntimeError(f"Failed to save bubble capture to {out}")
        return out


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Gemini Cat Quota Bubble Popup")
    parser.add_argument("--title", default="")
    parser.add_argument("--message", default="")
    parser.add_argument("--kind", choices=("normal", "warning", "critical", "bonus"), default="normal")
    parser.add_argument("--logo", default="")
    parser.add_argument("--duration", type=float, default=12.0)
    parser.add_argument("--language", default="auto")
    parser.add_argument("--skip-on-fullscreen", action="store_true")
    parser.add_argument("--capture-out", default="")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    app = QApplication.instance() or QApplication(sys.argv)
    logo = args.logo
    if not logo:
        here = Path(__file__).resolve().parent
        for candidate in (
            here / "gemini-cat-avatar.png",
            here.parent / "media" / "gemini-cat-avatar.png",
            here.parent / "assets" / "icon-128.png",
        ):
            if candidate.exists():
                logo = str(candidate)
                break

    widget = QuotaBubblePopup(
        title=args.title,
        message=args.message,
        kind=args.kind,
        logo_path=logo,
        duration_sec=args.duration,
        language=args.language,
        quit_on_close=not bool(args.capture_out),
        skip_on_fullscreen=bool(args.skip_on_fullscreen),
    )
    if args.capture_out:
        widget.render_to_file(args.capture_out)
        return 0

    widget.start_popup()
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
