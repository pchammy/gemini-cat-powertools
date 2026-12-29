"""Stage projection, props, FX, and desk keyboard overlay extracted from pet_overlays.py."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from PyQt6.QtCore import QPointF, QRectF, Qt
from PyQt6.QtGui import (
    QColor,
    QConicalGradient,
    QFont,
    QLinearGradient,
    QPainter,
    QPainterPath,
    QPen,
    QPixmap,
    QPolygonF,
    QRadialGradient,
)

from pet_core import (
    CENTER_HIGHLIGHT_CODES,
    DESK_KEYS_104,
    EXTENDED_KEYS,
    compute_mouse_arm_transform,
    format_compact_tokens,
    format_usd,
    hit_test_desk_key,
    is_hybrid_v6_manifest,
    resolve_desk_keys,
)

DEFAULT_DESK_KB_QUAD: tuple[tuple[float, float], ...] = (
    (318.0, 780.0),
    (654.0, 780.0),
    (667.0, 864.0),
    (305.0, 864.0),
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
_MOUSE_MIP_CACHE: dict[tuple[int, int], QPixmap] = {}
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


def _draw_fx_sprite(
    painter: QPainter,
    stem: str,
    cx: float,
    cy: float,
    size: float,
    *,
    rot_deg: float = 0.0,
    alpha: float = 1.0,
    flip_x: bool = False,
) -> bool:
    """Draw a generated raster FX sprite (fx-pounce-paw, fx-heart, fx-sparkle) centered at (cx, cy)."""
    if size < 1.0 or alpha <= 0.02:
        return False
    pix = _load_optional_prop_pixmap(stem)
    if pix is None or pix.isNull():
        return False
    aspect = float(pix.height()) / max(1.0, float(pix.width()))
    w = size
    h = size * aspect
    painter.save()
    painter.setOpacity(painter.opacity() * max(0.0, min(1.0, alpha)))
    painter.translate(cx, cy)
    if abs(rot_deg) > 0.05:
        painter.rotate(rot_deg)
    if flip_x:
        painter.scale(-1.0, 1.0)
    painter.drawPixmap(QRectF(-w * 0.5, -h * 0.5, w, h), pix, QRectF(0, 0, pix.width(), pix.height()))
    painter.restore()
    return True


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
    """Draw generated fx-sparkle sprite (zero crude polygon when asset exists), with crisp fallback."""
    if r < 1.2 or alpha <= 0.02:
        return
    if _draw_fx_sprite(painter, "fx-sparkle", cx, cy, r * 2.55, rot_deg=math.degrees(rot_rad), alpha=alpha):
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
    desk_keys: tuple[dict[str, Any], ...] = DESK_KEYS_104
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
            desk_keys=resolve_desk_keys(manifest),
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


def _is_dark_theme(frame: dict[str, Any] | None = None) -> bool:
    f = frame or {}
    if "dark_theme" in f:
        return bool(f.get("dark_theme"))
    theme = str(f.get("theme") or "").strip().lower()
    if theme in ("dark", "night"):
        return True
    if theme == "light":
        return False
    return False


def _draw_clean_empty_keyboard(
    painter: QPainter,
    proj: _StageProj,
) -> None:
    """Draw grounded desk tabletop (theme-aware dark variant), mouse, and keyboard without seated fingertip stubs."""
    desk_pix = _load_optional_prop_pixmap("prop-desk-table-dark") if _is_dark_theme(proj.frame) else None
    if desk_pix is None or desk_pix.isNull():
        desk_pix = _load_optional_prop_pixmap("prop-desk-table")
    if desk_pix is not None and not desk_pix.isNull():
        p0 = proj.pt(42.0, 718.0)
        painter.drawPixmap(QRectF(p0.x(), p0.y(), 940.0 * proj.px_scale_x, 255.0 * proj.px_scale_y), desk_pix, QRectF(desk_pix.rect()))
    _draw_desk_mouse_prop(painter, proj, 0.0)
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

        grad = QLinearGradient(proj.pt(540.0 + cx_off, 410.0 + cy_off), proj.pt(540.0 + cx_off, 735.0 + cy_off))
        grad.setColorAt(0.0, QColor(42, 47, 82))
        grad.setColorAt(0.45, QColor(33, 37, 68))
        grad.setColorAt(1.0, QColor(24, 27, 54))
        painter.setBrush(grad)
        painter.setPen(QPen(QColor(28, 24, 54), max(1.1, 2.0 * sc)))
        for pts in (b_poly, s_poly):
            painter.drawPath(proj.poly_path(pts, cx_off, cy_off))
        # Subtle stitched diamond-cushion seam lines matching chair wings
        seam_pen = QPen(QColor(139, 149, 204, 42), max(0.7, 1.0 * sc))
        painter.setPen(seam_pen)
        for sx in (420.0, 500.0, 580.0):
            painter.drawLine(proj.pt(sx + cx_off, 424.0 + cy_off), proj.pt(sx + cx_off, 650.0 + cy_off))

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

    # Check whether active pose_left_tap actually contains an enabled painted white mouse
    mf = getattr(proj.sim, "manifest", None) or {}
    mat_prof = mf.get("materialProfile") or {}
    pose_meta = (mf.get("layers") or {}).get("pose_left_tap") or {}
    pose_orig = pose_meta.get("orig") or (0, 0, 0, 0)
    pose_covers_mouse = (
        mat_prof.get("paintedMouse") is not False
        and isinstance(pose_orig, (list, tuple))
        and len(pose_orig) >= 4
        and (float(pose_orig[0]) + float(pose_orig[2])) >= 800.0
    )
    mx0, my0 = _pt_tuple(proj.geom.get("deskMouse"), (788.0, 804.0))
    if grab_mix >= 0.5 and pose_covers_mouse:
        _rot_m, _dy_m, glow_bx, glow_by_base = compute_mouse_arm_transform(msw_x, msw_y, mclick)
        glow_by = glow_by_base + kb_drop
    else:
        # Center standalone mouse in viewer-left-biased right mat zone (clear of compact74 keyboard x<=686 & gold bevel x=900)
        stand_mx0 = min(mx0, 788.0)
        glow_bx = max(752.0, min(824.0, stand_mx0 + msw_x))
        glow_by = max(770.0, min(842.0, my0 + msw_y + kb_drop + mclick * 3.0))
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
    # Only suppress standalone mouse prop when the active pose_left_tap sprite actually covers the mouse region
    if grab_mix >= 0.5 and pose_covers_mouse:
        return
    cx = proj.to_px_x(glow_bx)
    cy = proj.to_px_y(glow_by)
    w = 56.0 * sc
    h = w * (pix.height() / max(1.0, float(pix.width()))) * 0.92
    # Step-down mipmap so shrinking 195x288 prop-desk-mouse.webp to ~16-28px keeps crisp outlines & scroll wheel
    dpr = 1.0
    try:
        dev = painter.device()
        if dev is not None and hasattr(dev, "devicePixelRatioF"):
            dpr = max(1.0, float(dev.devicePixelRatioF()))
    except Exception:
        dpr = 1.0
    target_px_w = max(12.0, w * dpr)
    draw_pix = pix
    if float(pix.width()) > target_px_w * 2.0:
        mip_w = pix.width()
        while mip_w > target_px_w * 2.0 and mip_w > 16:
            mip_w = max(16, mip_w // 2)
        mip_key = (int(pix.cacheKey()), mip_w)
        cached_mip = _MOUSE_MIP_CACHE.get(mip_key)
        if cached_mip is None or cached_mip.isNull():
            img = pix.toImage()
            while img.width() > target_px_w * 2.0 and img.width() > 16:
                nw = max(16, img.width() // 2)
                nh = max(16, round(img.height() * (nw / float(img.width()))))
                img = img.scaled(nw, nh, Qt.AspectRatioMode.KeepAspectRatio, Qt.TransformationMode.SmoothTransformation)
            cached_mip = QPixmap.fromImage(img)
            _MOUSE_MIP_CACHE[mip_key] = cached_mip
        draw_pix = cached_mip
    painter.save()
    painter.translate(cx, cy)
    painter.rotate(2.2 + mtilt * 0.85)
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(QColor(49, 46, 129, 50))
    painter.drawEllipse(QPointF(2.0 * sc, 4.0 * sc), w * 0.44, h * 0.42)
    painter.drawPixmap(QRectF(-w * 0.5, -h * 0.5, w, h), draw_pix, QRectF(0, 0, draw_pix.width(), draw_pix.height()))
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
    """Trajectory of a stray star dropping from top sky into pose_catch_star.webp palm midpoint (502.5, 163.2)."""
    p = max(0.0, min(1.0, float(ia_p)))
    if p <= 0.56:
        u = p / 0.56
        ease = 1.0 - (1.0 - u) * (1.0 - u)
        arc_x = 728.0 + (502.5 - 728.0) * ease - math.sin(u * math.pi) * 44.0
        arc_y = 28.0 + (163.2 - 28.0) * (u * u * 0.72 + u * 0.28) - math.sin(u * math.pi) * 18.0
        return (arc_x, arc_y)
    # Caught! Gentle happy hover centered between her raised open palms
    u = (p - 0.56) / 0.44
    bounce = math.sin(u * math.pi) * 16.0
    return (502.5 + math.sin(u * math.pi * 2.0) * 6.0, 163.2 - bounce)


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
    """Stray glowing star jumping/falling from top of stage with sparkle trail, tracked and caught."""
    p = max(0.0, min(1.0, float(proj.frame.get("idle_action_progress", 0.5))))
    env = math.sin(p * math.pi)
    if env <= 0.02:
        return
    fade = min(1.0, p / 0.08) * min(1.0, (1.0 - p) / 0.14)
    arc_x, arc_y = _catch_star_stage_pos(p)
    caught = p >= 0.54
    catch_pulse = math.sin(((p - 0.52) / 0.28) * math.pi) if 0.52 < p < 0.80 else 0.0
    cx, cy = proj.to_px_x(arc_x), proj.to_px_y(arc_y)
    sc = proj.sc

    painter.save()
    rad = (28.0 + catch_pulse * 22.0) * sc
    rg = QRadialGradient(QPointF(cx, cy), rad)
    rg.setColorAt(0.0, QColor(253, 224, 71, round(185 * fade)))
    rg.setColorAt(0.50, QColor(192, 132, 252, round(92 * fade)))
    rg.setColorAt(1.0, QColor(56, 189, 248, 0))
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(rg)
    painter.drawEllipse(QPointF(cx, cy), rad, rad)

    # Sparkle trail behind the descending star
    trail_steps = 5 if not caught else 3
    for trail_i in range(1, trail_steps + 1):
        tp = max(0.0, p - trail_i * 0.042)
        tx_s, ty_s = _catch_star_stage_pos(tp)
        draw_crystal_star(
            painter,
            proj.to_px_x(tx_s),
            proj.to_px_y(ty_s),
            max(3.0, (10.5 - trail_i * 1.6)) * sc,
            t * 2.8 + trail_i * 0.7,
            trail_i % 3,
            fade * max(0.0, 0.85 - trail_i * 0.16),
        )

    # Catch burst ring when she grabs it
    if catch_pulse > 0.05:
        bp = max(0.0, min(1.0, (p - 0.52) / 0.28))
        b_rad = (18.0 + bp * 42.0) * sc
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.setPen(QPen(QColor(253, 224, 71, round(220 * catch_pulse)), max(1.2, 2.4 * sc)))
        painter.drawEllipse(QPointF(cx, cy), b_rad, b_rad)
        for bi in range(6):
            ang = bi * (math.pi / 3.0) + bp * 0.6
            bx_p = cx + math.cos(ang) * (b_rad * 0.92)
            by_p = cy + math.sin(ang) * (b_rad * 0.92)
            draw_crystal_star(painter, bx_p, by_p, (7.0 + catch_pulse * 4.0) * sc, t * 4.0 + bi, bi % 3, catch_pulse * 0.95)

    stray_pix = _load_optional_prop_pixmap("prop-stray-star")
    if stray_pix is not None and not stray_pix.isNull():
        w = (54.0 + catch_pulse * 12.0) * sc
        h = w * (stray_pix.height() / max(1.0, float(stray_pix.width())))
        painter.save()
        painter.setOpacity(painter.opacity() * fade)
        painter.translate(cx, cy)
        painter.rotate(math.sin(t * 3.8) * 14.0 + (0.0 if caught else -18.0 * (1.0 - p / 0.56)))
        painter.drawPixmap(QRectF(-w * 0.5, -h * 0.5, w, h), stray_pix, QRectF(stray_pix.rect()))
        painter.restore()
    else:
        draw_crystal_star(painter, cx, cy, (18.0 + catch_pulse * 6.0) * sc, t * 3.5, 2, fade * 0.98)
    painter.restore()


def paint_idle_action_fx_over_pose(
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
    """Render floating wink~~~ particles and pose-overlaid action props/FX that must stay visible in hybrid-v6."""
    particles = frame.get("transition_particles") or []
    wink_particles = [tp for tp in particles if isinstance(tp, dict) and tp.get("kind") == "wink_text"]
    ia = str(frame.get("idle_action") or "none")
    pose_mix = float(frame.get("action_pose_mix", 0.0))
    if not wink_particles and (ia == "none" or pose_mix < 0.35):
        return

    proj = _StageProj.from_stage(stage_rect, sim, manifest, layer_pixmaps, frame, scale_factor)
    t = float(frame.get("t", 0.0))
    p = max(0.0, min(1.0, float(frame.get("idle_action_progress", 0.5))))
    env = math.sin(p * math.pi)
    sc = proj.sc
    nx, ny = proj.neck_anchor

    painter.save()
    painter.translate(stage_rect.left(), stage_rect.top())

    # Always draw floating wink~~~ text particles (even when pose_mix is 0 or 1)
    for tp in wink_particles:
        age = float(tp.get("age", 0.0))
        dur = max(0.2, float(tp.get("dur", 1.65)))
        u = max(0.0, min(1.0, age / dur))
        fade = min(1.0, u / 0.14) * max(0.0, 1.0 - max(0.0, (u - 0.52) / 0.48))
        if fade <= 0.02:
            continue
        px = proj.to_px_x(float(tp.get("x", nx + 88.0)))
        py = proj.to_px_y(float(tp.get("y", ny - 108.0)) + math.sin(age * 6.5) * 6.0)
        txt = str(tp.get("text") or "wink~~~")
        painter.save()
        painter.translate(px, py)
        painter.rotate(-6.0 + math.sin(age * 4.2) * 3.0)
        f = QFont("Segoe Print", max(9, round((13.0 + u * 2.5) * sc)), QFont.Weight.Bold)
        f.setItalic(True)
        painter.setFont(f)
        # Soft luminous outline + vivid pink-indigo ink for high contrast on both light & dark themes
        painter.setPen(QColor(255, 255, 255, round(240 * fade)))
        for ox, oy in ((-1.3, 0.0), (1.3, 0.0), (0.0, -1.3), (0.0, 1.3)):
            painter.drawText(QPointF(ox, oy), txt)
        painter.setPen(QColor(236, 72, 153, round(252 * fade)))
        painter.drawText(QPointF(0.0, 0.0), txt)
        painter.restore()

    # Overlay props/FX when pose_*.webp is active (pose_mix >= 0.35), avoiding double-draw when pose_mix < 0.35
    if pose_mix >= 0.35 and not compact_perch and bool(frame.get("cat_visible", True)):
        if ia == "catch_star":
            _draw_catch_star_prop(painter, proj, t)
        elif ia == "ear_radar":
            ear_tips = proj.geom.get("earTips")
            tips = (
                (_pt_tuple(ear_tips[0], (348.0, 66.0)), _pt_tuple(ear_tips[1], (672.0, 66.0)))
                if isinstance(ear_tips, (list, tuple)) and len(ear_tips) >= 2
                else ((348.0, 66.0), (672.0, 66.0))
            )
            act_i = 0 if math.sin(t * 9.5) >= 0.0 else 1
            tip = tips[act_i]
            tx0, ty0 = proj.to_px_x(tip[0]), proj.to_px_y(tip[1] - 12.0)
            draw_crystal_star(painter, tx0, ty0 - 4.0 * sc, 11.0 * sc * (0.7 + 0.3 * env), t * 3.5, 2, 0.94 * env)
            painter.save()
            painter.setBrush(Qt.BrushStyle.NoBrush)
            for ri in range(2):
                pa = (t * 1.8 + ri * 0.5) % 1.0
                rad_a = (14.0 + pa * 28.0) * sc
                al_a = round(math.sin(pa * math.pi) * 225 * env)
                painter.setPen(QPen(QColor(56, 189, 248, al_a) if ri == 0 else QColor(251, 191, 36, al_a), max(1.2, 2.2 * sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
                painter.drawArc(QRectF(tx0 - rad_a, ty0 - rad_a, rad_a * 2.0, rad_a * 2.0), 125 * 16 if act_i == 0 else -15 * 16, 70 * 16)
            painter.restore()
        elif ia == "play_tail":
            tail_cx = float(getattr(sim, "anchor_tail", (825.0, 600.0))[0])
            tail_cy = float(getattr(sim, "anchor_tail", (825.0, 600.0))[1])
            if p < 0.42:
                # Phase 1: gentle petting heart sprite pulse
                hp = math.sin((p / 0.42) * math.pi)
                hx, hy = proj.to_px_x(tail_cx + 12.0), proj.to_px_y(tail_cy - 54.0 - hp * 16.0)
                if not _draw_fx_sprite(painter, "fx-heart", hx, hy, (20.0 + 6.0 * hp) * sc, rot_deg=math.sin(t * 4.5) * 8.0, alpha=0.95 * hp):
                    draw_crystal_star(painter, hx, hy, 9.5 * sc * hp, t * 2.5, 1, 0.92 * hp)
            else:
                # Phase 2: tail springs free! energetic sparkle burst (no crude vector arcs)
                wp = (p - 0.42) / 0.58
                w_env = math.sin(wp * math.pi)
                draw_crystal_star(painter, proj.to_px_x(tail_cx - 18.0 + math.sin(t * 14.0) * 10.0), proj.to_px_y(tail_cy - 22.0), 9.5 * sc * w_env, -t * 4.0, 0, 0.92 * w_env)
                draw_crystal_star(painter, proj.to_px_x(tail_cx + 38.0 + math.sin(t * 11.0) * 12.0), proj.to_px_y(tail_cy - 68.0), 11.5 * sc * w_env, t * 5.0, 1, 0.96 * w_env)
        elif ia == "peek_master" and p >= 0.42:
            hp = math.sin(min(1.0, (p - 0.42) / 0.44) * math.pi)
            hx = proj.to_px_x(getattr(sim, "anchor_head", (512.0, 260.0))[0] + 106.0)
            hy = proj.to_px_y(getattr(sim, "anchor_head", (512.0, 260.0))[1] - 26.0 - hp * 16.0)
            if not _draw_fx_sprite(painter, "fx-heart", hx, hy, (22.0 + 6.0 * hp) * sc, rot_deg=math.sin(t * 4.0) * 7.0, alpha=0.96 * hp):
                draw_crystal_star(painter, hx, hy, 10.0 * sc * hp, t * 2.6, 1, 0.94 * hp)
        elif ia == "chin_rest":
            draw_crystal_star(painter, proj.to_px_x(nx + 108.0 + math.sin(t * 2.8) * 6.0), proj.to_px_y(ny - 92.0 + math.cos(t * 2.2) * 5.0), 10.0 * sc * env, t * 2.1, 2, 0.92 * env)
        elif ia == "count_stars":
            for bx, by, th, pal in ((nx + 134.0, ny - 214.0, 0.12, 0), (nx + 192.0, ny - 250.0, 0.38, 1), (nx + 246.0, ny - 222.0, 0.62, 2)):
                if p >= th:
                    pop = max(0.0, min(1.0, (p - th) / 0.16)) * env
                    draw_crystal_star(painter, proj.to_px_x(bx), proj.to_px_y(by + math.sin(t * 2.5 + pal) * 4.0), 19.0 * sc * pop, t * 1.4 + pal, pal, 0.96 * pop)
        elif ia == "warm_paws":
            for bi in range(3):
                bp = (t * 0.85 + bi * 0.33 + 0.12) % 1.0
                ba = round(math.sin(bp * math.pi) * 212 * env)
                painter.setBrush(QColor(255, 240, 248, ba))
                painter.setPen(QPen(QColor(167, 139, 250, round(ba * 0.9)), max(1.0, 1.3 * sc)))
                painter.drawEllipse(proj.pt(nx + math.sin(t * 3.0 + bi * 2.1) * 11.0, ny - 6.0 - bp * 44.0), (10.0 + bp * 6.0) * sc, (6.5 + bp * 4.2) * sc)
        elif ia == "sip_milk_tea":
            for si in range(2):
                sp = (t * 0.65 + si * 0.5) % 1.0
                sa = round(math.sin(sp * math.pi) * 195 * env)
                painter.setBrush(QColor(255, 251, 235, sa))
                painter.setPen(Qt.PenStyle.NoPen)
                painter.drawEllipse(proj.pt(nx + 42.0 + math.sin(t * 3.2 + si * 2.2) * 8.0, ny - 16.0 - sp * 36.0), (6.0 + sp * 4.5) * sc, (4.5 + sp * 3.0) * sc)
        elif ia == "double_blink_daze":
            cy_db = _pt_tuple(proj.geom.get("starRingCenter"), (nx, 108.0))[1] + 28.0
            for ni in range(3):
                ang_d = t * 1.8 + (ni * math.pi * 2.0) / 3.0
                draw_crystal_star(painter, proj.to_px_x(nx + math.cos(ang_d) * 150.0), proj.to_px_y(cy_db + math.sin(ang_d) * 26.0), (11.5 + ni * 1.6) * sc, t * 2.0 + ni, ni % 3, 0.95 * env)
        elif ia == "look_around":
            if 0.08 <= p <= 0.42:
                le = math.sin(((p - 0.08) / 0.34) * math.pi)
                draw_crystal_star(painter, proj.to_px_x(nx - 148.0), proj.to_px_y(ny - 92.0), 11.5 * sc * le, t * 3.0, 0, 0.9 * le)
            elif 0.55 <= p <= 0.88:
                re = math.sin(((p - 0.55) / 0.33) * math.pi)
                draw_crystal_star(painter, proj.to_px_x(nx + 148.0), proj.to_px_y(ny - 92.0), 11.5 * sc * re, -t * 3.0, 1, 0.9 * re)
        elif ia == "shift_posture" and 0.25 <= p <= 0.90:
            se = math.sin(((p - 0.25) / 0.65) * math.pi)
            draw_crystal_star(painter, proj.to_px_x(nx - 122.0), proj.to_px_y(ny - 62.0 - se * 28.0), 10.5 * sc * se, t * 2.6, 2, 0.92 * se)
            draw_crystal_star(painter, proj.to_px_x(nx + 122.0), proj.to_px_y(ny - 62.0 - se * 28.0), 10.5 * sc * se, -t * 2.6, 0, 0.92 * se)
        elif ia == "stretch_yawn":
            draw_crystal_star(painter, proj.to_px_x(nx - 134.0), proj.to_px_y(ny - 140.0 - env * 14.0), 12.0 * sc * env, t * 2.4, 2, 0.92 * env)
            draw_crystal_star(painter, proj.to_px_x(nx + 134.0), proj.to_px_y(ny - 140.0 - env * 14.0), 12.0 * sc * env, -t * 2.4, 1, 0.92 * env)
        elif ia == "groom_paw":
            draw_crystal_star(painter, proj.to_px_x(nx + 94.0 + math.sin(t * 7.0) * 6.0), proj.to_px_y(ny - 58.0 + math.cos(t * 7.0) * 4.0), 9.5 * sc * env, t * 3.0, 1, 0.90 * env)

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
        cx, cy = proj.project_head_point(ex, ey + 1.5, layer_name="head_base")
        rx, ry = max(2.2, erx * hsx * 0.78), max(2.0, ery * hsy * 0.74)
        painter.save()
        painter.translate(cx, cy)
        painter.rotate(head_rot)
        clip = QPainterPath()
        clip.addEllipse(QPointF(0.0, 0.0), rx, ry)
        painter.setClipPath(clip)

        veil = QRadialGradient(QPointF(0.0, 0.0), max(rx, ry))
        veil.setColorAt(0.0, QColor(250, 248, 255, 252))
        veil.setColorAt(0.74, QColor(232, 236, 255, 242))
        veil.setColorAt(1.0, QColor(210, 218, 254, 198))
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(veil)
        painter.drawEllipse(QPointF(0.0, 0.0), rx, ry)

        spiral = QPainterPath()
        steps, turns, rot0 = 34, 1.85, t * 10.5
        for i in range(steps + 1):
            u = i / steps
            ang = rot0 + u * turns * 2.0 * math.pi
            px = math.cos(ang) * (rx * 0.86 * u)
            py = math.sin(ang) * (ry * 0.86 * u)
            if i == 0:
                spiral.moveTo(QPointF(px, py))
            else:
                spiral.lineTo(QPointF(px, py))
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.setPen(QPen(QColor(167, 139, 250, 200), max(1.6, 2.35 * sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        painter.drawPath(spiral)
        painter.setPen(QPen(QColor(79, 70, 229, 236), max(0.95, 1.45 * sc), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        painter.drawPath(spiral)
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(QColor(255, 255, 255, 220))
        painter.drawEllipse(QPointF(-rx * 0.24, -ry * 0.26), max(1.1, rx * 0.14), max(1.0, ry * 0.14))
        painter.restore()

    hb = proj.sim.manifest.get("headBounds") or [332.0, 112.0, 668.0, 415.0]
    head_top_y = float(hb[1]) if len(hb) >= 2 else 112.0
    chair_entry = proj.layer_pixmaps.get("chair_back")
    chair_top_y = float(chair_entry[1][1]) if chair_entry and len(chair_entry) >= 2 else 92.0
    halo_y = max(28.0, min(head_top_y, chair_top_y) - 24.0)
    hx, hy = proj.project_head_point(proj.neck_anchor[0], halo_y, z=0.32)
    orbit_rx = max(26.0, 68.0 * proj.sc)
    orbit_ry = max(7.0, 16.0 * proj.sc)
    star_base = max(4.2, 10.5 * proj.sc)

    painter.setBrush(Qt.BrushStyle.NoBrush)
    painter.setPen(QPen(QColor(165, 180, 252, 92), max(0.9, 1.2 * proj.sc), Qt.PenStyle.DashLine))
    painter.drawEllipse(QPointF(hx, hy), orbit_rx, orbit_ry)

    stars = []
    for i in range(3):
        ang = t * 4.2 + i * (2.0 * math.pi / 3.0)
        depth = math.sin(ang)
        stars.append((depth, ang, i))
    stars.sort(key=lambda item: item[0])
    for depth, ang, idx in stars:
        s_mul = 0.78 + 0.30 * ((depth + 1.0) * 0.5)
        alpha = 0.62 + 0.36 * ((depth + 1.0) * 0.5)
        draw_crystal_star(
            painter,
            hx + math.cos(ang) * orbit_rx,
            hy + math.sin(ang) * orbit_ry,
            star_base * s_mul,
            ang * 0.85,
            idx % 3,
            alpha,
        )
    painter.restore()


def _draw_claw_swipe_arc(
    painter: QPainter, proj: _StageProj, arm_joints: dict[str, Any] | None = None
) -> None:
    _ = arm_joints
    p = float(proj.frame.get("claw_slash_progress", -1.0))
    if p < 0.0 or p > 1.0:
        return
    ui_s = proj.sc
    side = str(proj.frame.get("claw_slash_side") or "left")
    is_right = side == "right"
    # Place fx-pounce-paw cleanly in open flanking sky beside shoulder/head (never cluttering keyboard fingers)
    bx = max(120.0, min(904.0, (838.0 + p * 26.0) if is_right else (186.0 - p * 26.0)))
    by = max(140.0, min(420.0, 326.0 - p * 34.0))
    px_fx, py_fx = proj.to_px_x(bx), proj.to_px_y(by)
    alpha = max(0.0, min(1.0, 1.0 - p * p))
    if alpha <= 0.02:
        return
    # fx-pounce-paw.webp points top-right unflipped (#11); flip horizontally for left-side swipe
    flip_x = not is_right
    rot_deg = (12.0 - p * 24.0) * (-1.0 if flip_x else 1.0)
    paw_sz = (176.0 + p * 32.0) * ui_s
    # Use generated fx-pounce-paw + trailing fx-sparkle (zero crude 3-line vector arcs)
    if _draw_fx_sprite(painter, "fx-pounce-paw", px_fx, py_fx, paw_sz, rot_deg=rot_deg, alpha=alpha, flip_x=flip_x):
        _draw_fx_sprite(painter, "fx-sparkle", px_fx + (54.0 if flip_x else -54.0) * ui_s, py_fx - 38.0 * ui_s, (24.0 + p * 6.0) * ui_s, rot_deg=p * 65.0, alpha=alpha * 0.92)
        _draw_fx_sprite(painter, "fx-sparkle", px_fx + (-42.0 if flip_x else 42.0) * ui_s, py_fx + 30.0 * ui_s, (18.0 + p * 5.0) * ui_s, rot_deg=-p * 55.0, alpha=alpha * 0.88)
    else:
        draw_crystal_star(painter, px_fx, py_fx, (14.0 + p * 8.0) * ui_s, p * 1.4, 1, alpha)


def _draw_bug_swat_fx(painter: QPainter, proj: _StageProj, kb_drop: float) -> None:
    phase = str(proj.frame.get("bug_phase") or "none")
    if phase == "none":
        return
    ui_s = proj.sc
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
    ui_s = proj.sc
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

    # Position recap card cleanly in upper sky above crown so it never crushes over the keyboard spacebar or lantern (VIS-03)
    is_en = str(proj.frame.get("language") or "zh") == "en"
    title_font = QFont("Microsoft YaHei UI", max(8, round(8.5 * max(0.95, ui_s * 3.6))), QFont.Weight.Bold)
    body_font = QFont("Consolas", max(7, round(8.0 * max(0.95, ui_s * 3.6))), QFont.Weight.Bold)
    title_txt = "🌙 Daily Recap · Goodnight nya" if is_en else "🌙 今日战绩 · 晚安喵"
    recap_line = f"{n_tasks} tasks · {tot_tok} tok · {usd_str}" if is_en else f"{n_tasks} 任务 · {tot_tok} tok · {usd_str}"
    highlights: list[str] = []
    focus_ms = int(summary.get("longest_focus_ms") or summary.get("max_duration_ms") or 0)
    if focus_ms >= 60_000:
        mins = max(1, round(focus_ms / 60_000))
        highlights.append(f"Focus {mins}m" if is_en else f"专注 {mins}分")
    peak_cpm = int(summary.get("peak_cpm") or 0)
    if peak_cpm > 0:
        unit = "cpm" if str(proj.frame.get("speed_unit") or summary.get("speed_unit") or "wpm").strip().lower() == "cpm" else "wpm"
        if unit == "cpm":
            highlights.append(f"Peak {peak_cpm} CPM" if is_en else f"峰值 {peak_cpm} CPM")
        else:
            peak_wpm = int(summary.get("peak_wpm") or round(peak_cpm / 5.0))
            highlights.append(f"Peak {peak_wpm} WPM" if is_en else f"峰值 {peak_wpm} WPM")
    errs_fixed = int(summary.get("errors_fixed") or 0)
    if errs_fixed > 0:
        highlights.append(f"{errs_fixed} fixed" if is_en else f"修 {errs_fixed} 错")
    hi_line = " · ".join(highlights[:2])

    painter.setFont(title_font)
    title_fm = painter.fontMetrics()
    painter.setFont(body_font)
    body_fm = painter.fontMetrics()
    pad_x = 12.0
    need_w = max(title_fm.horizontalAdvance(title_txt), body_fm.horizontalAdvance(recap_line), body_fm.horizontalAdvance(hi_line) if hi_line else 0) + pad_x * 2.0
    cw = min(max(120.0, proj.sw - 12.0), max(168.0, need_w))
    row_h = max(12.0, title_fm.height())
    body_h = max(11.0, body_fm.height())
    ch = row_h + body_h + (body_h if hi_line else 0.0) + 7.0
    card_cx = proj.sw * 0.5
    # Place card cleanly between Row 1 status pills (~28px) and cat ears (stage_top + ~18px) with breathing gaps (VIS-03)
    if proj.stage_top >= ch + 18.0:
        band_top = -proj.stage_top + 31.0
        band_bot = 14.0
        card_cy = (band_top + band_bot) * 0.5
        if card_cy - ch * 0.5 < band_top:
            card_cy = band_top + ch * 0.5
    elif proj.stage_top >= ch + 6.0:
        card_cy = -ch * 0.5 - 3.0
    else:
        card_cy = ch * 0.5 + 2.0
    card_r = QRectF(card_cx - cw * 0.5, card_cy - ch * 0.5, cw, ch)
    _draw_starry_card(painter, card_r, 9.0, kind="cozy", border_width=1.3)
    painter.setFont(title_font)
    painter.setPen(LS_GOLD_INK)
    painter.drawText(
        QRectF(card_r.left() + 6, card_r.top() + 3.0, card_r.width() - 12, row_h),
        Qt.AlignmentFlag.AlignCenter,
        title_txt,
    )
    painter.setFont(body_font)
    painter.setPen(LS_INK)
    painter.drawText(
        QRectF(card_r.left() + 6, card_r.top() + 3.0 + row_h, card_r.width() - 12, body_h),
        Qt.AlignmentFlag.AlignCenter,
        recap_line,
    )
    if hi_line:
        painter.setPen(LS_INDIGO)
        painter.drawText(
            QRectF(card_r.left() + 6, card_r.top() + 3.0 + row_h + body_h, card_r.width() - 12, body_h),
            Qt.AlignmentFlag.AlignCenter,
            hi_line,
        )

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
    nx, ny = float(proj.neck_anchor[0]), float(proj.neck_anchor[1])
    portal_x, portal_y = _pt_tuple(proj.geom.get("fishPortal"), (nx + 242.0, ny - 83.0))
    eat_x, eat_y = _pt_tuple(proj.geom.get("fishEat"), (nx + 44.0, ny + 19.0))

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
    if proj.frame.get("reduced_motion"):
        return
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


_HEATMAP_CACHE: dict[str, tuple[tuple[Any, ...], QPixmap]] = {}


def _paint_desk_keyboard_overlay(
    painter: QPainter,
    proj: _StageProj,
    kb_drop: float,
    *,
    show_key_heatmap: bool = False,
    key_counts: dict[str, int] | None = None,
) -> None:
    """Render 2x-crisp full-size 104-key recessed cel-shaded keycaps with flush glow strictly BEHIND hands."""
    sc = proj.sc
    anim_map = proj.frame.get("key_press_anim") or {}
    quad = proj.desk_kb_quad
    desk_keys = proj.desk_keys
    painter.save()
    quad_pts = [QPointF(proj.to_px_x(bx), proj.to_px_y(by + kb_drop)) for bx, by in quad]
    clip_path = QPainterPath()
    clip_path.addPolygon(QPolygonF(quad_pts))
    painter.setClipPath(clip_path)

    # keyboard_fg already renders crisp 2x-supersampled 104-key keycaps & legends;
    # cache the static resting heatmap layer so unchanged counts aren't repainted polygon-by-polygon every frame.
    hm_counts: dict[str, int] = {}
    hm_max = 0
    if show_key_heatmap:
        sim_hits = getattr(proj.sim, "hit_counts", {}) or {}
        for k in desk_keys:
            code = k["code"]
            c = max(int((key_counts or {}).get(code, 0)), int(sim_hits.get(code, 0)))
            if c > 0:
                hm_counts[code] = c
                if c > hm_max:
                    hm_max = c
        if hm_max > 0:
            br_q = QPolygonF(quad_pts).boundingRect()
            x0, y0 = math.floor(br_q.left()), math.floor(br_q.top())
            cw, ch = max(2, math.ceil(br_q.right()) - x0 + 2), max(2, math.ceil(br_q.bottom()) - y0 + 2)
            hm_key = (
                x0, y0, cw, ch,
                round(sc, 3),
                round(kb_drop, 2),
                tuple((round(p.x(), 1), round(p.y(), 1)) for p in quad_pts),
                hm_max,
                tuple(sorted(hm_counts.items())),
            )
            cached = _HEATMAP_CACHE.get("heatmap")
            if cached is None or cached[0] != hm_key:
                pm = QPixmap(cw, ch)
                pm.fill(Qt.GlobalColor.transparent)
                hp = QPainter(pm)
                hp.setRenderHint(QPainter.RenderHint.Antialiasing, True)
                hp.translate(-x0, -y0)
                for k in desk_keys:
                    cnt = hm_counts.get(k["code"], 0)
                    if cnt <= 0:
                        continue
                    u0, v0 = float(k["u"]), float(k["v"])
                    u1, v1 = u0 + float(k["uw"]), v0 + float(k["vh"])
                    pts = (_bilerp_quad(quad, u0, v0), _bilerp_quad(quad, u1, v0), _bilerp_quad(quad, u1, v1), _bilerp_quad(quad, u0, v1))
                    poly_hm = QPolygonF([QPointF(proj.to_px_x(p[0]), proj.to_px_y(p[1] + kb_drop)) for p in pts])
                    hc = _heatmap_color(cnt, hm_max)
                    hc.setAlpha(round(135 + 75 * min(1.0, math.log1p(cnt) / max(1e-6, math.log1p(hm_max)))))
                    hp.setBrush(hc)
                    hp.setPen(QPen(QColor(255, 255, 255, 115), max(0.55, 0.75 * sc)))
                    hp.drawPolygon(poly_hm)
                hp.end()
                _HEATMAP_CACHE["heatmap"] = (hm_key, pm)
            painter.drawPixmap(x0, y0, _HEATMAP_CACHE["heatmap"][1])

    for k in desk_keys:
        code = k["code"]
        dep = max(0.0, min(1.0, float(anim_map.get(code, 0.0))))
        if dep <= 0.02:
            continue
        is_center = code in CENTER_HIGHLIGHT_CODES
        u0, v0 = float(k["u"]), float(k["v"])
        u1, v1 = u0 + float(k["uw"]), v0 + float(k["vh"])
        pts = (_bilerp_quad(quad, u0, v0), _bilerp_quad(quad, u1, v0), _bilerp_quad(quad, u1, v1), _bilerp_quad(quad, u0, v1))
        rest_poly = QPolygonF([QPointF(proj.to_px_x(p[0]), proj.to_px_y(p[1] + kb_drop)) for p in pts])
        press_shift = (2.4 if is_center else 2.0) * dep
        poly = QPolygonF([QPointF(proj.to_px_x(p[0]), proj.to_px_y(p[1] + kb_drop + press_shift)) for p in pts])
        glow_w = dep
        if k["side"] == "right":
            c_fill = QColor(244, 114, 182, round(212 * glow_w))
            c_rim = QColor(251, 207, 232, round(225 * glow_w))
        elif k["side"] == "space":
            c_fill = QColor(99, 102, 241, round(216 * glow_w))
            c_rim = QColor(199, 210, 254, round(228 * glow_w))
        elif is_center:
            c_fill = QColor(129, 140, 248, round(216 * glow_w))
            c_rim = QColor(224, 231, 255, round(230 * glow_w))
        else:
            c_fill = QColor(56, 189, 248, round(212 * glow_w))
            c_rim = QColor(186, 230, 253, round(226 * glow_w))
        # Dark recessed switch well shadow flush inside rest polygon
        painter.setBrush(QColor(30, 27, 75, round(138 * glow_w)))
        painter.setPen(Qt.PenStyle.NoPen)
        painter.drawPolygon(rest_poly)
        # Soft flush keycap-plane glow (stays strictly inside keycap plane, zero floating stars/halos)
        cx_p = sum(p.x() for p in poly) / 4.0
        cy_p = sum(p.y() for p in poly) / 4.0
        br_p = poly.boundingRect()
        r_flush = max(br_p.width(), br_p.height()) * (0.92 + 0.25 * glow_w)
        flush_grad = QRadialGradient(cx_p, cy_p, max(2.0, r_flush))
        flush_grad.setColorAt(0.0, QColor(c_fill.red(), c_fill.green(), c_fill.blue(), round(115 * glow_w)))
        flush_grad.setColorAt(0.6, QColor(c_fill.red(), c_fill.green(), c_fill.blue(), round(42 * glow_w)))
        flush_grad.setColorAt(1.0, QColor(c_fill.red(), c_fill.green(), c_fill.blue(), 0))
        painter.setBrush(flush_grad)
        painter.drawEllipse(QPointF(cx_p, cy_p), r_flush, r_flush * 0.65)
        # Depressed luminous keycap face with crisp cel rim
        painter.setBrush(c_fill)
        painter.setPen(QPen(c_rim, max(0.85, 1.2 * sc)))
        painter.drawPolygon(poly)
        # Legible crisp keycap legend when pressed
        lbl = str(k.get("label") or "")
        if dep > 0.25 and lbl and len(lbl) <= 3:
            painter.setFont(QFont("Consolas", max(5, round(5.2 * sc)), QFont.Weight.Bold))
            painter.setPen(QColor(255, 255, 255, round(242 * glow_w)))
            painter.drawText(br_p, Qt.AlignmentFlag.AlignCenter, lbl)
    painter.restore()


def _paint_center_key_glow_above_hands(painter: QPainter, proj: _StageProj, kb_drop: float) -> None:
    """No-op: Q3 locks keycap glow flush on the keyplate plane strictly BEHIND hands/fingers."""
    _ = (painter, proj, kb_drop)
    return


def hit_test_stage_desk_key(
    stage_rect: QRectF,
    wx: float,
    wy: float,
    *,
    sim: Any,
    manifest: dict[str, Any] | None,
) -> dict[str, Any] | None:
    """Hit-test widget point (wx, wy) against the 104-key desk keyboard quad."""
    sw, sh = max(1.0, float(stage_rect.width())), max(1.0, float(stage_rect.height()))
    bnx, bny = sim.widget_to_base_norm(wx - stage_rect.left(), wy - stage_rect.top(), sw, sh)
    bx, by = bnx * float(sim.base_w), bny * float(sim.base_h)
    geom = (manifest or {}).get("geometry") or {}
    quad = _poly_tuples(geom.get("deskKbQuad"), DEFAULT_DESK_KB_QUAD)
    return hit_test_desk_key(quad, bx, by, resolve_desk_keys(manifest))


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
