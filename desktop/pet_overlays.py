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
_OPTIONAL_PROP_CACHE: dict[str, QPixmap | None] = {}
_FINGER_MAX_LEN = (34.0, 40.0, 42.0, 40.0, 35.0)
_FINGER_BASE_R = (5.1, 4.5, 4.6, 4.3, 3.9)
_FINGER_TIP_R = (4.1, 3.7, 3.8, 3.5, 3.2)
_SKIN_INK = QColor("#6d4d6d")


def _resolve_hand_style(manifest: dict[str, Any] | None) -> dict[str, Any]:
    geom = (manifest or {}).get("geometry") or {}
    hs = geom.get("handStyle") or {}
    stops = (
        hs.get("skinStops")
        if isinstance(hs.get("skinStops"), (list, tuple)) and len(hs.get("skinStops")) >= 3
        else ("#fff3ee", "#fde6dc", "#fad3c8")
    )
    blush = (
        hs.get("blushRgb")
        if isinstance(hs.get("blushRgb"), (list, tuple)) and len(hs.get("blushRgb")) >= 3
        else (244, 143, 177)
    )
    return {
        "skin_stops": (str(stops[0]), str(stops[1]), str(stops[2])),
        "blush_rgb": (int(blush[0]), int(blush[1]), int(blush[2])),
        "ink_color": str(hs.get("inkColor") or "#6d4d6d"),
        "cuff_color": str(hs.get("cuffColor") or "#ffffff"),
        "cuff_ink": str(hs.get("cuffInk") or "#56416c"),
        "finger_scale": float(hs.get("fingerScale") or 1.0),
        "wrist_offset": float(hs.get("wristOffset") or 0.0),
    }


def _draw_lace_cuff_collar(
    painter: QPainter,
    proj: _StageProj,
    wx: float,
    wy: float,
    fx: float,
    fy: float,
    hand_style: dict[str, Any],
    *,
    half_span: float = 13.5,
) -> None:
    sc = proj.sc
    fs = float(hand_style["finger_scale"])
    nx, ny = -fy, fx
    painter.save()
    painter.setBrush(QColor(hand_style["cuff_color"]))
    painter.setPen(QPen(QColor(hand_style["cuff_ink"]), max(0.70, 1.05 * sc)))
    step = (half_span * fs) / 2.2
    bead_r = 4.0 * sc * fs
    for li in range(-2, 3):
        cx = wx + nx * (li * step) - fx * 1.2
        cy = wy + ny * (li * step) - fy * 1.2
        painter.drawEllipse(proj.pt(cx, cy), bead_r, bead_r)
    painter.restore()


def _load_optional_prop_pixmap(stem: str) -> QPixmap | None:
    if stem in _OPTIONAL_PROP_CACHE:
        return _OPTIONAL_PROP_CACHE[stem]
    for ext in (".webp", ".png"):
        p = _PLUGIN_ROOT / "media" / f"{stem}{ext}"
        if p.exists():
            pix = QPixmap(str(p))
            if not pix.isNull():
                _OPTIONAL_PROP_CACHE[stem] = pix
                return pix
    _OPTIONAL_PROP_CACHE[stem] = None
    return None


def _bilerp_quad(quad: tuple[tuple[float, float], ...], u: float, v: float) -> tuple[float, float]:
    tl, tr, br, bl = quad
    top_x = tl[0] + (tr[0] - tl[0]) * u
    top_y = tl[1] + (tr[1] - tl[1]) * u
    bot_x = bl[0] + (br[0] - bl[0]) * u
    bot_y = bl[1] + (br[1] - bl[1]) * u
    return (top_x + (bot_x - top_x) * v, top_y + (bot_y - top_y) * v)


def _pt_tuple(val: Any, fallback: tuple[float, float]) -> tuple[float, float]:
    if isinstance(val, (list, tuple)) and len(val) >= 2:
        return (float(val[0]), float(val[1]))
    return fallback


def _poly_tuples(val: Any, fallback: tuple[tuple[float, float], ...]) -> tuple[tuple[float, float], ...]:
    if isinstance(val, (list, tuple)) and len(val) >= 3:
        return tuple((float(p[0]), float(p[1])) for p in val)
    return fallback


def draw_crystal_star(
    painter: QPainter,
    cx: float,
    cy: float,
    r: float,
    rot_rad: float,
    palette_idx: int,
    alpha: float,
) -> None:
    """Draw a crisp faceted 4-point crystal star."""
    if r < 1.2 or alpha <= 0.02:
        return
    inner_r = r * 0.28
    cos_r = math.cos(rot_rad)
    sin_r = math.sin(rot_rad)

    def rot_pt(x: float, y: float) -> QPointF:
        return QPointF(cx + x * cos_r - y * sin_r, cy + x * sin_r + y * cos_r)

    tips = (rot_pt(0, -r), rot_pt(r * 0.92, 0), rot_pt(0, r), rot_pt(-r * 0.92, 0))
    mids = (
        rot_pt(inner_r, -inner_r),
        rot_pt(inner_r, inner_r),
        rot_pt(-inner_r, inner_r),
        rot_pt(-inner_r, -inner_r),
    )
    center = QPointF(cx, cy)
    pal = STAR_PALETTES[palette_idx % len(STAR_PALETTES)]

    painter.save()
    painter.setPen(Qt.PenStyle.NoPen)
    for k in range(4):
        c1 = QColor(pal[k])
        c2 = QColor(
            min(255, round(c1.red() * 1.12 + 30)),
            min(255, round(c1.green() * 1.12 + 30)),
            min(255, round(c1.blue() * 1.12 + 30)),
        )
        c1.setAlphaF(max(0.0, min(1.0, alpha * 0.92)))
        c2.setAlphaF(max(0.0, min(1.0, alpha * 0.96)))

        tri1 = QPainterPath(center)
        tri1.lineTo(mids[(k + 3) % 4])
        tri1.lineTo(tips[k])
        tri1.closeSubpath()
        painter.fillPath(tri1, c2)

        tri2 = QPainterPath(center)
        tri2.lineTo(tips[k])
        tri2.lineTo(mids[k])
        tri2.closeSubpath()
        painter.fillPath(tri2, c1)
    painter.restore()


def _make_starry_gradient(rect: QRectF, kind: str = "normal") -> QLinearGradient:
    """Apple-style luminous Liquid Glass translucent fill."""
    grad = QLinearGradient(rect.topLeft(), rect.bottomRight())
    if kind == "happy":
        grad.setColorAt(0.0, QColor(255, 255, 255, 208))
        grad.setColorAt(0.55, QColor(252, 246, 252, 174))
        grad.setColorAt(1.0, QColor(244, 248, 255, 188))
    elif kind == "cozy":
        grad.setColorAt(0.0, QColor(255, 254, 250, 208))
        grad.setColorAt(0.58, QColor(254, 247, 226, 172))
        grad.setColorAt(1.0, QColor(245, 248, 255, 188))
    else:
        grad.setColorAt(0.0, QColor(255, 255, 255, 206))
        grad.setColorAt(0.52, QColor(244, 248, 255, 168))
        grad.setColorAt(1.0, QColor(255, 250, 255, 188))
    return grad


def _draw_starry_card(
    painter: QPainter,
    rect: QRectF,
    radius: float,
    *,
    kind: str = "normal",
    border_width: float = 1.0,
) -> QColor:
    """Paint luminous Liquid Glass rounded pane with dual specular rims and top sheen."""
    border_col = QColor(255, 255, 255, 214)
    painter.save()
    # Hairline outer slate contact edge so translucent white glass reads cleanly on light #f4f6fb
    painter.setBrush(Qt.BrushStyle.NoBrush)
    painter.setPen(QPen(QColor(15, 23, 42, 28), 1.0))
    painter.drawRoundedRect(rect.adjusted(-0.5, 0.5, 0.5, 1.0), radius + 0.5, radius + 0.5)

    painter.setBrush(_make_starry_gradient(rect, kind))
    painter.setPen(QPen(border_col, max(0.9, min(1.25, border_width))))
    painter.drawRoundedRect(rect, radius, radius)

    # Subtle glossy upper sheen band (clipped to rounded pane)
    clip = QPainterPath()
    clip.addRoundedRect(rect.adjusted(1.0, 1.0, -1.0, -1.0), max(1.0, radius - 1.0), max(1.0, radius - 1.0))
    painter.setClipPath(clip, Qt.ClipOperation.IntersectClip)
    sheen_r = QRectF(rect.left(), rect.top(), rect.width(), rect.height() * 0.48)
    sheen = QLinearGradient(sheen_r.topLeft(), sheen_r.bottomLeft())
    sheen.setColorAt(0.0, QColor(255, 255, 255, 118))
    sheen.setColorAt(1.0, QColor(255, 255, 255, 0))
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(sheen)
    painter.drawRect(sheen_r)

    # Dual specular inner top/edge highlight
    painter.setBrush(Qt.BrushStyle.NoBrush)
    painter.setPen(QPen(QColor(255, 255, 255, 236), 1.1))
    painter.drawLine(
        QPointF(rect.left() + radius * 0.65, rect.top() + 1.0),
        QPointF(rect.right() - radius * 0.65, rect.top() + 1.0),
    )
    painter.restore()
    return border_col


