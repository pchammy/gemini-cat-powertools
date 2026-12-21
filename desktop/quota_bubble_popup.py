"""Standalone lightweight bottom-right starry notification bubble for quota alerts (NO cat figure)."""

from __future__ import annotations

import argparse
import logging
from pathlib import Path
import sys

_LOG = logging.getLogger("gemini_cat.quota_popup")

from PyQt6.QtCore import QPointF, QRectF, Qt, QTimer
from PyQt6.QtGui import (
    QColor,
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

try:
    from PyQt6.QtSvg import QSvgRenderer
except Exception:  # pragma: no cover - optional fallback if QtSvg absent
    QSvgRenderer = None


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
    ) -> None:
        super().__init__()
        self.quit_on_close = bool(quit_on_close)
        lang_low = str(language or "auto").lower()
        is_en = lang_low == "en" or (lang_low == "auto" and str(sys.getdefaultencoding()).lower().startswith("en") and False)
        if lang_low == "auto":
            try:
                import locale
                loc = str((locale.getlocale() or ("",))[0] or "").lower()
                if loc and not loc.startswith(("zh", "chinese")):
                    is_en = True
            except Exception as exc:
                _LOG.debug("Locale detection failed: %s", exc)
        default_title = "✦ Gemini 5h Quota Refreshed nya!" if is_en else "✦ Gemini 5小时额度刷新啦喵！"
        default_msg = (
            "Weekly pool still has plenty of room, and your 5h quota is refilled — time to Vibe Code nya ✨"
            if is_en
            else "7天大池子还很充足，5小时额度已经补满可以继续 Vibe Coding 啦喵 ✨"
        )
        self.title_text = str(title or default_title)
        self.message_text = str(message or default_msg)
        self.kind = "bonus" if str(kind).lower() == "bonus" else "normal"
        self.logo_path = str(logo_path or "")
        self.duration_sec = max(1.0, float(duration_sec or 12.0))

        self.anim_opacity = 0.0
        self.slide_offset_y = 18.0
        self._elapsed_ms = 0
        self._closing = False
        self._close_elapsed_ms = 0
        self._hovered = False
        self._close_hovered = False

        self._logo_pixmap: QPixmap | None = None
        self._svg_renderer = None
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

    def _load_logo(self) -> None:
        self._logo_pixmap = None
        self._svg_renderer = None
        if not self.logo_path:
            return
        p = Path(self.logo_path)
        if not p.exists():
            return
        if p.suffix.lower() == ".svg":
            if QSvgRenderer is not None:
                renderer = QSvgRenderer(str(p))
                if renderer.isValid():
                    self._svg_renderer = renderer
                    return
        pix = QPixmap(str(p))
        if not pix.isNull():
            self._logo_pixmap = pix

    def card_rect(self) -> QRectF:
        return QRectF(self.SHADOW_PAD, self.SHADOW_PAD + self.slide_offset_y, self.CARD_W, self.CARD_H)

    def close_btn_rect(self) -> QRectF:
        c = self.card_rect()
        return QRectF(c.right() - 30.0, c.top() + 10.0, 20.0, 20.0)

    def position_bottom_right(self) -> None:
        screen = QApplication.primaryScreen()
        if screen is None:
            return
        avail = screen.availableGeometry()
        x = avail.right() - self.CARD_W - 18 - self.SHADOW_PAD
        y = avail.bottom() - self.CARD_H - 16 - self.SHADOW_PAD
        self.move(max(avail.left(), x), max(avail.top(), y))

    def start_popup(self) -> None:
        self.position_bottom_right()
        self.show()
        self._tick_timer.start()

    def _on_tick(self) -> None:
        if not self._closing:
            self._elapsed_ms += 16
            intro_p = min(1.0, self._elapsed_ms / 260.0)
            ease = 1.0 - (1.0 - intro_p) ** 3
            self.anim_opacity = ease
            self.slide_offset_y = 18.0 * (1.0 - ease)
            if not self._hovered and self._elapsed_ms >= int(self.duration_sec * 1000):
                self._closing = True
                self._close_elapsed_ms = 0
        else:
            self._close_elapsed_ms += 16
            out_p = min(1.0, self._close_elapsed_ms / 280.0)
            self.anim_opacity = max(0.0, 1.0 - out_p)
            self.slide_offset_y = 10.0 * out_p
            if out_p >= 1.0:
                self._tick_timer.stop()
                self.close()
                if self.quit_on_close:
                    QApplication.quit()
                return
        self.update()

    def enterEvent(self, event) -> None:  # noqa: N802
        self._hovered = True
        super().enterEvent(event)

    def leaveEvent(self, event) -> None:  # noqa: N802
        self._hovered = False
        self._close_hovered = False
        self.update()
        super().leaveEvent(event)

    def mouseMoveEvent(self, event) -> None:  # noqa: N802
        over_close = self.close_btn_rect().contains(event.position())
        if over_close != self._close_hovered:
            self._close_hovered = over_close
            self.setCursor(Qt.CursorShape.PointingHandCursor if over_close else Qt.CursorShape.ArrowCursor)
            self.update()
        super().mouseMoveEvent(event)

    def mousePressEvent(self, event) -> None:  # noqa: N802
        if event.button() == Qt.MouseButton.LeftButton:
            if self.close_btn_rect().contains(event.position()):
                self._closing = True
                self._close_elapsed_ms = 220
                self.update()
                event.accept()
                return
        super().mousePressEvent(event)

    def paint_card(self, painter: QPainter, opacity: float = 1.0) -> None:
        painter.save()
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)
        painter.setOpacity(max(0.0, min(1.0, opacity)))

        card = self.card_rect()
        is_bonus = self.kind == "bonus"

        # Soft layered shadow matching light-starry Gemini cards
        for spread, alpha in ((7.0, 16), (4.5, 24), (2.0, 34)):
            sh = card.adjusted(-spread, -spread * 0.5 + 2.0, spread, spread + 2.0)
            sh_color = QColor(124, 58, 237, alpha) if not is_bonus else QColor(217, 119, 6, alpha)
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(sh_color)
            painter.drawRoundedRect(sh, 18.0 + spread * 0.5, 18.0 + spread * 0.5)

        # Translucent pearl-lavender starry surface
        bg_grad = QLinearGradient(card.topLeft(), card.bottomRight())
        if is_bonus:
            bg_grad.setColorAt(0.0, QColor(255, 253, 244, 248))
            bg_grad.setColorAt(0.55, QColor(250, 245, 255, 245))
            bg_grad.setColorAt(1.0, QColor(253, 242, 248, 243))
        else:
            bg_grad.setColorAt(0.0, QColor(255, 255, 255, 248))
            bg_grad.setColorAt(0.55, QColor(245, 243, 255, 244))
            bg_grad.setColorAt(1.0, QColor(238, 242, 255, 242))

        painter.setBrush(bg_grad)
        border_col = QColor("#fbbf24") if is_bonus else QColor("#c4b5fd")
        painter.setPen(QPen(border_col, 1.6))
        painter.drawRoundedRect(card, 18.0, 18.0)

        # Subtle inner specular rim & pastel starlight glow
        painter.save()
        clip = QPainterPath()
        clip.addRoundedRect(card.adjusted(1.0, 1.0, -1.0, -1.0), 17.0, 17.0)
        painter.setClipPath(clip)

        aura_r = QRadialGradient(card.left() + 48.0, card.center().y(), 110.0)
        aura_r.setColorAt(0.0, QColor(251, 191, 36, 46) if is_bonus else QColor(167, 139, 250, 38))
        aura_r.setColorAt(1.0, QColor(255, 255, 255, 0))
        painter.fillRect(card, aura_r)

        aura_r2 = QRadialGradient(card.right() - 28.0, card.top() + 20.0, 96.0)
        aura_r2.setColorAt(0.0, QColor(244, 114, 182, 34))
        aura_r2.setColorAt(1.0, QColor(255, 255, 255, 0))
        painter.fillRect(card, aura_r2)

        painter.setPen(QPen(QColor(255, 255, 255, 200), 1.1))
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.drawRoundedRect(card.adjusted(1.5, 1.5, -1.5, -1.5), 16.5, 16.5)

        # 4-point mini crystal stars in corners
        stars = (
            (card.right() - 48.0, card.top() + 18.0, 6.2, QColor("#fbbf24")),
            (card.right() - 22.0, card.bottom() - 20.0, 5.2, QColor("#a78bfa")),
            (card.left() + 66.0, card.top() + 18.0, 4.4, QColor("#38bdf8")),
            (card.left() + 16.0, card.bottom() - 16.0, 4.0, QColor("#f472b6")),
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
        crest_bg.setColorAt(1.0, QColor("#FEF3C7") if is_bonus else QColor("#EDE9FE"))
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
        elif self._svg_renderer is not None:
            painter.save()
            lclip = QPainterPath()
            lclip.addEllipse(inner_logo)
            painter.setClipPath(lclip)
            self._svg_renderer.render(painter, inner_logo)
            painter.restore()
        else:
            cx, cy = inner_logo.center().x(), inner_logo.center().y()
            painter.setPen(QPen(QColor("#6D28D9"), 1.2))
            painter.setBrush(QColor("#FBBF24") if is_bonus else QColor("#A78BFA"))
            painter.drawPath(_build_star_path(cx, cy, 13.0, 4.6))

        # Subtle starry gold/lavender ring border framing the circular badge
        ring_grad = QLinearGradient(logo_rect.topLeft(), logo_rect.bottomRight())
        if is_bonus:
            ring_grad.setColorAt(0.0, QColor("#FDE68A"))
            ring_grad.setColorAt(0.55, QColor("#F59E0B"))
            ring_grad.setColorAt(1.0, QColor("#DDD6FE"))
        else:
            ring_grad.setColorAt(0.0, QColor("#FDE68A"))
            ring_grad.setColorAt(0.45, QColor("#C4B5FD"))
            ring_grad.setColorAt(1.0, QColor("#8B5CF6"))
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.setPen(QPen(ring_grad, 1.8))
        painter.drawEllipse(logo_rect)
        painter.setPen(QPen(QColor(255, 255, 255, 185), 0.9))
        painter.drawEllipse(logo_rect.adjusted(1.2, 1.2, -1.2, -1.2))

        # Close 'x' button (subtle top-right)
        cbtn = self.close_btn_rect()
        if self._close_hovered:
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(196, 181, 253, 95))
            painter.drawEllipse(cbtn)
        cc = cbtn.center()
        painter.setPen(QPen(QColor("#64748B") if not self._close_hovered else QColor("#312E81"), 1.5, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        painter.drawLine(QPointF(cc.x() - 3.8, cc.y() - 3.8), QPointF(cc.x() + 3.8, cc.y() + 3.8))
        painter.drawLine(QPointF(cc.x() + 3.8, cc.y() - 3.8), QPointF(cc.x() - 3.8, cc.y() + 3.8))

        # Title + wrapped 2-line message
        text_left = logo_rect.right() + 14.0
        text_right = cbtn.left() - 8.0
        text_w = max(80.0, text_right - text_left)

        title_font = QFont("Microsoft YaHei UI", 10, QFont.Weight.Bold)
        painter.setFont(title_font)
        fm = QFontMetrics(title_font)
        elided_title = fm.elidedText(self.title_text, Qt.TextElideMode.ElideRight, int(text_w))
        title_rect = QRectF(text_left, card.top() + 18.0, text_w, 24.0)
        painter.setPen(QColor("#92400E") if is_bonus else QColor("#312E81"))
        painter.drawText(title_rect, Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, elided_title)

        msg_font = QFont("Microsoft YaHei UI", 8)
        msg_font.setPointSizeF(8.8)
        painter.setFont(msg_font)
        msg_rect = QRectF(text_left, card.top() + 45.0, text_w, card.height() - 56.0)
        painter.setPen(QColor("#475569"))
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
    parser.add_argument("--kind", choices=("normal", "bonus"), default="normal")
    parser.add_argument("--logo", default="")
    parser.add_argument("--duration", type=float, default=12.0)
    parser.add_argument("--language", default="auto")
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
            here.parent / "assets" / "logo.svg",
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
    )
    if args.capture_out:
        widget.render_to_file(args.capture_out)
        return 0

    widget.start_popup()
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
