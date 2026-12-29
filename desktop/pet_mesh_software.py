"""Software QPainter ArtMesh fallback renderer extracted from pet_mesh_renderer.py."""

from __future__ import annotations

import logging
import math
from pathlib import Path
from typing import Any

import numpy as np
from PyQt6.QtCore import QPointF, QRectF, Qt
from PyQt6.QtGui import (
    QColor,
    QImage,
    QPainter,
    QPainterPath,
    QPen,
    QPixmap,
    QPolygonF,
    QTransform,
)

_LOG = logging.getLogger("gemini_cat.renderer")

try:
    from pet_mesh_deformer import ArtMeshDeformer, _clamp, _rot_point
except ImportError:
    from .pet_mesh_deformer import ArtMeshDeformer, _clamp, _rot_point


class SoftwareArtMeshRenderer:
    """Pure QPainter + QTransform + QPainterPath eye-aperture stencil fallback renderer."""

    def __init__(self) -> None:
        self.manifest: dict[str, Any] = {}
        self.layer_pixmaps: dict[str, tuple[QPixmap, tuple[int, int, int, int]]] = {}
        self._feathered_pose_pixmaps: dict[str, QPixmap] = {}
        self._eye_skin_colors: dict[str, QColor] = {}
        self._bell_pix: QPixmap | None = None
        self._desk_pix: QPixmap | None = None
        self._desk_pix_dark: QPixmap | None = None
        self._bell_rendered_last: bool = False
        self.deformer: ArtMeshDeformer | None = None
        self.last_arm_joints: dict[str, dict[str, Any] | None] = {"L": None, "R": None}

    def set_atlas(
        self,
        atlas_path: Path,
        manifest: dict[str, Any],
        *,
        rgba_data: np.ndarray | None = None,
        atlas_image: QImage | None = None,
        desk_image: QImage | None = None,
        bell_image: QImage | None = None,
    ) -> None:
        self.manifest = manifest or {}
        self.deformer = ArtMeshDeformer(self.manifest)
        self._feathered_pose_pixmaps = {}
        self._eye_skin_colors = {}
        self._bell_pix = None
        self._desk_pix = None
        self._desk_pix_dark = None
        self._bell_rendered_last = False
        if desk_image is not None and not desk_image.isNull():
            self._desk_pix = QPixmap.fromImage(desk_image)
        else:
            for ext in (".webp", ".png"):
                dp = Path(atlas_path).parent / f"prop-desk-table{ext}"
                if dp.exists():
                    dpix = QPixmap(str(dp))
                    if not dpix.isNull():
                        self._desk_pix = dpix
                        break
        for ext in (".webp", ".png"):
            dp_d = Path(atlas_path).parent / f"prop-desk-table-dark{ext}"
            if dp_d.exists():
                dpix_d = QPixmap(str(dp_d))
                if not dpix_d.isNull():
                    self._desk_pix_dark = dpix_d
                    break
        if bell_image is not None and not bell_image.isNull():
            self._bell_pix = QPixmap.fromImage(bell_image)
        else:
            for ext in (".webp", ".png"):
                bp = Path(atlas_path).parent / f"prop-bell-bow{ext}"
                if bp.exists():
                    bpix = QPixmap(str(bp))
                    if not bpix.isNull():
                        self._bell_pix = bpix
                        break
        if atlas_image is not None and not atlas_image.isNull():
            pix = QPixmap.fromImage(atlas_image)
        else:
            pix = QPixmap(str(atlas_path))
            if pix.isNull() and atlas_path.suffix.lower() == ".webp":
                png_path = atlas_path.with_suffix(".png")
                if png_path.exists():
                    pix = QPixmap(str(png_path))
        self.layer_pixmaps = {}
        if pix.isNull():
            _LOG.error("Software renderer failed to load atlas: %s", atlas_path)
            return
        if self.deformer is not None:
            try:
                if rgba_data is not None and rgba_data.ndim == 3 and rgba_data.shape[2] >= 4:
                    self.deformer.set_atlas_rgba(rgba_data)
                else:
                    simg = pix.toImage()
                    if simg.format() != QImage.Format.Format_RGBA8888:
                        simg = simg.convertToFormat(QImage.Format.Format_RGBA8888)
                    ptr = simg.constBits()
                    ptr.setsize(simg.sizeInBytes())
                    bpl = simg.bytesPerLine()
                    raw_buf = np.frombuffer(ptr, dtype=np.uint8).reshape(simg.height(), bpl)
                    rgba_arr = raw_buf[:, : simg.width() * 4].reshape(simg.height(), simg.width(), 4).copy()
                    self.deformer.set_atlas_rgba(rgba_arr)
            except Exception as exc:
                _LOG.debug("Software atlas RGBA extraction failed: %s", exc)
        for name, meta in (self.manifest.get("layers") or {}).items():
            ax, ay, aw, ah = (int(v) for v in meta["atlas"])
            ox, oy, ow, oh = (int(v) for v in meta["orig"])
            self.layer_pixmaps[name] = (pix.copy(ax, ay, aw, ah), (ox, oy, ow, oh))
        self._prepare_feathered_poses()
        self._sample_eye_skin_colors()

    def _prepare_feathered_poses(self) -> None:
        """Pre-apply vertical upper crossfade ramp on pose_left_tap / pose_right_tap matching GPU deformer."""
        if self.deformer is None:
            return
        puf = self.deformer.pose_upper_fade
        y_start, y_span = puf["yStart"], puf["ySpan"]
        for pname in ("pose_left_tap", "pose_right_tap"):
            if pname not in self.layer_pixmaps:
                continue
            pix, (_ox, oy, _ow, oh) = self.layer_pixmaps[pname]
            if pix.isNull() or pix.height() <= 0:
                continue
            img = pix.toImage().convertToFormat(QImage.Format.Format_RGBA8888)
            h, w = img.height(), img.width()
            ptr = img.bits()
            ptr.setsize(img.sizeInBytes())
            arr = np.frombuffer(ptr, dtype=np.uint8).reshape(h, img.bytesPerLine())[:, : w * 4].reshape(h, w, 4).copy()
            ys = float(oy) + (np.arange(h, dtype=np.float32) / max(1.0, float(h - 1))) * float(oh)
            t_up = np.clip((ys - y_start) / y_span, 0.0, 1.0)
            up_m = (t_up * t_up * (3.0 - 2.0 * t_up))[:, None]
            arr[:, :, 3] = np.clip(np.round(arr[:, :, 3].astype(np.float32) * up_m), 0, 255).astype(np.uint8)
            out_img = QImage(arr.data, w, h, w * 4, QImage.Format.Format_RGBA8888).copy()
            self._feathered_pose_pixmaps[pname] = QPixmap.fromImage(out_img)

    def _sample_eye_skin_colors(self) -> None:
        """Sample warm cheek/lid skin color near each eye aperture for ghost-free blink fallback."""
        if self.deformer is None or "head_base" not in self.layer_pixmaps:
            return
        hpix, (hox, hoy, how, hoh) = self.layer_pixmaps["head_base"]
        if hpix.isNull():
            return
        img = hpix.toImage().convertToFormat(QImage.Format.Format_RGBA8888)
        iw, ih = img.width(), img.height()
        sx_ratio = iw / max(1.0, float(how))
        sy_ratio = ih / max(1.0, float(hoh))
        for side in ("L", "R"):
            ap = self.deformer.eye_aperture.get(side) or {}
            ecx = float(ap.get("cx", 440.0 if side == "L" else 551.0))
            ecy = float(ap.get("cy", 300.0 if side == "L" else 294.0))
            erx = max(16.0, float(ap.get("rx", 20.0)))
            ery = max(12.0, float(ap.get("ry", 15.0)))
            samples: list[tuple[int, int, int]] = []
            for dx, dy in (
                (0.0, ery * 1.45),
                (-erx * 0.65, ery * 1.35),
                (erx * 0.65, ery * 1.35),
                (0.0, -ery * 1.15),
            ):
                px = int(round((ecx + dx - hox) * sx_ratio))
                py = int(round((ecy + dy - hoy) * sy_ratio))
                if 0 <= px < iw and 0 <= py < ih:
                    col = img.pixelColor(px, py)
                    if col.alpha() > 200 and col.red() > col.blue() + 8 and col.red() > 175:
                        samples.append((col.red(), col.green(), col.blue()))
            if samples:
                n = len(samples)
                self._eye_skin_colors[side] = QColor(
                    round(sum(c[0] for c in samples) / n),
                    round(sum(c[1] for c in samples) / n),
                    round(sum(c[2] for c in samples) / n),
                )
            else:
                self._eye_skin_colors[side] = QColor(253, 232, 224)

    def render_to_painter(
        self,
        painter: QPainter,
        stage_rect: QRectF,
        frame: dict[str, Any],
        *,
        zoom_x: float,
        zoom_y: float,
        cx: float,
        cy: float,
        compact_perch: bool = False,
        pass_stage: str = "all",
    ) -> None:
        if self.deformer is None or not self.layer_pixmaps:
            return
        sw, sh = stage_rect.width(), stage_rect.height()
        if sw <= 1.0 or sh <= 1.0:
            return

        def to_px_x(bx: float) -> float:
            return ((((bx - cx) / 512.0) * zoom_x) * 0.5 + 0.5) * sw

        def to_px_y(by: float) -> float:
            return ((((by - cy) / 512.0) * zoom_y) * 0.5 + 0.5) * sh

        px_sx = (sw * 0.5 * zoom_x) / 512.0
        px_sy = (sh * 0.5 * zoom_y) / 512.0
        walking_in = bool(frame.get("cat_visible", True)) and abs(float(frame.get("entrance_offset_x", 0.0))) > 1.5
        hide_desk_chair = compact_perch or walking_in or bool(frame.get("simplify_props", False))

        painter.save()
        painter.translate(stage_rect.left(), stage_rect.top())
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)

        ms = frame.get("milestone") or {}
        bs = float(ms.get("body_scale", 1.0))
        hs = float(ms.get("head_scale", 1.0))
        ent_x = float(frame.get("entrance_offset_x", 0.0))
        ent_y = float(frame.get("entrance_hop_y", 0.0))
        sq_x = float(frame.get("squash_x", 1.0))
        sq_y = float(frame.get("squash_y", 1.0))
        hip_sway = float(frame.get("hip_sway", 0.0))
        hip = self.deformer.hip_anchor
        neck = self.deformer.neck_anchor
        head_pv = self.deformer.head_pivot
        neck_shift_y = (neck[1] - hip[1]) * (bs - 1.0)

        def apply_xform(*, mode: str = "none", head_warp: bool = False, rot: float = 0.0, piv: tuple[float, float] | None = None) -> None:
            if abs(ent_x) > 1e-3 or abs(ent_y) > 1e-3:
                painter.translate(ent_x * px_sx, ent_y * px_sy)
            if abs(sq_x - 1.0) > 1e-3 or abs(sq_y - 1.0) > 1e-3:
                ax, ay = to_px_x(hip[0]), to_px_y(self.deformer.squash_anchor_y)
                painter.translate(ax, ay)
                painter.scale(sq_x, sq_y)
                painter.translate(-ax, -ay)
            if mode == "body" and abs(hip_sway) > 1e-3:
                ax, ay = to_px_x(hip[0]), to_px_y(hip[1])
                painter.translate(ax, ay)
                painter.rotate(hip_sway * 0.45)
                painter.translate(-ax, -ay)
            if mode in ("hair_back", "head"):
                painter.translate(0.0, neck_shift_y * px_sy)
            if mode == "body" and abs(bs - 1.0) > 1e-3:
                ax, ay = to_px_x(hip[0]), to_px_y(hip[1])
                painter.translate(ax, ay)
                painter.scale(bs, bs)
                painter.translate(-ax, -ay)
            elif mode == "head" and abs(hs - 1.0) > 1e-3:
                ax, ay = to_px_x(neck[0]), to_px_y(neck[1])
                painter.translate(ax, ay)
                painter.scale(hs, hs)
                painter.translate(-ax, -ay)
            elif mode == "hair_back" and (abs(hs - 1.0) > 1e-3 or abs(bs - 1.0) > 1e-3):
                ax, ay = to_px_x(neck[0]), to_px_y(neck[1])
                painter.translate(ax, ay)
                painter.scale(hs, (hs + bs) * 0.5)
                painter.translate(-ax, -ay)
            if head_warp:
                hx, hy = to_px_x(head_pv[0] + float(frame.get("head_tx", 0.0))), to_px_y(head_pv[1] + float(frame.get("head_ty", 0.0)))
                painter.translate(hx, hy)
                painter.rotate(float(frame.get("head_rot_deg", 0.0)))
                painter.translate(-to_px_x(head_pv[0]), -to_px_y(head_pv[1]))
            if abs(rot) > 1e-3 and piv is not None:
                px, py = to_px_x(piv[0]), to_px_y(piv[1])
                painter.translate(px, py)
                painter.rotate(rot)
                painter.translate(-px, -py)

        def draw_sprite(
            name: str,
            *,
            tx: float = 0.0,
            ty: float = 0.0,
            rot: float = 0.0,
            piv: tuple[float, float] | None = None,
            alpha: float = 1.0,
            mode: str = "none",
            head_warp: bool = False,
            use_feathered: bool = False,
        ) -> None:
            if alpha <= 0.01 or name not in self.layer_pixmaps:
                return
            pix, (ox, oy, ow, oh) = self.layer_pixmaps[name]
            if use_feathered and name in self._feathered_pose_pixmaps:
                pix = self._feathered_pose_pixmaps[name]
            painter.save()
            painter.setOpacity(painter.opacity() * _clamp(alpha, 0.0, 1.0))
            apply_xform(mode=mode, head_warp=head_warp, rot=rot, piv=piv)
            dest = QRectF(to_px_x(ox + tx), to_px_y(oy + ty), ow * px_sx, oh * px_sy)
            painter.drawPixmap(dest, pix, QRectF(0, 0, pix.width(), pix.height()))
            painter.restore()

        pivots = self.manifest.get("pivots") or {}
        hair_p = frame.get("hair_physics") or {}
        happy_mix = _clamp(float(frame.get("happy_mix", 0.0)), 0.0, 1.0)
        blink_mix = _clamp(float(frame.get("blink_mix", 0.0)), 0.0, 1.0)
        squint_mix = _clamp(float(frame.get("squint_mix", 0.0)), 0.0, 1.0)
        blush_mix = _clamp(float(frame.get("blush_mix", 0.35)), 0.0, 1.0)
        dizzy_active = bool(frame.get("dizzy_active", False))

        if self.deformer.is_hybrid_v6:
            self.last_arm_joints = {"L": None, "R": None}
            active_exprs, active_poses = self.deformer._compute_v6_active_layers(
                frame,
                self.layer_pixmaps,
                hide_desk_chair=hide_desk_chair,
                walking_in=walking_in,
                compact_perch=compact_perch,
            )
            torso_alpha, idle_l_alpha, idle_r_alpha = self.deformer.resolve_v6_hybrid_alphas(self.manifest, active_poses)
            mg_early_sw = _clamp(float(frame.get("mouse_grab_mix", 0.0)), 0.0, 1.0)
            pose_covers_mouse_sw = self.deformer._pose_left_tap_covers_mouse()
            if mg_early_sw >= 0.5 and pose_covers_mouse_sw and not compact_perch and not walking_in:
                idle_r_alpha = 0.0
            if pass_stage in ("all", "under_hands"):
                use_dark_desk = bool(frame.get("dark_theme")) or str(frame.get("theme") or "").lower() in ("dark", "night")
                desk_pix = self._desk_pix_dark if (use_dark_desk and self._desk_pix_dark is not None and not self._desk_pix_dark.isNull()) else self._desk_pix
                if not hide_desk_chair and desk_pix is not None and not desk_pix.isNull():
                    painter.drawPixmap(
                        QRectF(to_px_x(42.0), to_px_y(718.0), 940.0 * px_sx, 255.0 * px_sy),
                        desk_pix,
                        QRectF(0, 0, desk_pix.width(), desk_pix.height()),
                    )
                if not hide_desk_chair:
                    draw_sprite("chair_back", tx=float(frame.get("chair_tx", 0.0)), ty=float(frame.get("chair_ty", 0.0)))
                tail_chain = frame.get("tail_chain") or [[0.0, 0.0, 0.0]] * 5
                tail_ang = math.degrees(float(tail_chain[2][0])) if len(tail_chain) >= 3 else 0.0
                tail_ox = float(tail_chain[2][1]) if len(tail_chain) >= 3 else 0.0
                tail_oy = float(tail_chain[2][2]) if len(tail_chain) >= 3 else 0.0
                if compact_perch:
                    painter.save()
                    painter.setClipRect(QRectF(0.0, 0.0, sw, max(0.0, to_px_y(self.deformer.desk_cut_y))), Qt.ClipOperation.IntersectClip)
                draw_sprite(
                    "tail",
                    tx=tail_ox + (-40.0 if walking_in else 0.0),
                    ty=tail_oy,
                    rot=tail_ang,
                    piv=tuple(float(v) for v in pivots.get("tail", [742, 600])),
                    mode="body",
                )
                if compact_perch:
                    painter.restore()
                if "hair_back" in self.layer_pixmaps:
                    draw_sprite(
                        "hair_back",
                        tx=float(frame.get("body_tx", 0.0)) * 0.65 + float(hair_p.get("back_x", 0.0)) * 0.35,
                        ty=float(frame.get("body_ty", 0.0)) * 0.70 + float(hair_p.get("back_y", 0.0)) * 0.22,
                        rot=float(frame.get("head_rot_deg", 0.0)) * 0.45,
                        piv=head_pv,
                        mode="hair_back",
                    )

                if torso_alpha > 0.01:
                    clip_torso = compact_perch or not hide_desk_chair
                    hide_ghost_r = mg_early_sw >= 0.5 and not pose_covers_mouse_sw and not compact_perch and not walking_in
                    if clip_torso or hide_ghost_r:
                        painter.save()
                        cut_y = self.deformer.desk_cut_y + (0.0 if compact_perch else 2.0)
                        if hide_ghost_r:
                            # Angled armpit-to-waist clip hides old vertical right forearm with zero flat shoulder notch
                            y_bot = to_px_y(cut_y) if clip_torso else sh
                            cp = QPainterPath()
                            cp.moveTo(0.0, 0.0)
                            cp.lineTo(sw, 0.0)
                            cp.lineTo(sw, to_px_y(492.0))
                            cp.lineTo(to_px_x(614.0), to_px_y(514.0))
                            cp.lineTo(to_px_x(596.0), to_px_y(548.0))
                            cp.lineTo(to_px_x(592.0), y_bot)
                            cp.lineTo(0.0, y_bot)
                            cp.closeSubpath()
                            painter.setClipPath(cp, Qt.ClipOperation.IntersectClip)
                        else:
                            painter.setClipRect(QRectF(0.0, 0.0, sw, max(0.0, to_px_y(cut_y))), Qt.ClipOperation.IntersectClip)
                    draw_sprite("torso_body", tx=float(frame.get("body_tx", 0.0)) * 0.65, ty=float(frame.get("body_ty", 0.0)) * 0.7, alpha=torso_alpha, mode="body")
                    if clip_torso or hide_ghost_r:
                        painter.restore()
                self._bell_rendered_last = False
                ornament = str((frame.get("milestone") or {}).get("ornament") or "bell_bow")
                if (
                    (not walking_in)
                    and (not bool(frame.get("squeezed")))
                    and self.deformer.bell_bow_enabled
                    and ornament in ("bell_bow", "kitten_bows")
                    and self._bell_pix is not None
                    and not self._bell_pix.isNull()
                ):
                    bb = self.deformer.geom.get("bellBow") or [self.deformer.hip_anchor[0], self.deformer.neck_anchor[1] + 38.0]
                    bx = float(bb[0]) + float(frame.get("body_tx", 0.0)) * 0.65
                    by = float(bb[1]) + float(frame.get("body_ty", 0.0)) * 0.70
                    painter.save()
                    apply_xform(mode="body")
                    painter.translate(to_px_x(bx), to_px_y(by))
                    painter.rotate(math.sin(float(frame.get("t", 0.0)) * 3.1) * 1.6)
                    bw, bh = 72.0 * px_sx, 54.0 * px_sy
                    painter.drawPixmap(QRectF(-bw * 0.5, -bh * 0.5, bw, bh), self._bell_pix, QRectF(0, 0, self._bell_pix.width(), self._bell_pix.height()))
                    painter.restore()
                    self._bell_rendered_last = True

                draw_sprite("ear_left", rot=float(frame.get("ear_l_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("ear_left", [416, 178])), mode="head", head_warp=True)
                draw_sprite("ear_right", rot=float(frame.get("ear_r_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("ear_right", [578, 178])), mode="head", head_warp=True)
                draw_sprite("head_base", mode="head", head_warp=True)

                wink_r = _clamp(float(frame.get("wink_r", 0.0)), 0.0, 1.0)
                if "expr_blink" not in self.layer_pixmaps and "head_base" in self.layer_pixmaps and (blink_mix > 0.05 or wink_r > 0.05):
                    for side in ("L", "R"):
                        b_eye = blink_mix if side == "L" else max(blink_mix, wink_r)
                        if b_eye <= 0.05:
                            continue
                        ap = self.deformer.eye_aperture.get(side) or {}
                        ecx = float(ap.get("cx", 440.0 if side == "L" else 551.0))
                        ecy = float(ap.get("cy", 300.0 if side == "L" else 294.0))
                        erx = max(16.0, float(ap.get("rx", 20.0))) * 1.18
                        ery = max(12.0, float(ap.get("ry", 15.0))) * 1.18
                        skin_col = self._eye_skin_colors.get(side, QColor(253, 232, 224))
                        lid_col = QColor(skin_col)
                        lid_col.setAlpha(round(255 * _clamp((b_eye - 0.05) / 0.55, 0.0, 1.0)))
                        painter.save()
                        apply_xform(mode="head", head_warp=True)
                        # Paint skin lid cover first so underlying open iris never ghosts through
                        painter.setPen(Qt.PenStyle.NoPen)
                        painter.setBrush(lid_col)
                        painter.drawEllipse(
                            QPointF(to_px_x(ecx), to_px_y(ecy + 1.0)),
                            erx * px_sx,
                            ery * px_sy * (0.65 + 0.45 * b_eye),
                        )
                        lash_a = _clamp((b_eye - 0.25) / 0.55, 0.0, 1.0)
                        if lash_a > 0.02:
                            lash_y = ecy + ery * 0.22 * b_eye
                            lash_path = QPainterPath(QPointF(to_px_x(ecx - erx * 0.78), to_px_y(lash_y - 1.5)))
                            lash_path.cubicTo(
                                QPointF(to_px_x(ecx - erx * 0.25), to_px_y(lash_y + 4.5 * b_eye)),
                                QPointF(to_px_x(ecx + erx * 0.25), to_px_y(lash_y + 4.5 * b_eye)),
                                QPointF(to_px_x(ecx + erx * 0.78), to_px_y(lash_y - 1.5)),
                            )
                            painter.setBrush(Qt.BrushStyle.NoBrush)
                            painter.setPen(
                                QPen(
                                    QColor(68, 48, 86, round(242 * lash_a)),
                                    max(1.4, 2.8 * min(px_sx, px_sy)),
                                    Qt.PenStyle.SolidLine,
                                    Qt.PenCapStyle.RoundCap,
                                )
                            )
                            painter.drawPath(lash_path)
                        painter.restore()

                for ename, e_alpha in active_exprs:
                    draw_sprite(ename, alpha=e_alpha, mode="head", head_warp=True)

                draw_sprite("ahoge", rot=float(frame.get("ahoge_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("ahoge", [496, 128])), mode="head", head_warp=True)
                if not hide_desk_chair:
                    kb_drop = (
                        max(float(frame.get("left_tap_pulse", 0.0)), float(frame.get("right_tap_pulse", 0.0))) * 0.55
                        + float(frame.get("kb_tap_offset", 0.0))
                    )
                    draw_sprite("keyboard_fg", ty=kb_drop)
            if pass_stage == "under_hands":
                painter.restore()
                return

            for side, hname, ha in (("L", "idle_hand_L", idle_l_alpha), ("R", "idle_hand_R", idle_r_alpha)):
                sol = self.deformer._solve_v6_sleeve_ik(side, frame, compact_perch=compact_perch, alpha=ha)
                self.last_arm_joints[side] = sol["joints"]
                if ha <= 0.01 or hname not in self.layer_pixmaps:
                    continue
                pix, (ox, oy, ow, oh) = self.layer_pixmaps[hname]
                # When pose_left_tap lacks painted mouse (JK), pivot idle_hand_R smoothly onto standalone mouse
                if side == "R" and mg_early_sw > 0.01 and not pose_covers_mouse_sw and not compact_perch and not walking_in:
                    tmx, tmy = self.deformer._standalone_mouse_target(frame)
                    raw_tip_r = ((self.deformer.arm_kin.get("R") or {}).get("tipRest")) or [620.0, 788.0]
                    tip_rx, tip_ry = float(raw_tip_r[0]), float(raw_tip_r[1])
                    px_sh, py_sh = 606.0, 470.0
                    rvx, rvy = tip_rx - px_sh, tip_ry - py_sh
                    # Aim fingertips squarely onto the mouse buttons/crown so they rest cleanly on top
                    tvx, tvy = (tmx - 2.0) - px_sh, (tmy - 8.0) - py_sh
                    rot_deg = math.degrees(math.atan2(tvy, tvx) - math.atan2(rvy, rvx)) * mg_early_sw
                    ext_r = 1.0 + (_clamp(math.hypot(tvx, tvy) / max(1.0, math.hypot(rvx, rvy)), 0.9, 1.38) - 1.0) * mg_early_sw
                    painter.save()
                    painter.setOpacity(painter.opacity() * _clamp(ha, 0.0, 1.0))
                    apply_xform(mode="body")
                    spx, spy = to_px_x(px_sh), to_px_y(py_sh)
                    painter.translate(spx, spy)
                    painter.rotate(rot_deg)
                    painter.scale(1.0, ext_r)
                    painter.translate(-spx, -spy)
                    painter.drawPixmap(
                        QRectF(to_px_x(ox), to_px_y(oy), ow * px_sx, oh * px_sy),
                        pix,
                        QRectF(0, 0, pix.width(), pix.height()),
                    )
                    painter.restore()
                    continue
                # Shoulder-pinned C2 Hermite sheared-strip warp matching GPU ArtMeshDeformer._deform_v6_sleeve
                kin = self.deformer.arm_kin.get(side) or {}
                arm_pose = frame.get("left_arm_pose" if side == "L" else "right_arm_pose") or {}
                def_target = kin.get("idleTarget") or ([366.0, 821.0] if side == "L" else [620.0, 820.0])
                tx = float(arm_pose.get("target_x", def_target[0]))
                ty = float(arm_pose.get("target_y", def_target[1]))
                raw_tip_rest = kin.get("tipRest") or self.deformer.geom.get(f"sleeveTipRest{side}")
                if isinstance(raw_tip_rest, (list, tuple)) and len(raw_tip_rest) >= 2:
                    tip_rest = (float(raw_tip_rest[0]), float(raw_tip_rest[1]))
                else:
                    tip_rest = (366.0, 789.0) if side == "L" else (620.0, 788.0)
                ms = frame.get("milestone") or {}
                bs = float(ms.get("body_scale", 1.0))
                hx, hy = self.deformer.hip_anchor
                tx_l = hx + (tx - hx) / bs if abs(bs - 1.0) > 1e-3 else tx
                ty_l = hy + (ty - hy) / bs if abs(bs - 1.0) > 1e-3 else ty
                hip_sway = float(frame.get("hip_sway", 0.0))
                if abs(hip_sway) > 1e-3:
                    tx_l, ty_l = _rot_point((tx_l, ty_l), self.deformer.hip_anchor, -hip_sway * 0.45)
                btx = float(frame.get("body_tx", 0.0)) * 0.65
                bty = float(frame.get("body_ty", 0.0)) * 0.70
                dx_goal = tx_l - tip_rest[0] - btx
                dy_goal = ty_l - tip_rest[1] - bty
                reach_ease = _clamp((abs(dx_goal) - 80.0) / 100.0, 0.0, 1.0)
                y_top = self.deformer.sleeve_y_top - reach_ease * 50.0
                y_full = self.deformer.sleeve_y_full
                tap_depth = _clamp(float(arm_pose.get("tap_depth", 0.0)), 0.0, 1.0)
                f_list = ((frame.get("fingers") or {}).get("left" if side == "L" else "right")) or []
                max_press = 0.0
                if not compact_perch and f_list:
                    for fd in f_list[:5]:
                        if not fd:
                            continue
                        strength = _clamp(float(fd.get("press", 0.0)) * 0.85 + float(fd.get("impulse", 0.0)) * 0.55, 0.0, 1.2)
                        if strength > max_press:
                            max_press = min(1.0, strength)
                tip_y_now = tip_rest[1] + bty + dy_goal

                def _hermite_offset(y_val: float) -> tuple[float, float]:
                    t_y = _clamp((y_val - y_top) / max(1.0, y_full - y_top), 0.0, 1.0)
                    w_y = t_y * t_y * (3.0 - 2.0 * t_y)
                    ox_d = dx_goal * w_y
                    oy_d = dy_goal * w_y
                    if tap_depth > 0.02 and not compact_perch:
                        t_sq = _clamp((y_val - 640.0) / 90.0, 0.0, 1.0)
                        w_sq = t_sq * t_sq * (3.0 - 2.0 * t_sq)
                        y_cur = y_val + bty + oy_d
                        oy_d += ((tip_y_now + (y_cur - tip_y_now) * (1.0 - 0.018 * tap_depth)) - y_cur) * w_sq
                    if max_press > 0.01 and not compact_perch:
                        hand_max_y = oy + oh
                        t_fp = _clamp((y_val - (hand_max_y - 66.0)) / 66.0, 0.0, 1.0)
                        oy_d += (t_fp * t_fp * (3.0 - 2.0 * t_fp)) * (max_press * 6.5)
                    return (ox_d, oy_d)

                n_strips = 28
                pw = float(pix.width())
                ph = float(pix.height())
                base_alpha = painter.opacity() * _clamp(ha, 0.0, 1.0)
                if abs(dx_goal) < 0.25 and abs(dy_goal) < 0.25 and tap_depth <= 0.02 and max_press <= 0.01:
                    painter.save()
                    painter.setOpacity(base_alpha)
                    if compact_perch:
                        painter.setClipRect(
                            QRectF(0.0, 0.0, sw, max(0.0, to_px_y(self.deformer.desk_cut_y))),
                            Qt.ClipOperation.IntersectClip,
                        )
                    apply_xform(mode="body")
                    painter.drawPixmap(
                        QRectF(to_px_x(ox), to_px_y(oy), ow * px_sx, oh * px_sy),
                        pix,
                        QRectF(0.0, 0.0, pw, ph),
                    )
                    painter.restore()
                else:
                    strip_h = float(oh) / n_strips
                    strip_ph = ph / n_strips
                    dst_x = to_px_x(ox)
                    dst_w = ow * px_sx
                    for si in range(n_strips):
                        y0 = float(oy) + si * strip_h
                        y1 = y0 + strip_h
                        dx0, dy0 = _hermite_offset(y0)
                        dx1, dy1 = _hermite_offset(y1)
                        py0 = to_px_y(y0)
                        py1 = to_px_y(y1)
                        dpy = max(1e-3, py1 - py0)
                        sh_x = ((dx1 - dx0) * px_sx) / dpy
                        sy_strip = ((y1 - y0) + (dy1 - dy0)) / max(1e-3, y1 - y0)
                        xf = QTransform(
                            1.0,
                            0.0,
                            sh_x,
                            sy_strip,
                            dx0 * px_sx - sh_x * py0,
                            py0 + dy0 * px_sy - sy_strip * py0,
                        )
                        painter.save()
                        painter.setOpacity(base_alpha)
                        if compact_perch:
                            painter.setClipRect(
                                QRectF(0.0, 0.0, sw, max(0.0, to_px_y(self.deformer.desk_cut_y))),
                                Qt.ClipOperation.IntersectClip,
                            )
                        apply_xform(mode="body")
                        painter.setTransform(xf, True)
                        painter.drawPixmap(
                            QRectF(dst_x, py0, dst_w, dpy + 0.3),
                            pix,
                            QRectF(0.0, si * strip_ph, pw, strip_ph),
                        )
                        painter.restore()

            mouse_grab_sw = _clamp(float(frame.get("mouse_grab_mix", 0.0)), 0.0, 1.0)
            msw_x_sw = float(frame.get("mouse_sweep_x", 0.0))
            msw_y_sw = float(frame.get("mouse_sweep_y", 0.0))
            mtilt_sw = float(frame.get("mouse_tilt_deg", 0.0))
            mclick_sw = float(frame.get("mouse_click_flash", 0.0))
            for pname, p_alpha in active_poses:
                pose_a = 1.0 if float(p_alpha) >= 0.5 else 0.0
                if pose_a <= 0.01:
                    continue
                painter.save()
                if compact_perch:
                    painter.setClipRect(QRectF(0.0, 0.0, sw, max(0.0, to_px_y(self.deformer.desk_cut_y))), Qt.ClipOperation.IntersectClip)
                if pname == "pose_left_tap" and mouse_grab_sw > 0.01 and not compact_perch:
                    from pet_core import MOUSE_ARM_PIVOT, compute_mouse_arm_transform
                    rot_sw, dy_sw, _wx, _wy = compute_mouse_arm_transform(msw_x_sw, msw_y_sw, mclick_sw)
                    draw_sprite(pname, tx=0.0, ty=dy_sw * 0.5, rot=rot_sw, piv=MOUSE_ARM_PIVOT, alpha=pose_a, mode="body", use_feathered=True)
                else:
                    draw_sprite(pname, alpha=pose_a, mode="body", use_feathered=(pname in ("pose_left_tap", "pose_right_tap")))
                painter.restore()

            painter.restore()
            return

        painter.restore()