@dataclass
class _StageProj:
    """Coordinate projection and rig metadata helper for stage overlays."""

    sw: float
    sh: float
    zoom_x: float
    zoom_y: float
    cx: float
    cy: float
    px_scale_x: float
    px_scale_y: float
    sc: float
    ui_s: float
    geom: dict[str, Any]
    pivots: dict[str, Any]
    sim: Any
    layer_pixmaps: dict[str, tuple[QPixmap, tuple[int, int, int, int]]]
    frame: dict[str, Any]
    hip_anchor: tuple[float, float]
    neck_anchor: tuple[float, float]
    head_pv: tuple[float, float]
    desk_kb_quad: tuple[tuple[float, float], ...]
    squash_anchor_y: float = 756.0
    stage_top: float = 0.0
    depths: dict[str, float] = field(default_factory=dict)

    @classmethod
    def from_stage(
        cls,
        stage_rect: QRectF,
        sim: Any,
        manifest: dict[str, Any],
        layer_pixmaps: dict[str, tuple[QPixmap, tuple[int, int, int, int]]],
        frame: dict[str, Any],
        scale_factor: float,
    ) -> _StageProj:
        sw, sh = max(1.0, stage_rect.width()), max(1.0, stage_rect.height())
        zoom_x, zoom_y, cx, cy = sim.get_camera_projection(sw, sh)
        px_sx = (sw * 0.5 * zoom_x) / 512.0
        px_sy = (sh * 0.5 * zoom_y) / 512.0
        geom = manifest.get("geometry") or {}
        pivots = manifest.get("pivots") or {}
        return cls(
            sw=sw,
            sh=sh,
            zoom_x=zoom_x,
            zoom_y=zoom_y,
            cx=cx,
            cy=cy,
            px_scale_x=px_sx,
            px_scale_y=px_sy,
            sc=min(px_sx, px_sy),
            ui_s=max(0.4, float(scale_factor)),
            geom=geom,
            pivots=pivots,
            sim=sim,
            layer_pixmaps=layer_pixmaps,
            frame=frame,
            hip_anchor=_pt_tuple(geom.get("hipAnchor"), (512.0, 745.0)),
            neck_anchor=_pt_tuple(geom.get("neckAnchor"), (512.0, 418.0)),
            head_pv=_pt_tuple(pivots.get("head_base"), (512.0, 408.0)),
            desk_kb_quad=_poly_tuples(geom.get("deskKbQuad"), DEFAULT_DESK_KB_QUAD),
            squash_anchor_y=float(geom.get("squashAnchorY", geom.get("deskCutY", 756.0))),
            stage_top=float(stage_rect.top()),
            depths={str(k): float(v) for k, v in (manifest.get("layerDepths") or {}).items()},
        )

    def to_px_x(self, bx: float) -> float:
        return (((bx - self.cx) / 512.0) * self.zoom_x * 0.5 + 0.5) * self.sw

    def to_px_y(self, by: float) -> float:
        return (((by - self.cy) / 512.0) * self.zoom_y * 0.5 + 0.5) * self.sh

    def pt(self, bx: float, by: float) -> QPointF:
        return QPointF(self.to_px_x(bx), self.to_px_y(by))

    def project_head_point(
        self,
        bx: float,
        by: float,
        *,
        z: float | None = None,
        layer_name: str | None = None,
        rot_deg: float = 0.0,
        piv: tuple[float, float] | None = None,
    ) -> tuple[float, float]:
        """Exact mirror of ArtMeshDeformer._warp_head_pts returning widget-local (px_x, px_y)."""
        x, y = float(bx), float(by)
        if abs(rot_deg) > 1e-4 and piv is not None:
            rad = math.radians(rot_deg)
            c, s = math.cos(rad), math.sin(rad)
            dx, dy = x - piv[0], y - piv[1]
            x, y = piv[0] + dx * c - dy * s, piv[1] + dx * s + dy * c

        look_x = max(-1.2, min(1.2, float(self.frame.get("look_x", 0.0))))
        look_y = max(-1.2, min(1.2, float(self.frame.get("look_y", 0.0))))
        z_depth = float(z) if z is not None else float(self.depths.get(layer_name or "", 0.24))
        head_rot = max(-9.5, min(9.5, float(self.frame.get("head_rot_deg", 0.0))))
        collar_pin = max(0.0, min(1.0, (float(self.neck_anchor[1]) + 6.0 - y) / 48.0))
        hb_raw = max(0.0, min(1.0, (float(self.neck_anchor[1]) + 40.0 - y) / 56.0))
        head_blend = hb_raw * hb_raw * (3.0 - 2.0 * hb_raw)
        yaw_rad = max(-0.22, min(0.22, look_x * 0.16))
        pitch_rad = max(-0.16, min(0.16, look_y * 0.12))
        cx, cy = self.head_pv
        fx = 1.0 + (math.cos(yaw_rad * 0.65) - 1.0) * head_blend
        fy = 1.0 + (math.cos(pitch_rad * 0.65) - 1.0) * head_blend
        x = cx + (x - cx) * fx + math.sin(yaw_rad) * z_depth * 30.0 * collar_pin
        y = cy + (y - cy) * fy + math.sin(pitch_rad) * z_depth * 20.0 * collar_pin

        eff_rot = head_rot * head_blend
        if abs(eff_rot) > 1e-4:
            hr = math.radians(eff_rot)
            ch, sh = math.cos(hr), math.sin(hr)
            dx, dy = x - cx, y - cy
            x, y = cx + dx * ch - dy * sh, cy + dx * sh + dy * ch

        btx = float(self.frame.get("body_tx", 0.0)) * 0.65
        bty = float(self.frame.get("body_ty", 0.0)) * 0.70
        htx = max(-7.5, min(7.5, float(self.frame.get("head_tx", 0.0)) - btx))
        hty = max(-5.0, min(7.0, float(self.frame.get("head_ty", 0.0)) - bty))
        x += btx + htx * head_blend
        y += bty + hty * head_blend

        ms = self.frame.get("milestone") or {}
        hs = float(ms.get("head_scale", 1.0))
        bs = float(ms.get("body_scale", 1.0))
        neck_shift_y = (self.neck_anchor[1] - self.hip_anchor[1]) * (bs - 1.0)
        if abs(hs - 1.0) > 1e-3:
            nx, ny = self.neck_anchor
            x = nx + (x - nx) * hs
            y = ny + (y - ny) * hs
        y += neck_shift_y

        sq_x = float(self.frame.get("squash_x", 1.0))
        sq_y = float(self.frame.get("squash_y", 1.0))
        if abs(sq_x - 1.0) > 1e-3 or abs(sq_y - 1.0) > 1e-3:
            ax, ay = self.hip_anchor[0], self.squash_anchor_y
            x = ax + (x - ax) * sq_x
            y = ay + (y - ay) * sq_y
        x += float(self.frame.get("entrance_offset_x", 0.0))
        y += float(self.frame.get("entrance_hop_y", 0.0))
        return (self.to_px_x(x), self.to_px_y(y))

    def head_overlay_scale(self) -> tuple[float, float, float]:
        """Return (scale_x, scale_y, head_rot_deg) matching warped head overlays."""
        ms = self.frame.get("milestone") or {}
        hs = float(ms.get("head_scale", 1.0))
        sq_x = float(self.frame.get("squash_x", 1.0))
        sq_y = float(self.frame.get("squash_y", 1.0))
        look_x = max(-1.2, min(1.2, float(self.frame.get("look_x", 0.0))))
        look_y = max(-1.2, min(1.2, float(self.frame.get("look_y", 0.0))))
        fx = math.cos(max(-0.22, min(0.22, look_x * 0.16)) * 0.65)
        fy = math.cos(max(-0.16, min(0.16, look_y * 0.12)) * 0.65)
        head_rot = max(-9.5, min(9.5, float(self.frame.get("head_rot_deg", 0.0))))
        return (self.px_scale_x * hs * sq_x * fx, self.px_scale_y * hs * sq_y * fy, head_rot)

    def poly_path(self, pts: tuple[tuple[float, float], ...], dx: float = 0.0, dy: float = 0.0) -> QPainterPath:
        path = QPainterPath()
        if not pts:
            return path
        path.moveTo(self.to_px_x(pts[0][0] + dx), self.to_px_y(pts[0][1] + dy))
        for bx, by in pts[1:]:
            path.lineTo(self.to_px_x(bx + dx), self.to_px_y(by + dy))
        path.closeSubpath()
        return path

    def apply_transform(
        self,
        painter: QPainter,
        *,
        scale_mode: str = "none",
        include_head_warp: bool = False,
        rot_deg: float = 0.0,
        piv: tuple[float, float] | None = None,
    ) -> None:
        ms = self.frame.get("milestone") or {}
        bs = float(ms.get("body_scale", 1.0))
        hs = float(ms.get("head_scale", 1.0))
        ent_x = float(self.frame.get("entrance_offset_x", 0.0))
        ent_y = float(self.frame.get("entrance_hop_y", 0.0))
        sq_x = float(self.frame.get("squash_x", 1.0))
        sq_y = float(self.frame.get("squash_y", 1.0))
        neck_shift_y = (self.neck_anchor[1] - self.hip_anchor[1]) * (bs - 1.0)

        if abs(ent_x) > 1e-4 or abs(ent_y) > 1e-4:
            if scale_mode in ("body", "hair_back", "head"):
                painter.translate(ent_x * self.px_scale_x, ent_y * self.px_scale_y)

        if abs(sq_x - 1.0) > 1e-3 or abs(sq_y - 1.0) > 1e-3:
            ax, ay = self.to_px_x(self.hip_anchor[0]), self.to_px_y(self.squash_anchor_y)
            painter.translate(ax, ay)
            painter.scale(sq_x, sq_y)
            painter.translate(-ax, -ay)

        if scale_mode in ("body", "hair_back", "head"):
            if scale_mode in ("hair_back", "head") and abs(neck_shift_y) > 1e-3:
                painter.translate(0.0, neck_shift_y * self.px_scale_y)
            if scale_mode == "body" and abs(bs - 1.0) > 1e-3:
                ax, ay = self.to_px_x(self.hip_anchor[0]), self.to_px_y(self.hip_anchor[1])
                painter.translate(ax, ay)
                painter.scale(bs, bs)
                painter.translate(-ax, -ay)
            elif scale_mode == "head" and abs(hs - 1.0) > 1e-3:
                ax, ay = self.to_px_x(self.neck_anchor[0]), self.to_px_y(self.neck_anchor[1])
                painter.translate(ax, ay)
                painter.scale(hs, hs)
                painter.translate(-ax, -ay)

        if include_head_warp:
            hx = self.to_px_x(self.head_pv[0] + float(self.frame.get("head_tx", 0.0)))
            hy = self.to_px_y(self.head_pv[1] + float(self.frame.get("head_ty", 0.0)))
            painter.translate(hx, hy)
            painter.rotate(float(self.frame.get("head_rot_deg", 0.0)))
            painter.translate(-self.to_px_x(self.head_pv[0]), -self.to_px_y(self.head_pv[1]))

        if abs(rot_deg) > 1e-3 and piv is not None:
            px, py = self.to_px_x(piv[0]), self.to_px_y(piv[1])
            painter.translate(px, py)
            painter.rotate(rot_deg)
            painter.translate(-px, -py)

    def draw_sprite(
        self,
        painter: QPainter,
        name: str,
        *,
        tx: float = 0.0,
        ty: float = 0.0,
        alpha: float = 1.0,
        clip_poly: tuple[tuple[float, float], ...] | None = None,
    ) -> None:
        if alpha <= 0.01 or name not in self.layer_pixmaps:
            return
        pix, (ox, oy, ow, oh) = self.layer_pixmaps[name]
        painter.save()
        painter.setOpacity(painter.opacity() * max(0.0, min(1.0, alpha)))
        if clip_poly is not None:
            painter.setClipPath(self.poly_path(clip_poly, tx, ty))
        dest = QRectF(
            self.to_px_x(ox + tx),
            self.to_px_y(oy + ty),
            ow * self.px_scale_x,
            oh * self.px_scale_y,
        )
        painter.drawPixmap(dest, pix, QRectF(0, 0, pix.width(), pix.height()))
        painter.restore()


def _draw_clean_empty_keyboard(
    painter: QPainter,
    proj: _StageProj,
) -> None:
    """Draw desk & keyboard clipped cleanly without seated fingertip stubs."""
    fallback_clip = (
        (14.0, 754.0),
        (1010.0, 754.0),
        (1012.0, 998.0),
        (12.0, 998.0),
    )
    clip_poly = _poly_tuples(proj.geom.get("deskEmptyClip"), fallback_clip)
    proj.draw_sprite(painter, "keyboard_fg", ty=0.0, clip_poly=clip_poly)


def _draw_empty_gaming_chair(
    painter: QPainter,
    proj: _StageProj,
    cx_off: float,
    cy_off: float,
) -> None:
    """Render clean empty starry gaming chair without severed character fragments."""
    painter.save()
    sc = proj.sc
    empty_cfg = proj.geom.get("emptyChair")
    if isinstance(empty_cfg, dict) and "seatPoly" in empty_cfg:
        proj.draw_sprite(painter, "chair_back", tx=cx_off, ty=cy_off)
        b_poly = _poly_tuples(empty_cfg.get("backPoly"), ((340.0, 460.0), (684.0, 460.0), (704.0, 720.0), (320.0, 720.0)))
        s_poly = _poly_tuples(empty_cfg.get("seatPoly"), ((286.0, 675.0), (738.0, 675.0), (758.0, 756.0), (266.0, 756.0)))
        t_poly = _poly_tuples(empty_cfg.get("trimPoly"), ((345.0, 706.0), (679.0, 706.0), (692.0, 726.0), (332.0, 726.0)))
        a_poly = _poly_tuples(empty_cfg.get("armrestPoly"), ((355.0, 736.0), (669.0, 736.0), (669.0, 748.0), (355.0, 748.0)))

        grad = QLinearGradient(proj.pt(540.0 + cx_off, 460.0 + cy_off), proj.pt(820.0 + cx_off, 760.0 + cy_off))
        grad.setColorAt(0.0, QColor(54, 59, 100))
        grad.setColorAt(1.0, QColor(29, 34, 65))
        painter.setBrush(grad)
        painter.setPen(QPen(QColor(28, 24, 54), max(1.1, 2.0 * sc)))
        for pts in (b_poly, s_poly):
            painter.drawPath(proj.poly_path(pts, cx_off, cy_off))

        painter.setBrush(QColor(221, 214, 254))
        painter.setPen(QPen(QColor(46, 48, 96, 150), max(0.7, 1.1 * sc)))
        painter.drawPath(proj.poly_path(t_poly, cx_off, cy_off))

        caster_clip = empty_cfg.get("casterClip")
        if isinstance(caster_clip, (list, tuple)) and len(caster_clip) >= 3:
            c_pts = _poly_tuples(caster_clip, ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)))
            proj.draw_sprite(painter, "torso_body", tx=cx_off, ty=cy_off, clip_poly=c_pts)

        painter.setBrush(QColor(229, 218, 252))
        painter.setPen(QPen(QColor(48, 35, 78), max(0.9, 1.5 * sc)))
        painter.drawPath(proj.poly_path(a_poly, cx_off, cy_off))
        painter.restore()
        return

    # Legacy v2 fallback chair
    back_outer = QPainterPath()
    back_outer.moveTo(proj.pt(602 + cx_off, 570 + cy_off))
    back_outer.cubicTo(proj.pt(586 + cx_off, 420 + cy_off), proj.pt(584 + cx_off, 240 + cy_off), proj.pt(636 + cx_off, 128 + cy_off))
    back_outer.cubicTo(proj.pt(660 + cx_off, 78 + cy_off), proj.pt(700 + cx_off, 68 + cy_off), proj.pt(758 + cx_off, 70 + cy_off))
    back_outer.cubicTo(proj.pt(806 + cx_off, 72 + cy_off), proj.pt(838 + cx_off, 124 + cy_off), proj.pt(852 + cx_off, 232 + cy_off))
    back_outer.lineTo(proj.pt(810 + cx_off, 565 + cy_off))
    back_outer.closeSubpath()
    bgrad = QLinearGradient(proj.pt(590 + cx_off, 90 + cy_off), proj.pt(820 + cx_off, 550 + cy_off))
    bgrad.setColorAt(0.0, QColor(56, 58, 114))
    bgrad.setColorAt(1.0, QColor(31, 32, 72))
    painter.setBrush(bgrad)
    painter.setPen(QPen(QColor(22, 24, 56), max(1.0, 2.2 * sc)))
    painter.drawPath(back_outer)
    proj.draw_sprite(painter, "chair_back", tx=cx_off, ty=cy_off)
    painter.restore()


def _draw_perch_rim_shadow(painter: QPainter, proj: _StageProj) -> None:
    """Subtle clean soft drop shadow beneath the catgirl in compact_perch mode."""
    painter.save()
    cx = proj.to_px_x(proj.hip_anchor[0] + float(proj.frame.get("entrance_offset_x", 0.0)))
    cy = proj.to_px_y(proj.hip_anchor[1] - 32.0)
    rx = 98.0 * proj.sc
    ry = 22.0 * proj.sc
    rg = QRadialGradient(QPointF(cx, cy), rx)
    rg.setColorAt(0.0, QColor(79, 70, 229, 72))
    rg.setColorAt(0.6, QColor(167, 139, 250, 34))
    rg.setColorAt(1.0, QColor(167, 139, 250, 0))
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(rg)
    painter.drawEllipse(QPointF(cx, cy), rx, ry)
    painter.restore()


def _lerp_pt(a: tuple[float, float], b: tuple[float, float], t: float) -> tuple[float, float]:
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)


def _heatmap_color(count: int, max_count: int) -> QColor:
    if count <= 0 or max_count <= 0:
        return QColor(255, 255, 255, 240)
    t = max(0.0, min(1.0, math.log1p(count) / max(1e-6, math.log1p(max_count))))
    if t < 0.35:
        u = t / 0.35
        return QColor(round(238 + (186 - 238) * u), round(242 + (230 - 242) * u), 253, 244)
    if t < 0.72:
        u = (t - 0.35) / 0.37
        return QColor(round(186 + (244 - 186) * u), round(230 + (170 - 230) * u), round(253 + (212 - 253) * u), 246)
    u = (t - 0.72) / 0.28
    return QColor(round(244 + (251 - 244) * u), round(170 + (191 - 170) * u), round(212 + (36 - 212) * u), 250)


def _draw_collar_bell_bow(painter: QPainter, proj: _StageProj, tx: float, ty: float, t: float) -> None:
    sc = proj.sc
    bx, by = _pt_tuple(proj.geom.get("bellBow"), (512.0, 456.0))
    cx, cy = proj.to_px_x(bx + tx), proj.to_px_y(by + ty)
    painter.save()
    painter.translate(cx, cy)
    painter.rotate(math.sin(t * 3.1) * 1.6)

    pix = _load_optional_prop_pixmap("prop-bell-bow")
    if pix is not None and not pix.isNull():
        w = 72.0 * sc
        h = w * (pix.height() / max(1.0, float(pix.width())))
        painter.drawPixmap(QRectF(-w * 0.5, -h * 0.5, w, h), pix, QRectF(0, 0, pix.width(), pix.height()))
        painter.restore()
        return

    bow_grad = QLinearGradient(-16 * sc, -6 * sc, 16 * sc, 6 * sc)
    bow_grad.setColorAt(0.0, QColor(251, 113, 133))
    bow_grad.setColorAt(0.5, QColor(244, 114, 182))
    bow_grad.setColorAt(1.0, QColor(244, 63, 94))
    painter.setBrush(bow_grad)
    painter.setPen(QPen(QColor(68, 24, 62), max(0.8, 1.5 * sc)))
    for sign in (-1.0, 1.0):
        wing = QPainterPath(QPointF(0, 0))
        wing.cubicTo(QPointF(sign * 10 * sc, -11 * sc), QPointF(sign * 20 * sc, -8 * sc), QPointF(sign * 18 * sc, 2 * sc))
        wing.cubicTo(QPointF(sign * 15 * sc, 9 * sc), QPointF(sign * 7 * sc, 6 * sc), QPointF(0, 1 * sc))
        wing.closeSubpath()
        painter.drawPath(wing)

    bell_r = 7.5 * sc
    bgrad = QRadialGradient(QPointF(-2 * sc, 5 * sc), bell_r * 1.3)
    bgrad.setColorAt(0.0, QColor(254, 249, 195))
    bgrad.setColorAt(0.55, QColor(250, 204, 21))
    bgrad.setColorAt(1.0, QColor(217, 119, 6))
    painter.setBrush(bgrad)
    painter.setPen(QPen(QColor(113, 63, 18), max(0.8, 1.4 * sc)))
    painter.drawEllipse(QPointF(0, 7.5 * sc), bell_r, bell_r)
    painter.drawLine(QPointF(-3.5 * sc, 9.5 * sc), QPointF(3.5 * sc, 9.5 * sc))
    painter.restore()


def _draw_star_hairpins(painter: QPainter, proj: _StageProj, t: float) -> None:
    hsx, hsy, head_rot = proj.head_overlay_scale()
    sc = min(hsx, hsy)
    pulse = 0.92 + 0.08 * math.sin(t * 3.4)
    hp_bump = float(proj.frame.get("hairpin_bump", 0.0))
    sr = proj.geom.get("starRibbon")
    pts = (
        (_pt_tuple(sr[0], (376.0, 154.0)), 13.5, -0.22, 0),
        (_pt_tuple(sr[1], (648.0, 154.0)), 11.5, 0.28, 1),
    ) if isinstance(sr, (list, tuple)) and len(sr) >= 2 else (
        ((376.0, 154.0), 13.5, -0.22, 0),
        ((648.0, 154.0), 11.5, 0.28, 1),
    )
    pix = _load_optional_prop_pixmap("prop-star-hairpins")
    if pix is not None and not pix.isNull():
        half_w = pix.width() * 0.5
        ph = float(pix.height())
        w_draw = 54.0 * sc
        h_draw = w_draw * (ph / max(1.0, half_w))
        for idx, ((bx, by), _r, rot, pal) in enumerate(pts):
            dy_hit = hp_bump * 0.28 if idx == 1 else hp_bump * 0.08
            px, py = proj.project_head_point(bx, by + dy_hit, z=0.28)
            painter.save()
            painter.translate(px, py)
            painter.rotate(head_rot + math.degrees(rot) * 0.45 + math.sin(t * 3.0 + idx) * 2.5)
            src_x = 0.0 if idx == 0 else half_w
            painter.drawPixmap(QRectF(-w_draw * 0.5, -h_draw * 0.42, w_draw, h_draw), pix, QRectF(src_x, 0.0, half_w, ph))
            if abs(hp_bump) > 0.8 or math.sin(t * 4.2 + idx * 1.9) > 0.72:
                draw_crystal_star(painter, 0.0, -4.0 * sc, 7.5 * sc * pulse, t * 2.0 + idx, pal, 0.94)
            painter.restore()
        return

    for idx, ((bx, by), r, rot, pal) in enumerate(pts):
        dy_hit = hp_bump * 0.28 if idx == 1 else hp_bump * 0.08
        px, py = proj.project_head_point(bx, by + dy_hit, z=0.28)
        painter.save()
        painter.translate(px, py)
        painter.rotate(head_rot)
        painter.setPen(QPen(QColor(129, 140, 248, 220), max(1.0, 2.4 * sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        painter.drawLine(QPointF(0.0, 0.0), QPointF(-6 * sc, 15 * sc))
        painter.setPen(QPen(QColor(244, 114, 182, 220), max(1.0, 2.1 * sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        painter.drawLine(QPointF(0.0, 0.0), QPointF(4 * sc, 14 * sc))
        draw_crystal_star(painter, 0.0, 0.0, r * sc * pulse, rot, pal, 0.98)
        painter.restore()


def _draw_gemini_star_ring(painter: QPainter, proj: _StageProj, t: float) -> None:
    """Luminous 4-color Gemini star-ring glow anchored at geometry.starRingCenter (Lv.4 only)."""
    hsx, hsy, head_rot = proj.head_overlay_scale()
    sc = min(hsx, hsy)
    rc = proj.geom.get("starRingCenter") or proj.geom.get("starCrown") or (496.0, 108.0)
    cx0, cy0 = _pt_tuple(rc, (496.0, 108.0))
    cx, cy = proj.project_head_point(cx0, cy0 + math.sin(t * 1.6) * 1.8, z=0.35)
    rx = 78.0 * hsx
    ry = 22.0 * hsy

    c_cyan = QColor("#38bdf8")
    c_violet = QColor("#a78bfa")
    c_pink = QColor("#f472b6")
    c_gold = QColor("#fde68a")

    painter.save()
    painter.translate(cx, cy)
    painter.rotate(head_rot - 6.0 + math.sin(t * 1.1) * 2.0)

    # Subtle radial aura (alpha <= 0.42)
    aura_r = max(rx, 64.0 * sc)
    rg = QRadialGradient(QPointF(0.0, 0.0), aura_r)
    rg.setColorAt(0.0, QColor(167, 139, 250, 74))
    rg.setColorAt(0.45, QColor(56, 189, 248, 48))
    rg.setColorAt(0.78, QColor(244, 114, 182, 26))
    rg.setColorAt(1.0, QColor(253, 230, 138, 0))
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(rg)
    painter.drawEllipse(QPointF(0.0, 0.0), rx * 1.18, ry * 1.85)

    # Outer soft glow halo ring
    glow_grad = QConicalGradient(QPointF(0.0, 0.0), (t * 28.0) % 360.0)
    for stop, col, al in (
        (0.00, c_cyan, 96),
        (0.25, c_violet, 102),
        (0.50, c_pink, 96),
        (0.75, c_gold, 102),
        (1.00, c_cyan, 96),
    ):
        gc = QColor(col)
        gc.setAlpha(al)
        glow_grad.setColorAt(stop, gc)
    painter.setBrush(Qt.BrushStyle.NoBrush)
    painter.setPen(QPen(glow_grad, max(2.2, 6.2 * sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    painter.drawEllipse(QPointF(0.0, 0.0), rx, ry)

    # Crisp luminous core 4-color orbital ring
    core_grad = QConicalGradient(QPointF(0.0, 0.0), (t * 28.0) % 360.0)
    for stop, col, al in (
        (0.00, c_cyan, 215),
        (0.25, c_violet, 225),
        (0.50, c_pink, 215),
        (0.75, c_gold, 228),
        (1.00, c_cyan, 215),
    ):
        cc = QColor(col)
        cc.setAlpha(al)
        core_grad.setColorAt(stop, cc)
    painter.setPen(QPen(core_grad, max(1.0, 2.0 * sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    painter.drawEllipse(QPointF(0.0, 0.0), rx, ry)

    # 4 small crystal stars orbiting along the ellipse
    for idx in range(4):
        ang = t * 1.05 + idx * (math.pi * 0.5)
        sx = math.cos(ang) * rx
        sy = math.sin(ang) * ry
        draw_crystal_star(painter, sx, sy, (6.8 + 1.2 * math.sin(t * 2.6 + idx)) * sc, ang * 0.5, idx % 3, 0.94)
    painter.restore()


def _draw_desk_mouse_prop(painter: QPainter, proj: _StageProj, kb_drop: float) -> None:
    if bool(proj.frame.get("simplify_props", False)):
        return
    sc = proj.sc
    track_on = bool(getattr(proj.sim, "mouse_tracking", True))
    grab_mix = max(0.0, min(1.0, float(proj.frame.get("mouse_grab_mix", 0.0)))) if track_on else 0.0
    msw_x = float(proj.frame.get("mouse_sweep_x", 0.0)) if track_on else 0.0
    msw_y = float(proj.frame.get("mouse_sweep_y", 0.0)) if track_on else 0.0
    mtilt = float(proj.frame.get("mouse_tilt_deg", 0.0)) if track_on else 0.0
    mclick = max(0.0, min(1.0, float(proj.frame.get("mouse_click_flash", 0.0)))) if track_on else 0.0

    # Synced swept mouse-pad glow & click star sparks (center matches pivoted pose_left_tap mouse)
    _rot_m, _dy_m, glow_bx, glow_by_base = compute_mouse_arm_transform(msw_x, msw_y, mclick)
    glow_by = glow_by_base + kb_drop
    if grab_mix > 0.02 or mclick > 0.02:
        gpx, gpy = proj.to_px_x(glow_bx), proj.to_px_y(glow_by)
        painter.save()
        pad_r_x, pad_r_y = 32.0 * sc, 15.0 * sc
        pad_grad = QRadialGradient(gpx, gpy, pad_r_x)
        pad_grad.setColorAt(0.0, QColor(125, 211, 252, round(108 * max(grab_mix, mclick))))
        pad_grad.setColorAt(0.65, QColor(196, 181, 253, round(58 * max(grab_mix, mclick))))
        pad_grad.setColorAt(1.0, QColor(196, 181, 253, 0))
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(pad_grad)
        painter.drawEllipse(QPointF(gpx, gpy), pad_r_x, pad_r_y)
        if mclick > 0.02:
            ring_r = (16.0 + (1.0 - mclick) * 26.0) * sc
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.setPen(QPen(QColor(244, 114, 182, round(235 * mclick)), max(1.3, 2.2 * sc)))
            painter.drawEllipse(QPointF(gpx, gpy), ring_r, ring_r * 0.62)
            draw_crystal_star(painter, gpx + 12.0 * sc, gpy - 12.0 * sc, (6.0 + 4.0 * mclick) * sc, mclick * 1.2, 2, mclick)
            draw_crystal_star(painter, gpx - 14.0 * sc, gpy - 8.0 * sc, (5.0 + 3.0 * mclick) * sc, -mclick * 1.1, 0, mclick * 0.9)
        painter.restore()

    pix = _load_optional_prop_pixmap("prop-desk-mouse")
    if pix is None or pix.isNull():
        return
    # Hand off cleanly to pose_left_tap's painted white mouse when grabbing so there is zero double-mouse ghosting
    m_alpha = max(0.0, 1.0 - grab_mix)
    if m_alpha <= 0.02:
        return
    mx0, my0 = _pt_tuple(proj.geom.get("deskMouse"), (796.0, 814.0))
    cx = proj.to_px_x(mx0 + msw_x * 0.93)
    cy = proj.to_px_y(my0 + msw_y * 0.93 + kb_drop + mclick * 3.0)
    w = 56.0 * sc
    h = w * (pix.height() / max(1.0, float(pix.width()))) * 0.92
    painter.save()
    painter.setOpacity(painter.opacity() * m_alpha)
    painter.translate(cx, cy)
    painter.rotate(2.2 + mtilt * 0.85)
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(QColor(49, 46, 129, 50))
    painter.drawEllipse(QPointF(2.0 * sc, 4.0 * sc), w * 0.44, h * 0.42)
    painter.drawPixmap(QRectF(-w * 0.5, -h * 0.5, w, h), pix, QRectF(0, 0, pix.width(), pix.height()))
    painter.restore()


def _draw_evolution_burst(painter: QPainter, proj: _StageProj, flash: float, t: float) -> None:
    sc = proj.sc
    ent_x = float(proj.frame.get("entrance_offset_x", 0.0))
    ent_y = float(proj.frame.get("entrance_hop_y", 0.0))
    cx = proj.to_px_x(proj.neck_anchor[0] + ent_x)
    cy = proj.to_px_y(proj.neck_anchor[1] + ent_y - 45.0)
    rx = (210.0 + (1.0 - flash) * 80.0) * proj.px_scale_x
    ry = (190.0 + (1.0 - flash) * 70.0) * proj.px_scale_y
    painter.save()
    for i in range(8):
        ang = t * 1.4 + i * (math.pi / 4.0)
        draw_crystal_star(
            painter,
            cx + math.cos(ang) * rx,
            cy + math.sin(ang) * ry,
            (11.0 + (i % 2) * 3.0) * sc * flash,
            ang,
            i % 3,
            min(0.82, flash * 0.85),
        )
    painter.restore()


def _draw_turbo_ear_glow(
    painter: QPainter,
    proj: _StageProj,
    tip: tuple[float, float],
    color: QColor,
    t: float,
    *,
    layer_name: str = "ear_left",
    rot_deg: float = 0.0,
    piv: tuple[float, float] | None = None,
) -> None:
    """Subtle inner ear-tip shimmer + crisp crystal spark (no giant floating neon blobs)."""
    hsx, hsy, _ = proj.head_overlay_scale()
    sc = min(hsx, hsy)
    is_left = tip[0] < 500.0
    tx, ty = proj.project_head_point(tip[0], tip[1] + 10.0, layer_name=layer_name, rot_deg=rot_deg, piv=piv)
    pulse = 0.78 + 0.22 * math.sin(t * 7.2 + (0.0 if is_left else 1.4))
    rad = 11.5 * sc * pulse
    painter.save()
    rg = QRadialGradient(QPointF(tx, ty), rad)
    c0, c1 = QColor(color), QColor(color)
    c0.setAlpha(round(88 * pulse))
    c1.setAlpha(0)
    rg.setColorAt(0.0, c0)
    rg.setColorAt(1.0, c1)
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(rg)
    painter.drawEllipse(QPointF(tx, ty), rad, rad)
    sx, sy = proj.project_head_point(
        tip[0] + (-10.0 if is_left else 10.0),
        tip[1] - 4.0 + math.sin(t * 5.0 + (0.0 if is_left else 1.6)) * 2.5,
        layer_name=layer_name,
        rot_deg=rot_deg,
        piv=piv,
    )
    draw_crystal_star(painter, sx, sy, 5.4 * sc * (0.85 + 0.15 * pulse), t * 1.4, 0 if is_left else 1, 0.76 * pulse)
    painter.restore()


def _draw_night_sleep_cap(painter: QPainter, proj: _StageProj, t: float) -> None:
    hsx, hsy, head_rot = proj.head_overlay_scale()
    sc = min(hsx, hsy)
    sx0, sy0 = _pt_tuple(proj.geom.get("sleepCap"), (622.0, 128.0))
    cx, cy = proj.project_head_point(sx0, sy0, layer_name="head_base")
    pix = _load_optional_prop_pixmap("prop-sleep-cap")
    painter.save()
    painter.translate(cx, cy)
    if pix is not None and not pix.isNull():
        painter.rotate(head_rot + 8.0 + math.sin(t * 1.6) * 1.5)
        w = 112.0 * sc
        h = w * (pix.height() / max(1.0, float(pix.width())))
        painter.drawPixmap(QRectF(-w * 0.45, -h * 0.56, w, h), pix, QRectF(0, 0, pix.width(), pix.height()))
        draw_crystal_star(painter, 42 * sc, -4 * sc + math.sin(t * 2.4) * 2.2 * sc, 8.2 * sc, t * 0.6, 2, 0.94)
        painter.restore()
        return

    painter.rotate(head_rot + 23.0)
    cone = QPainterPath(QPointF(-24 * sc, 10 * sc))
    cone.cubicTo(QPointF(-10 * sc, -30 * sc), QPointF(16 * sc, -38 * sc), QPointF(42 * sc, -14 * sc))
    cone.cubicTo(QPointF(48 * sc, -6 * sc), QPointF(38 * sc, 8 * sc), QPointF(26 * sc, 12 * sc))
    cone.closeSubpath()
    cgrad = QLinearGradient(-20 * sc, -25 * sc, 35 * sc, 12 * sc)
    cgrad.setColorAt(0.0, QColor(79, 70, 229))
    cgrad.setColorAt(0.55, QColor(49, 46, 129))
    cgrad.setColorAt(1.0, QColor(30, 27, 75))
    painter.setBrush(cgrad)
    painter.setPen(QPen(QColor(24, 24, 62), max(0.8, 1.5 * sc)))
    painter.drawPath(cone)

    painter.setBrush(QColor(253, 224, 71, 235))
    painter.setPen(Qt.PenStyle.NoPen)
    painter.drawEllipse(QPointF(4 * sc, -12 * sc), 5.0 * sc, 5.0 * sc)
    painter.setBrush(QColor(49, 46, 129))
    painter.drawEllipse(QPointF(6.5 * sc, -13 * sc), 4.0 * sc, 4.0 * sc)

    painter.setBrush(QColor(248, 250, 252))
    painter.setPen(QPen(QColor(148, 163, 184, 150), max(0.6, 1.0 * sc)))
    painter.drawRoundedRect(QRectF(-27 * sc, 6 * sc, 55 * sc, 11 * sc), 5.5 * sc, 5.5 * sc)
    draw_crystal_star(painter, 44 * sc, -6 * sc + math.sin(t * 2.4) * 2.5 * sc, 9.0 * sc, t * 0.6, 2, 0.96)
    painter.restore()


def _catch_star_stage_pos(ia_p: float) -> tuple[float, float]:
    p = max(0.0, min(1.0, float(ia_p)))
    return (344.0 + math.cos(p * math.pi * 1.35) * 64.0, 232.0 - math.sin(p * math.pi) * 56.0)


def _draw_comfort_milk_tea(
    painter: QPainter,
    proj: _StageProj,
    t: float,
    kb_drop: float,
    *,
    held_pose: bool = False,
    cx_override: float | None = None,
    cy_override: float | None = None,
    tilt_deg_override: float | None = None,
    straw_tip_dx: float = -9.0,
    straw_tip_dy: float = -64.0,
    sc_mul: float = 1.0,
) -> None:
    sc = proj.sc * (1.12 if held_pose else 1.15) * sc_mul
    tilt_deg = 0.0
    if held_pose:
        if cx_override is not None and cy_override is not None:
            mx0, my0 = float(cx_override), float(cy_override)
        else:
            mx0, my0 = 542.0, 462.0 + math.sin(t * 3.8) * 4.5
        tilt_deg = float(tilt_deg_override) if tilt_deg_override is not None else -13.8
    else:
        mx0, my0 = _pt_tuple(proj.geom.get("milkTea"), (168.0, 818.0))
    cx, cy = proj.to_px_x(mx0), proj.to_px_y(my0 + kb_drop)
    painter.save()
    painter.translate(cx, cy)
    if tilt_deg:
        painter.rotate(tilt_deg)

    if not held_pose:
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(QColor(76, 29, 149, 46))
        painter.drawEllipse(QPointF(0.0, 22.0 * sc), 18.0 * sc, 5.5 * sc)

    pix = _load_optional_prop_pixmap("prop-milk-tea")
    if pix is not None and not pix.isNull():
        w = (50.0 if held_pose else 56.0) * sc
        h = w * (pix.height() / max(1.0, float(pix.width())))
        painter.drawPixmap(QRectF(-w * 0.5, -h * 0.56, w, h), pix, QRectF(0, 0, pix.width(), pix.height()))
        painter.restore()
        return

    stx = straw_tip_dx if held_pose else -8.0
    sty = straw_tip_dy if held_pose else -36.0
    straw_p = QPainterPath(QPointF(2.0 * sc, -14.0 * sc))
    straw_p.quadTo(QPointF(2.0 * sc, -26.0 * sc), QPointF(stx * sc, sty * sc))
    painter.setBrush(Qt.BrushStyle.NoBrush)
    painter.setPen(QPen(QColor(56, 189, 248), max(1.5, 4.2 * sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    painter.drawPath(straw_p)
    straw_hl = QPainterPath(QPointF(1.2 * sc, -16.0 * sc))
    straw_hl.quadTo(QPointF(1.2 * sc, -25.0 * sc), QPointF((stx + 0.5) * sc, (sty + 1.0) * sc))
    painter.setPen(QPen(QColor(255, 255, 255, 174), max(0.7, 1.4 * sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
    painter.drawPath(straw_hl)

    cup = QPainterPath(QPointF(-15.5 * sc, -16.0 * sc))
    cup.lineTo(QPointF(15.5 * sc, -16.0 * sc))
    cup.lineTo(QPointF(12.0 * sc, 20.0 * sc))
    cup.quadTo(QPointF(0.0, 24.5 * sc), QPointF(-12.0 * sc, 20.0 * sc))
    cup.closeSubpath()
    mgrad = QLinearGradient(0.0, -16.0 * sc, 0.0, 23.0 * sc)
    mgrad.setColorAt(0.0, QColor("#fdf4ff"))
    mgrad.setColorAt(0.32, QColor("#e9d5ff"))
    mgrad.setColorAt(0.78, QColor("#c084fc"))
    mgrad.setColorAt(1.0, QColor("#9333ea"))
    painter.setBrush(mgrad)
    painter.setPen(QPen(QColor("#4c1d95"), max(1.0, 1.8 * sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    painter.drawPath(cup)

    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(QColor(255, 255, 255, 108))
    painter.drawRoundedRect(QRectF(-11.5 * sc, -11.0 * sc, 4.2 * sc, 24.0 * sc), 2.0 * sc, 2.0 * sc)
    for bx, by, br in ((-5.8, 15.2, 3.2), (0.2, 16.8, 3.4), (6.2, 14.8, 3.1), (-2.8, 10.6, 2.7)):
        painter.setBrush(QColor("#3b0764"))
        painter.drawEllipse(QPointF(bx * sc, by * sc), br * sc, br * sc)
        painter.setBrush(QColor(255, 255, 255, 165))
        painter.drawEllipse(QPointF((bx - 0.9) * sc, (by - 1.0) * sc), br * 0.34 * sc, br * 0.34 * sc)

    painter.setBrush(QColor(255, 252, 255, 245))
    painter.setPen(QPen(QColor("#4c1d95"), max(0.9, 1.4 * sc)))
    painter.drawEllipse(QPointF(0.0, -15.5 * sc), 16.5 * sc, 4.8 * sc)
    draw_crystal_star(painter, 0.0, 2.0 * sc, 6.2 * sc, t * 0.5, 2, 0.96)
    painter.restore()


def _draw_catch_star_prop(painter: QPainter, proj: _StageProj, t: float) -> None:
    """Wandering sparkling crystal star orbiting around upper-left stage matching left arm catch arc."""
    p = max(0.0, min(1.0, float(proj.frame.get("idle_action_progress", 0.5))))
    env = math.sin(p * math.pi)
    if env <= 0.02:
        return
    arc_x, arc_y = _catch_star_stage_pos(p)
    catch_pulse = math.sin(((p - 0.42) / 0.30) * math.pi) if 0.42 < p < 0.72 else 0.0
    cx, cy = proj.to_px_x(arc_x), proj.to_px_y(arc_y)
    sc = proj.sc

    painter.save()
    rad = (24.0 + catch_pulse * 14.0) * sc
    rg = QRadialGradient(QPointF(cx, cy), rad)
    rg.setColorAt(0.0, QColor(253, 224, 71, round(155 * env)))
    rg.setColorAt(0.55, QColor(192, 132, 252, round(70 * env)))
    rg.setColorAt(1.0, QColor(56, 189, 248, 0))
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(rg)
    painter.drawEllipse(QPointF(cx, cy), rad, rad)

    for trail_i in range(1, 4):
        tx_s, ty_s = _catch_star_stage_pos(max(0.0, p - trail_i * 0.045))
        draw_crystal_star(painter, proj.to_px_x(tx_s), proj.to_px_y(ty_s), (9.0 - trail_i * 1.7) * sc, t * 2.4 + trail_i, trail_i % 3, env * (0.72 - trail_i * 0.16))

    draw_crystal_star(painter, cx, cy, (14.0 + catch_pulse * 5.0) * sc, t * 3.5, 2, env * 0.98)
    painter.restore()


def _draw_dizzy_spiral_eyes(painter: QPainter, proj: _StageProj, t: float) -> None:
    hsx, hsy, head_rot = proj.head_overlay_scale()
    sc = min(hsx, hsy)
    el = _pt_tuple(proj.geom.get("eyeLeftCenter"), (453.5, 328.2))
    er = _pt_tuple(proj.geom.get("eyeRightCenter"), (568.5, 328.2))
    rl = _pt_tuple(proj.geom.get("eyeRadiiL"), (24.0, 21.5))
    rr = _pt_tuple(proj.geom.get("eyeRadiiR"), (24.0, 21.5))
    painter.save()
    for (ex, ey), (erx, ery) in ((el, rl), (er, rr)):
        cx, cy = proj.project_head_point(ex, ey, layer_name="head_base")
        rx, ry = erx * hsx, ery * hsy
        painter.save()
        painter.translate(cx, cy)
        painter.rotate(head_rot)
        painter.setBrush(QColor(255, 250, 255, 248))
        painter.setPen(QPen(QColor(30, 27, 75, 235), max(1.0, 1.3 * sc)))
        painter.drawEllipse(QPointF(0.0, 0.0), rx, ry)

        spiral = QPainterPath()
        steps, turns, rot0 = 30, 1.65, t * 11.5
        for i in range(steps + 1):
            u = i / steps
            ang = rot0 + u * turns * 2.0 * math.pi
            px = math.cos(ang) * (rx * 0.80 * u)
            py = math.sin(ang) * (ry * 0.80 * u)
            if i == 0:
                spiral.moveTo(QPointF(px, py))
            else:
                spiral.lineTo(QPointF(px, py))
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.setPen(QPen(QColor(67, 56, 202, 245), max(1.05, 1.45 * sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        painter.drawPath(spiral)
        painter.restore()

    star_anchor = _pt_tuple(proj.geom.get("starRingCenter"), (proj.neck_anchor[0], 80.0))
    hx, hy = proj.project_head_point(star_anchor[0], max(36.0, star_anchor[1] - 32.0), z=0.35)
    for i in range(3):
        ang = t * 4.5 + i * (2.0 * math.pi / 3.0)
        draw_crystal_star(
            painter,
            hx + math.cos(ang) * 20.0 * proj.ui_s,
            hy + math.sin(ang) * 5.5 * proj.ui_s,
            6.8 * proj.ui_s,
            ang,
            i % 3,
            0.94,
        )
    painter.restore()


def _draw_claw_swipe_arc(
    painter: QPainter, proj: _StageProj, arm_joints: dict[str, Any] | None = None
) -> None:
    p = float(proj.frame.get("claw_slash_progress", -1.0))
    if p < 0.0 or p > 1.0:
        return
    ui_s = proj.ui_s
    side = str(proj.frame.get("claw_slash_side") or "left")
    side_key = "R" if side == "right" else "L"
    wr = (arm_joints or {}).get(side_key, {}).get("wrist") if isinstance(arm_joints, dict) else None
    if wr is not None and (is_hybrid_v6_manifest(proj.sim.manifest) or float(proj.frame.get("reach_mix", 0.0)) > 0.05):
        raw_cx = float(proj.frame.get("cursor_target_bx", wr[0]))
        raw_cy = float(proj.frame.get("cursor_target_by", wr[1]))
        dx, dy = raw_cx - float(wr[0]), raw_cy - float(wr[1])
        dn = max(1.0, math.hypot(dx, dy))
        bx = float(wr[0]) + (dx / dn) * 24.0
        by = float(wr[1]) + (dy / dn) * 24.0
    else:
        claws = proj.geom.get("claws")
        if isinstance(claws, (list, tuple)) and len(claws) >= 2:
            bx, by = _pt_tuple(claws[1] if side == "right" else claws[0], (375.0, 810.0))
        else:
            bx, by = (650.0, 810.0) if side == "right" else (375.0, 810.0)
    cx, cy = proj.to_px_x(bx), proj.to_px_y(by)
    alpha = max(0.0, min(1.0, 1.0 - p * p))

    painter.save()
    for k, (dy_off, r_off, c_rgb) in enumerate(
        ((-7.0, 14.0, (56, 189, 248)), (0.0, 18.0, (255, 255, 255)), (7.0, 14.0, (244, 114, 182)))
    ):
        arc_r = (r_off + p * 12.0) * ui_s
        path = QPainterPath()
        path.moveTo(QPointF(cx - arc_r * 0.9, cy + dy_off * ui_s - arc_r * 0.45))
        path.quadTo(QPointF(cx + (6.0 * p) * ui_s, cy + dy_off * ui_s - arc_r * 0.08), QPointF(cx + arc_r * 0.9, cy + dy_off * ui_s + arc_r * 0.55))
        painter.setPen(QPen(QColor(c_rgb[0], c_rgb[1], c_rgb[2], round(240 * alpha)), max(1.8, (3.0 - k * 0.25) * ui_s), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.drawPath(path)
    painter.restore()


def _draw_bug_swat_fx(painter: QPainter, proj: _StageProj, kb_drop: float) -> None:
    phase = str(proj.frame.get("bug_phase") or "none")
    if phase == "none":
        return
    ui_s = proj.ui_s
    t = float(proj.frame["t"])
    bug_home = _pt_tuple(proj.geom.get("bugHome"), (650.0, 825.0))
    raw_bx = float(proj.frame.get("bug_x", bug_home[0]))
    raw_by = float(proj.frame.get("bug_y", bug_home[1]))
    # Adapt legacy v2 bug coordinates cleanly to v5 desk quad when manifest provides bugHome
    if "bugHome" in proj.geom and raw_bx < 400.0 and raw_by < 650.0:
        raw_bx = bug_home[0] + (raw_bx - 248.0)
        raw_by = bug_home[1] + (raw_by - 511.0)
    bx = proj.to_px_x(raw_bx)
    by = proj.to_px_y(raw_by + kb_drop)
    bp = float(proj.frame.get("bug_progress", 0.0))

    painter.save()
    if phase == "spot":
        al_x, al_y = _pt_tuple(proj.geom.get("bugAlert"), (345.0, 150.0))
        ax, ay = proj.to_px_x(al_x), proj.to_px_y(al_y + math.sin(t * 14.0) * 3.0)
        ar = 11.0 * ui_s
        painter.setBrush(QColor(239, 68, 68, 244))
        painter.setPen(QPen(LS_INK, max(1.4, 1.8 * ui_s)))
        painter.drawEllipse(QPointF(ax, ay), ar, ar)
        painter.setFont(QFont("Microsoft YaHei UI", max(8, round(10.0 * ui_s)), QFont.Weight.Black))
        painter.setPen(QColor(255, 255, 255))
        painter.drawText(QRectF(ax - ar, ay - ar, ar * 2, ar * 2), Qt.AlignmentFlag.AlignCenter, "!")

        pix_bug = _load_optional_prop_pixmap("prop-bug-beetle")
        if pix_bug is not None and not pix_bug.isNull():
            painter.save()
            painter.translate(bx, by)
            painter.rotate(math.sin(t * 22.0) * 8.0)
            bw = 34.0 * ui_s
            bh = bw * (pix_bug.height() / max(1.0, float(pix_bug.width())))
            painter.drawPixmap(QRectF(-bw * 0.5, -bh * 0.5, bw, bh), pix_bug, QRectF(0, 0, pix_bug.width(), pix_bug.height()))
            painter.restore()
        else:
            bw, bh = 16.0 * ui_s, 11.0 * ui_s
            painter.setPen(QPen(QColor(30, 27, 75, 240), max(1.2, 1.6 * ui_s), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
            for idx, lx in enumerate((-0.42, 0.0, 0.42)):
                wig = math.sin(t * 28.0 + idx * 1.4) * 2.5 * ui_s
                painter.drawLine(QPointF(bx + lx * bw, by - bh * 0.4), QPointF(bx + lx * bw - 2 * ui_s, by - bh * 0.85 - wig))
                painter.drawLine(QPointF(bx + lx * bw, by + bh * 0.4), QPointF(bx + lx * bw + 2 * ui_s, by + bh * 0.85 + wig))
            painter.setBrush(QColor(239, 68, 68))
            painter.drawEllipse(QPointF(bx, by), bw * 0.5, bh * 0.5)
            painter.setBrush(LS_INK)
            painter.drawEllipse(QPointF(bx - bw * 0.45, by), bw * 0.18, bh * 0.26)
            painter.drawEllipse(QPointF(bx + 2.0 * ui_s, by - 1.6 * ui_s), 1.6 * ui_s, 1.6 * ui_s)
            painter.drawEllipse(QPointF(bx + 2.0 * ui_s, by + 2.0 * ui_s), 1.5 * ui_s, 1.5 * ui_s)
    elif phase == "slap":
        alpha = max(0.0, 1.0 - bp * 0.55)
        rad = (12.0 + bp * 22.0) * ui_s
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.setPen(QPen(QColor(251, 191, 36, round(240 * alpha)), max(1.8, 2.4 * ui_s)))
        painter.drawEllipse(QPointF(bx, by), rad, rad * 0.72)
        painter.setPen(QPen(QColor(244, 114, 182, round(220 * alpha)), max(1.2, 1.8 * ui_s)))
        painter.drawEllipse(QPointF(bx, by), rad * 0.65, rad * 0.48)
        draw_crystal_star(painter, bx, by, (10.5 + bp * 6.0) * ui_s, t * 4.5, 2, alpha)

        is_en = str(proj.frame.get("language") or "zh") == "en"
        bonk_txt = "Bonk!" if is_en else "啪叽!"
        tag_r = QRectF(bx - 26 * ui_s, by - 32 * ui_s, 52 * ui_s, 19 * ui_s)
        painter.setBrush(QColor(254, 240, 138, round(248 * alpha)))
        painter.setPen(QPen(QColor(30, 27, 75, round(240 * alpha)), max(1.2, 1.5 * ui_s)))
        painter.drawRoundedRect(tag_r, 8 * ui_s, 8 * ui_s)
        painter.setFont(QFont("Microsoft YaHei UI", max(8, round(8.5 * ui_s)), QFont.Weight.Black))
        painter.setPen(QColor(220, 38, 38, round(255 * alpha)))
        painter.drawText(tag_r, Qt.AlignmentFlag.AlignCenter, bonk_txt)
    painter.restore()


def _draw_goodnight_ritual(painter: QPainter, proj: _StageProj) -> None:
    phase = str(proj.frame.get("goodnight_phase") or "none")
    if phase not in ("recap", "lantern_wave", "fade_out"):
        return
    ui_s = proj.ui_s
    t = float(proj.frame["t"])
    summary = proj.frame.get("goodnight_summary") or {}
    n_tasks = int(summary.get("task_count", 0))
    tot_tok = format_compact_tokens(summary.get("total_tokens", 0))
    usd_str = format_usd(summary.get("total_cost_usd", 0.0))

    painter.save()
    lx0, ly0 = _pt_tuple(proj.geom.get("lantern"), (188.0, 745.0))
    lx, ly = proj.to_px_x(lx0), proj.to_px_y(ly0 + math.sin(t * 2.5) * 4.0)
    halo_r = 28.0 * ui_s
    lgrad = QRadialGradient(QPointF(lx, ly), halo_r)
    lgrad.setColorAt(0.0, QColor(253, 224, 71, 165))
    lgrad.setColorAt(0.5, QColor(245, 158, 11, 58))
    lgrad.setColorAt(1.0, QColor(245, 158, 11, 0))
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(lgrad)
    painter.drawEllipse(QPointF(lx, ly), halo_r, halo_r)

    painter.setBrush(QColor(254, 240, 138, 242))
    painter.setPen(QPen(QColor(180, 83, 9, 235), max(1.1, 1.4 * ui_s)))
    painter.drawRoundedRect(QRectF(lx - 6.5 * ui_s, ly - 8.5 * ui_s, 13.0 * ui_s, 16.0 * ui_s), 4 * ui_s, 4 * ui_s)
    painter.setBrush(LS_INK)
    painter.drawRoundedRect(QRectF(lx - 8 * ui_s, ly - 11 * ui_s, 16 * ui_s, 3.2 * ui_s), 1.5 * ui_s, 1.5 * ui_s)
    painter.drawRoundedRect(QRectF(lx - 7 * ui_s, ly + 7 * ui_s, 14 * ui_s, 3.0 * ui_s), 1.5 * ui_s, 1.5 * ui_s)
    for fi in range(4):
        fp = (t * 0.45 + fi * 0.25) % 1.0
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(QColor(254, 240, 138, round(230 * math.sin(fp * math.pi))))
        painter.drawEllipse(QPointF(lx + math.sin(t * 3.0 + fi * 1.7) * 14.0 * ui_s, ly - 12.0 * ui_s - fp * 32.0 * ui_s), 2.1 * ui_s, 2.1 * ui_s)

    rc_x, rc_y = _pt_tuple(proj.geom.get("recapCard"), (512.0, 840.0))
    card_cx, card_cy = proj.to_px_x(rc_x), proj.to_px_y(rc_y)
    cw = min(proj.sw - 12.0, 174.0 * ui_s)
    ch = 39.0 * ui_s
    card_cx = max(cw * 0.5 + 6.0, min(proj.sw - cw * 0.5 - 6.0, card_cx))
    card_cy = min(proj.sh - ch * 0.5 - 4.0, card_cy)
    card_r = QRectF(card_cx - cw * 0.5, card_cy - ch * 0.5, cw, ch)
    is_en = str(proj.frame.get("language") or "zh") == "en"
    _draw_starry_card(painter, card_r, 9 * ui_s, kind="cozy", border_width=1.3)
    painter.setFont(QFont("Microsoft YaHei UI", max(7, round(8.0 * ui_s)), QFont.Weight.Bold))
    painter.setPen(LS_GOLD_INK)
    painter.drawText(
        QRectF(card_r.left() + 6, card_r.top() + 3 * ui_s, card_r.width() - 12, 16 * ui_s),
        Qt.AlignmentFlag.AlignCenter,
        "🌙 Daily Recap · Goodnight nya" if is_en else "🌙 今日战绩 · 晚安喵",
    )
    painter.setFont(QFont("Consolas", max(7, round(8.0 * ui_s)), QFont.Weight.Bold))
    painter.setPen(LS_INK)
    recap_line = f"{n_tasks} tasks  {tot_tok} tok  {usd_str}" if is_en else f"{n_tasks} 任务  {tot_tok} tok  {usd_str}"
    painter.drawText(QRectF(card_r.left() + 6, card_r.top() + 19 * ui_s, card_r.width() - 12, 16 * ui_s), Qt.AlignmentFlag.AlignCenter, recap_line)

    if phase in ("lantern_wave", "fade_out"):
        pw_x, pw_y = _pt_tuple(proj.geom.get("pawWave"), (680.0, 560.0))
        sx, sy = proj.to_px_x(pw_x), proj.to_px_y(pw_y)
        painter.save()
        painter.translate(sx, sy)
        painter.rotate(math.sin(t * 5.2) * 10.0)
        halo = QRadialGradient(QPointF(0, 0), 22.0 * ui_s)
        halo.setColorAt(0.0, QColor(253, 224, 71, 175))
        halo.setColorAt(0.55, QColor(192, 132, 252, 85))
        halo.setColorAt(1.0, QColor(129, 140, 248, 0))
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(halo)
        painter.drawEllipse(QPointF(0, 0), 22.0 * ui_s, 22.0 * ui_s)
        draw_crystal_star(painter, 0.0, 0.0, 15.0 * ui_s, t * 1.8, 2, 0.96)
        painter.restore()
    painter.restore()


def _draw_starlight_fish_feast(painter: QPainter, proj: _StageProj, t: float) -> None:
    phase = str(proj.frame.get("fish_phase") or "none")
    if phase not in ("portal", "glide", "munch", "bloom"):
        return
    sc = proj.sc
    p = max(0.0, min(1.0, float(proj.frame.get("fish_progress", 0.0))))
    bites = max(0, int(proj.frame.get("fish_bites", 0)))
    portal_x, portal_y = 742.0, 308.0
    eat_x, eat_y = 544.0, 410.0

    painter.save()
    portal_env = 1.0 if phase == "portal" else (1.0 - p * 0.45 if phase == "glide" else max(0.0, 0.35 - p * 0.35))
    if portal_env > 0.02:
        px, py = proj.to_px_x(portal_x), proj.to_px_y(portal_y)
        rad = 38.0 * sc * (0.45 + 0.55 * min(1.0, p * 2.2 if phase == "portal" else 1.0)) * portal_env
        rg = QRadialGradient(QPointF(px, py), max(4.0, rad))
        rg.setColorAt(0.0, QColor(244, 114, 182, round(155 * portal_env)))
        rg.setColorAt(0.55, QColor(129, 140, 248, round(130 * portal_env)))
        rg.setColorAt(1.0, QColor(56, 189, 248, 0))
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(rg)
        painter.drawEllipse(QPointF(px, py), rad, rad * 1.15)
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.setPen(QPen(QColor(56, 189, 248, round(220 * portal_env)), max(1.2, 2.0 * sc)))
        painter.drawEllipse(QPointF(px, py), rad * 0.68, rad * 0.85)
        for si in range(3):
            ang = t * 2.6 + si * (math.pi * 2.0 / 3.0)
            draw_crystal_star(painter, px + math.cos(ang) * rad * 0.72, py + math.sin(ang) * rad * 0.85, 7.5 * sc * portal_env, ang, si % 3, portal_env)

    if phase in ("glide", "munch") or (phase == "portal" and p > 0.35):
        if phase == "portal":
            fx, fy = portal_x, portal_y
            f_alpha = max(0.0, min(1.0, (p - 0.35) / 0.65))
            tilt = -10.0
        elif phase == "glide":
            e = p * p * (3.0 - 2.0 * p)
            fx = portal_x + (eat_x - portal_x) * e
            fy = portal_y + (eat_y - portal_y) * e - math.sin(e * math.pi) * 44.0
            f_alpha = 1.0
            tilt = -12.0 + e * 6.0
        else:
            fx = eat_x + math.sin(t * 10.0) * 3.5
            fy = eat_y + abs(math.sin(t * 14.0)) * 5.0
            f_alpha = max(0.15, 1.0 - max(0, bites - 1) * 0.16)
            tilt = -8.0 + math.sin(t * 14.0) * 6.0

        fpx, fpy = proj.to_px_x(fx), proj.to_px_y(fy)
        pix_fish = _load_optional_prop_pixmap("prop-star-fish")
        painter.save()
        painter.setOpacity(painter.opacity() * f_alpha)
        painter.translate(fpx, fpy)
        painter.rotate(tilt)
        bite_frac = min(0.70, bites * 0.23) if phase == "munch" else 0.0
        if pix_fish is not None and not pix_fish.isNull():
            fw = 68.0 * sc
            fh = fw * (pix_fish.height() / max(1.0, float(pix_fish.width())))
            clip_w = fw * (1.0 - bite_frac)
            painter.setClipRect(QRectF(-fw * 0.5 + fw * bite_frac, -fh * 0.55, max(4.0, clip_w), fh * 1.1))
            painter.drawPixmap(QRectF(-fw * 0.5, -fh * 0.5, fw, fh), pix_fish, QRectF(0, 0, pix_fish.width(), pix_fish.height()))
        else:
            painter.setBrush(QColor(251, 191, 36))
            painter.setPen(QPen(QColor(120, 53, 15), max(1.0, 1.5 * sc)))
            painter.drawEllipse(QPointF(0.0, 0.0), 22.0 * sc * (1.0 - bite_frac * 0.5), 11.0 * sc)
        painter.restore()

    for cr in getattr(proj.sim, "fish_crumbs", ()):
        cx = proj.to_px_x(float(cr["x"]))
        cy = proj.to_px_y(float(cr["y"]))
        alpha_c = max(0.0, min(1.0, float(cr.get("life", 0.0)) * 2.2))
        if alpha_c > 0.03:
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(251, 191, 36, round(240 * alpha_c)))
            painter.drawEllipse(QPointF(cx, cy), float(cr.get("r", 3.0)) * sc, float(cr.get("r", 3.0)) * sc)

    if phase == "bloom":
        env_b = math.sin(p * math.pi)
        bx, by = proj.to_px_x(512.0), proj.to_px_y(365.0)
        for bi in range(6):
            ang = t * 2.0 + bi * (math.pi / 3.0)
            rad = (26.0 + p * 48.0) * sc
            draw_crystal_star(painter, bx + math.cos(ang) * rad, by + math.sin(ang) * rad * 0.72, 10.5 * sc * env_b, ang, bi % 3, 0.96 * env_b)
    painter.restore()


def _draw_scene_ambiance(painter: QPainter, proj: _StageProj, scene_mode: str, t: float) -> None:
    sc = proj.sc
    ent_x = float(proj.frame.get("entrance_offset_x", 0.0))
    ent_y = float(proj.frame.get("entrance_hop_y", 0.0))
    painter.save()
    if scene_mode == "turbo":
        for i in range(4):
            p = (t * 1.8 + i * 0.25) % 1.0
            lx = proj.to_px_x(720.0 - p * 360.0 + ent_x)
            ly = proj.to_px_y(160.0 + i * 92.0 + ent_y)
            col = QColor(56, 189, 248, round(185 * (1.0 - p))) if i % 2 == 0 else QColor(244, 114, 182, round(185 * (1.0 - p)))
            painter.setPen(QPen(col, max(1.0, 1.8 * sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
            painter.drawLine(QPointF(lx, ly), QPointF(lx + 24.0 * sc, ly + 4.0 * sc))
    elif scene_mode == "night":
        zx0, zy0 = _pt_tuple(proj.geom.get("zzzOrigin"), (696.0, 118.0))
        for i, txt in enumerate(("Z", "z", "z")):
            phase = (t * 0.35 + i * 0.31) % 1.0
            zx = proj.to_px_x(zx0 + ent_x + i * 16.0 + phase * 18.0 + math.sin(t * 2.0 + i) * 3.5)
            zy = proj.to_px_y(zy0 + ent_y - i * 20.0 - phase * 22.0)
            alpha = round(210 + 40 * math.sin(phase * math.pi))
            painter.setFont(QFont("Microsoft YaHei UI", max(8, round((15.0 - i * 1.8) * sc)), QFont.Weight.Bold))
            painter.setPen(QColor(255, 255, 255, alpha))
            for dx_s, dy_s in ((-1.0, 0.0), (1.0, 0.0), (0.0, -1.0), (0.0, 1.0)):
                painter.drawText(QPointF(zx + dx_s, zy + dy_s), txt)
            painter.setPen(QColor(79, 70, 229, alpha))
            painter.drawText(QPointF(zx, zy), txt)
    elif scene_mode == "comfort":
        mx0, my0 = _pt_tuple(proj.geom.get("milkTea"), (168.0, 818.0))
        for i in range(2):
            p = (t * 0.55 + i * 0.5) % 1.0
            sx = proj.to_px_x(mx0 + math.sin(t * 2.4 + i * 2.0) * 6.0)
            sy = proj.to_px_y(my0 - 18.0 - p * 34.0)
            painter.setPen(QPen(QColor(253, 230, 138, round(185 * math.sin(p * math.pi))), max(1.0, 1.6 * sc)))
            painter.drawLine(QPointF(sx, sy), QPointF(sx + 2 * sc, sy - 6 * sc))
    painter.restore()


def _paint_desk_keyboard_overlay(
    painter: QPainter,
    proj: _StageProj,
    kb_drop: float,
    *,
    show_key_heatmap: bool = False,
    key_counts: dict[str, int] | None = None,
) -> None:
    _ = (show_key_heatmap, key_counts)
    sc = proj.sc
    anim_map = proj.frame.get("key_press_anim") or {}
    quad = proj.desk_kb_quad
    painter.save()
    quad_pts = [QPointF(proj.to_px_x(bx), proj.to_px_y(by + kb_drop)) for bx, by in quad]
    clip_path = QPainterPath()
    clip_path.addPolygon(QPolygonF(quad_pts))
    painter.setClipPath(clip_path)

    for k in EXTENDED_KEYS:
        code = k["code"]
        dep = max(0.0, min(1.0, float(anim_map.get(code, 0.0))))
        if dep <= 0.02:
            continue
        is_center = code in CENTER_HIGHLIGHT_CODES
        u0, v0 = float(k["u"]), float(k["v"])
        u1, v1 = u0 + float(k["uw"]), v0 + float(k["vh"])
        pts = (_bilerp_quad(quad, u0, v0), _bilerp_quad(quad, u1, v0), _bilerp_quad(quad, u1, v1), _bilerp_quad(quad, u0, v1))
        rest_poly = QPolygonF([QPointF(proj.to_px_x(p[0]), proj.to_px_y(p[1] + kb_drop)) for p in pts])
        press_shift = (4.6 if is_center else 3.8) * dep
        poly = QPolygonF([QPointF(proj.to_px_x(p[0]), proj.to_px_y(p[1] + kb_drop + press_shift)) for p in pts])
        glow_w = dep
        if is_center:
            # Extra high-contrast golden-amber / magenta-cyan spotlight for center keys (G/H/T/Y/B/N/F/J/V/M/5/6)
            c_fill = QColor(251, 191, 36, round(242 * glow_w)) if k["side"] != "right" else QColor(244, 63, 148, round(242 * glow_w))
            c_glow = QColor(255, 255, 255, round(235 * glow_w))
            c_ring = QColor(56, 189, 248, round(235 * glow_w)) if k["side"] != "right" else QColor(253, 224, 71, round(235 * glow_w))
        elif k["side"] == "right":
            c_fill, c_glow, c_ring = QColor(244, 114, 182, round(226 * glow_w)), QColor(244, 114, 182, round(195 * glow_w)), QColor(255, 255, 255, round(195 * glow_w))
        elif k["side"] == "space":
            c_fill, c_glow, c_ring = QColor(99, 102, 241, round(232 * glow_w)), QColor(56, 189, 248, round(195 * glow_w)), QColor(255, 255, 255, round(205 * glow_w))
        else:
            c_fill, c_glow, c_ring = QColor(56, 189, 248, round(228 * glow_w)), QColor(129, 140, 248, round(195 * glow_w)), QColor(255, 255, 255, round(195 * glow_w))
        # Dark recessed cavity shadow behind depressed keycap
        painter.setBrush(QColor(15, 23, 42, round(185 * glow_w)))
        painter.setPen(Qt.PenStyle.NoPen)
        painter.drawPolygon(rest_poly)
        # Expanding outer star-lit press ripple
        cx_p = sum(p.x() for p in poly) / 4.0
        cy_p = sum(p.y() for p in poly) / 4.0
        r_rip = (19.0 + (12.0 if is_center else 6.0) * dep) * sc
        rip_grad = QRadialGradient(cx_p, cy_p, r_rip)
        rip_c = QColor(c_ring)
        rip_c.setAlpha(round((225 if is_center else 135) * glow_w))
        rip_grad.setColorAt(0.0, rip_c)
        rip_grad.setColorAt(0.55, QColor(c_fill.red(), c_fill.green(), c_fill.blue(), round((145 if is_center else 70) * glow_w)))
        rip_grad.setColorAt(1.0, QColor(rip_c.red(), rip_c.green(), rip_c.blue(), 0))
        painter.setBrush(rip_grad)
        painter.drawEllipse(QPointF(cx_p, cy_p), r_rip, r_rip * 0.72)
        # Outer luminous rim & crisp depressed keycap face
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.setPen(QPen(c_glow, max(2.6, (6.2 if is_center else 5.0) * sc)))
        painter.drawPolygon(poly)
        painter.setBrush(c_fill)
        painter.setPen(QPen(QColor(255, 255, 255, round(250 * glow_w)), max(1.0, (1.5 if is_center else 1.2) * sc)))
        painter.drawPolygon(poly)
        # Subtle fingertip contact spark dot + legible key label on pressed center/active caps
        if dep > 0.30 and len(str(k.get("label") or "")) <= 2:
            painter.setFont(QFont("Consolas", max(6, round((7.2 if is_center else 6.4) * sc)), QFont.Weight.Bold))
            painter.setPen(QColor(15, 23, 42, round(245 * glow_w)) if is_center and k["side"] != "right" else QColor(255, 255, 255, round(248 * glow_w)))
            painter.drawText(poly.boundingRect(), Qt.AlignmentFlag.AlignCenter, str(k["label"]))
    painter.restore()


def _paint_center_key_glow_above_hands(painter: QPainter, proj: _StageProj, kb_drop: float) -> None:
    """Paint soft unclipped spotlight halo & star spark around pressed center keys so fingertips never hide G/H."""
    anim_map = proj.frame.get("key_press_anim") or {}
    if not anim_map:
        return
    sc = proj.sc
    quad = proj.desk_kb_quad
    painter.save()
    for k in EXTENDED_KEYS:
        code = k["code"]
        if code not in CENTER_HIGHLIGHT_CODES:
            continue
        dep = max(0.0, min(1.0, float(anim_map.get(code, 0.0))))
        if dep <= 0.10:
            continue
        u_mid = float(k["u"]) + float(k["uw"]) * 0.5
        v_mid = float(k["v"]) + float(k["vh"]) * 0.5
        bx, by = _bilerp_quad(quad, u_mid, v_mid)
        px, py = proj.to_px_x(bx), proj.to_px_y(by + kb_drop + 4.2 * dep)
        is_right = k["side"] == "right"
        halo_c = QColor(244, 63, 148) if is_right else QColor(251, 191, 36)
        ring_c = QColor(253, 224, 71) if is_right else QColor(56, 189, 248)
        r_halo = (20.0 + 7.0 * dep) * sc
        hg = QRadialGradient(px, py, r_halo)
        hg.setColorAt(0.0, QColor(halo_c.red(), halo_c.green(), halo_c.blue(), round(155 * dep)))
        hg.setColorAt(0.52, QColor(ring_c.red(), ring_c.green(), ring_c.blue(), round(78 * dep)))
        hg.setColorAt(1.0, QColor(ring_c.red(), ring_c.green(), ring_c.blue(), 0))
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(hg)
        painter.drawEllipse(QPointF(px, py), r_halo, r_halo * 0.68)
        rr = (13.0 + 5.5 * (1.0 - dep)) * sc
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.setPen(QPen(QColor(halo_c.red(), halo_c.green(), halo_c.blue(), round(225 * dep)), max(1.4, 2.2 * sc)))
        painter.drawEllipse(QPointF(px, py), rr, rr * 0.64)
        draw_crystal_star(painter, px, py - 9.0 * sc, (5.2 + 2.2 * dep) * sc, dep * 0.85, 2 if not is_right else 0, min(1.0, dep * 1.05))
    painter.restore()


def paint_desk_keyboard_overlay(
    painter: QPainter,
    stage_rect: QRectF,
    frame: dict[str, Any],
    *,
    sim: Any,
    manifest: dict[str, Any],
    layer_pixmaps: dict[str, tuple[QPixmap, tuple[int, int, int, int]]],
    scale_factor: float,
    kb_drop: float,
    show_key_heatmap: bool = False,
    key_counts: dict[str, int] | None = None,
) -> None:
    """Public entry point to paint pressed keycaps between keyboard_fg and hands."""
    proj = _StageProj.from_stage(stage_rect, sim, manifest, layer_pixmaps, frame, scale_factor)
    painter.save()
    painter.translate(stage_rect.left(), stage_rect.top())
    _paint_desk_keyboard_overlay(painter, proj, kb_drop, show_key_heatmap=show_key_heatmap, key_counts=key_counts)
    painter.restore()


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

    if ornament in ("bell_bow", "kitten_bows") and not bool(frame.get("bell_bow_rendered_in_stage")):
        painter.save()
        proj.apply_transform(painter, scale_mode="body")
        _draw_collar_bell_bow(painter, proj, float(frame.get("body_tx", 0.0)) * 0.65, float(frame.get("body_ty", 0.0)) * 0.7, t)
        painter.restore()

    if scene_mode == "turbo":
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

    if frame.get("dizzy_active"):
        _draw_dizzy_spiral_eyes(painter, proj, t)

    if ornament in ("star_ribbon", "teen_clips"):
        _draw_star_hairpins(painter, proj, t)
    # Round 3: halo ring disabled in live rendering (def _draw_gemini_star_ring preserved for tests)

    if scene_mode == "night":
        _draw_night_sleep_cap(painter, proj, t)

    kb_drop = 0.0 if (walking_in or compact_perch) else (
        max(float(frame.get("left_tap_pulse", 0.0)), float(frame.get("right_tap_pulse", 0.0))) * 0.55
        + float(frame.get("kb_tap_offset", 0.0))
    )
    if not compact_perch:
        if walking_in:
            _draw_clean_empty_keyboard(painter, proj)
        if scene_mode == "comfort" and idle_action != "sip_milk_tea":
            _draw_comfort_milk_tea(painter, proj, t, kb_drop, held_pose=False)
        if key_hud_mode == "desk" and not skip_desk_overlay:
            _paint_desk_keyboard_overlay(painter, proj, kb_drop, show_key_heatmap=show_key_heatmap, key_counts=key_counts)
        if key_hud_mode == "desk" and not walking_in:
            _paint_center_key_glow_above_hands(painter, proj, kb_drop)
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
    if not walking_in:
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

    if idle_action == "catch_star":
        _draw_catch_star_prop(painter, proj, t)
    elif idle_action == "ear_radar":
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
    elif idle_action == "double_blink_daze":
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
    except Exception:
        dpr = 1.0
    iw = max(2, round(stage_rect.width() * dpr))
    ih = max(2, round(stage_rect.height() * dpr))
    img = QImage(iw, ih, QImage.Format.Format_ARGB32_Premultiplied)
    img.setDevicePixelRatio(dpr)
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
    metrics = (
        ("Tokens" if is_en else "Token", format_compact_tokens(total_tok), f"In {in_tok} / Out {out_tok}" if is_en else f"入 {in_tok} / 出 {out_tok}", False),
        ("Time" if is_en else "耗时", format_duration_ms(event.get("durationMs") or 0.0).replace(" ", "\u00a0"), "Duration" if is_en else "本轮用时", False),
        ("Cost" if is_en else "花费", format_usd(event.get("totalCostUsd") or 0.0), "USD est." if is_en else "USD 估算", True),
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
    usd_str = format_usd(event.get("totalCostUsd") or 0.0)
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
    usd_txt = format_usd(bubble_event.get("totalCostUsd")) if bubble_event else ("Idle" if is_en else "待命中")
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

    recent = str(frame.get("recent_typed_text") or "").strip()
    combo_letters = "".join(ch for ch in combo_text.upper() if ch.isalnum())
    recent_upper = "".join(ch for ch in recent.upper() if ch.isalnum())
    # Skip raw echo when it merely repeats the active combo pill (e.g. "E + W + Space" + "EW")
    is_dup_recent = bool(is_active and recent_upper and (recent_upper in combo_letters or set(recent_upper).issubset(set(combo_letters))))
    center_txt = ("" if is_dup_recent else (f"最近: {recent}" if (not is_en and recent) else recent)) if recent else ("Syncing desktop keys nya" if is_en else "桌面键位同步中喵")
    center_r = QRectF(combo_r.right() + 6 * sc, inner.top(), max(0.0, right_r.left() - combo_r.right() - 10 * sc), inner.height())
    painter.setFont(QFont("Consolas" if (recent and not is_dup_recent and is_en) else "Microsoft YaHei UI", max(8, round(8.2 * sc))))
    painter.setPen(LS_INK if (recent and not is_dup_recent) else LS_MUTED)
    if center_txt and (recent or painter.fontMetrics().horizontalAdvance(center_txt) <= center_r.width() + 2.0):
        painter.drawText(center_r, Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft, painter.fontMetrics().elidedText(center_txt, Qt.TextElideMode.ElideLeft, round(center_r.width())))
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
    window._agent_badge_rect = paint_agent_status_and_quota(
        painter, stage_rect,
        agent_state=getattr(window, "_agent_state", None),
        quota_snapshot=getattr(window, "_quota_snapshot", None),
        bubble_event=window.bubble_event,
        scale_factor=sc, lang=lang, t=float(frame.get("t", 0.0)),
        wpm=int(frame.get("wpm") or 0),
        owner_style=owner_payload,
        bubble_visible=bool(window.bubble_visible),
        out_listener_rect=listener_rect,
    )
    window._listener_badge_rect = listener_rect
    return pin_rect, close_rect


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
        self.setWindowFlags(
            Qt.WindowType.Tool
            | Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
        )
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setFixedSize(340, 310)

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

    def refresh_stats(self, language: str | None = None) -> None:
        if language is not None:
            self._language = language
        is_en = resolve_language(self._language) == "en"
        stats = self._tracker.load_stats() if self._tracker is not None else {}
        t_k = int(stats.get("todayKeystrokes") or 0)
        t_c = int(stats.get("todayChars") or 0)
        a_k = int(stats.get("totalKeystrokes") or 0)
        a_c = int(stats.get("totalChars") or 0)
        top_k = sorted((stats.get("keyCounts") or {}).items(), key=lambda kv: -int(kv[1]))[:6]
        top_c = sorted((stats.get("charCounts") or {}).items(), key=lambda kv: -int(kv[1]))[:6]

        self._title_lbl.setText("✦ Typing & Key Stats" if is_en else "✦ 码字与按键统计")
        self._refresh_btn.setText("Refresh" if is_en else "刷新")
        self._reset_btn.setText("Reset" if is_en else "清零")
        if is_en:
            self._summary_lbl.setText(
                f"Today: <b>{t_k:,}</b> keys · <b>{t_c:,}</b> letters<br>"
                f"Lifetime: <b>{a_k:,}</b> keys · <b>{a_c:,}</b> letters"
            )
            k_line = "  ".join(f"{k}:{v}" for k, v in top_k) or "(none yet)"
            c_line = "  ".join(f"{c.upper()}:{v}" for c, v in top_c) or "(none yet)"
            self._body_lbl.setText(f"Top Keys:\n{k_line}\n\nTop Letters:\n{c_line}")
        else:
            self._summary_lbl.setText(
                f"今日累计：<b>{t_k:,}</b> 击 · <b>{t_c:,}</b> 字母<br>"
                f"历史总计：<b>{a_k:,}</b> 击 · <b>{a_c:,}</b> 字母"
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
            self._ai_chk.setText(t.get("aiEnableLabel") or "Auto-distill into .md after threshold")
            self._ai_chk.setChecked(bool(cfg.get("aiDistillEnabled")))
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
