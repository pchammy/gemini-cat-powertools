"""Software QPainter ArtMesh fallback renderer extracted from pet_mesh_renderer.py."""

from __future__ import annotations

import logging
import math
import time
from pathlib import Path
from typing import Any

_LOG = logging.getLogger("gemini_cat.renderer")

import numpy as np
import PyQt6.sip as sip
from PyQt6.QtCore import QPointF, QRectF, QSize, Qt
from PyQt6.QtGui import (
    QImage,
    QOffscreenSurface,
    QOpenGLContext,
    QPainter,
    QPainterPath,
    QPixmap,
    QPolygonF,
    QSurfaceFormat,
)
from PyQt6.QtOpenGL import (
    QOpenGLBuffer,
    QOpenGLFramebufferObject,
    QOpenGLFramebufferObjectFormat,
    QOpenGLShader,
    QOpenGLShaderProgram,
    QOpenGLTexture,
    QOpenGLVersionFunctionsFactory,
    QOpenGLVersionProfile,
)

try:
    from pet_moc3_adapter import Moc3ModelAdapter
except ImportError:
    from .pet_moc3_adapter import Moc3ModelAdapter

GL_TRIANGLES = 0x0004
GL_TRIANGLE_FAN = 0x0006
GL_UNSIGNED_SHORT = 0x1403
GL_FLOAT = 0x1406
GL_BLEND = 0x0BE2
GL_STENCIL_TEST = 0x0B90
GL_COLOR_BUFFER_BIT = 0x4000
GL_DEPTH_BUFFER_BIT = 0x0100
GL_STENCIL_BUFFER_BIT = 0x0400
GL_ONE = 1
GL_ONE_MINUS_SRC_ALPHA = 0x0303
GL_ALWAYS = 0x0207
GL_EQUAL = 0x0202
GL_KEEP = 0x1E00
GL_REPLACE = 0x1E01

_VERT_SHADER = """
attribute vec2 a_pos;
attribute vec2 a_uv;
attribute float a_alpha;
varying vec2 v_uv;
varying float v_ndc_y;
varying float v_alpha;
void main() {
    v_uv = a_uv;
    v_ndc_y = a_pos.y;
    v_alpha = a_alpha;
    gl_Position = vec4(a_pos, 0.0, 1.0);
}
"""

_FRAG_SHADER = """
uniform sampler2D u_tex;
uniform float u_opacity;
uniform int u_mode;
uniform float u_clip_min_ndc_y;
varying vec2 v_uv;
varying float v_ndc_y;
varying float v_alpha;
void main() {
    if (u_mode == 1) {
        gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }
    if (u_mode == 0 && v_ndc_y < u_clip_min_ndc_y) discard;
    vec4 c = texture2D(u_tex, v_uv);
    float a = c.a * u_opacity * v_alpha;
    gl_FragColor = vec4(c.rgb * a, a);
}
"""

try:
    from pet_mesh_deformer import ArtMeshDeformer, _clamp, _rot_point, _rot_pts_2d
except ImportError:
    from .pet_mesh_deformer import ArtMeshDeformer, _clamp, _rot_point, _rot_pts_2d


class SoftwareArtMeshRenderer:
    """Pure QPainter + QTransform + QPainterPath eye-aperture stencil fallback renderer."""

    def __init__(self) -> None:
        self.manifest: dict[str, Any] = {}
        self.layer_pixmaps: dict[str, tuple[QPixmap, tuple[int, int, int, int]]] = {}
        self._bell_pix: QPixmap | None = None
        self._desk_pix: QPixmap | None = None
        self._bell_rendered_last: bool = False
        self.deformer: ArtMeshDeformer | None = None
        self.last_arm_joints: dict[str, dict[str, Any] | None] = {"L": None, "R": None}

    def set_atlas(self, atlas_path: Path, manifest: dict[str, Any]) -> None:
        self.manifest = manifest or {}
        self.deformer = ArtMeshDeformer(self.manifest)
        self._bell_pix = None
        self._desk_pix = None
        self._bell_rendered_last = False
        for ext in (".webp", ".png"):
            dp = Path(atlas_path).parent / f"prop-desk-table{ext}"
            if dp.exists():
                dpix = QPixmap(str(dp))
                if not dpix.isNull():
                    self._desk_pix = dpix
                    break
        for ext in (".webp", ".png"):
            bp = Path(atlas_path).parent / f"prop-bell-bow{ext}"
            if bp.exists():
                bpix = QPixmap(str(bp))
                if not bpix.isNull():
                    self._bell_pix = bpix
                    break
        pix = QPixmap(str(atlas_path))
        if pix.isNull() and atlas_path.suffix.lower() == ".webp":
            png_path = atlas_path.with_suffix(".png")
            if png_path.exists():
                pix = QPixmap(str(png_path))
        self.layer_pixmaps = {}
        if pix.isNull():
            return
        if self.deformer is not None:
            try:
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
        painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)

        ms = frame.get("milestone") or {}
        bs = float(ms.get("body_scale", 1.0))
        hs = float(ms.get("head_scale", 1.0))
        ent_x = float(frame.get("entrance_offset_x", 0.0))
        ent_y = float(frame.get("entrance_hop_y", 0.0))
        sq_x = float(frame.get("squash_x", 1.0))
        sq_y = float(frame.get("squash_y", 1.0))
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
        ) -> None:
            if alpha <= 0.01 or name not in self.layer_pixmaps:
                return
            pix, (ox, oy, ow, oh) = self.layer_pixmaps[name]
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
            if mg_early_sw > 0.05 and not compact_perch and not walking_in:
                idle_r_alpha = min(idle_r_alpha, max(0.0, 1.0 - mg_early_sw * 2.5))
            if pass_stage in ("all", "under_hands"):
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
                if not hide_desk_chair and self._desk_pix is not None and not self._desk_pix.isNull():
                    painter.drawPixmap(
                        QRectF(to_px_x(42.0), to_px_y(718.0), 940.0 * px_sx, 255.0 * px_sy),
                        self._desk_pix,
                        QRectF(0, 0, self._desk_pix.width(), self._desk_pix.height()),
                    )
                if not hide_desk_chair:
                    draw_sprite("chair_back", tx=float(frame.get("chair_tx", 0.0)), ty=float(frame.get("chair_ty", 0.0)))
                if "hair_back" in self.layer_pixmaps:
                    draw_sprite(
                        "hair_back",
                        tx=float(hair_p.get("back_x", 0.0)) * 0.45,
                        ty=float(hair_p.get("back_y", 0.0)) * 0.25,
                        mode="hair_back",
                    )

                if torso_alpha > 0.01:
                    if compact_perch:
                        painter.save()
                        painter.setClipRect(QRectF(0.0, 0.0, sw, max(0.0, to_px_y(self.deformer.desk_cut_y))), Qt.ClipOperation.IntersectClip)
                    draw_sprite("torso_body", tx=float(frame.get("body_tx", 0.0)) * 0.65, ty=float(frame.get("body_ty", 0.0)) * 0.7, alpha=torso_alpha, mode="body")
                    if compact_perch:
                        painter.restore()
                self._bell_rendered_last = False
                ornament = str((frame.get("milestone") or {}).get("ornament") or "bell_bow")
                if (
                    (not walking_in)
                    and (not bool(frame.get("squeezed")))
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
                    hpix, (hox, hoy, how, hoh) = self.layer_pixmaps["head_base"]
                    for side in ("L", "R"):
                        b_eye = blink_mix if side == "L" else max(blink_mix, wink_r)
                        if b_eye <= 0.05:
                            continue
                        ap = self.deformer.eye_aperture.get(side) or {}
                        ecx = float(ap.get("cx", 440.0 if side == "L" else 551.0))
                        ecy = float(ap.get("cy", 300.0 if side == "L" else 294.0))
                        erx = max(18.0, float(ap.get("rx", 24.0))) * 1.15
                        band_h = 32.0
                        sx0 = max(0.0, ecx - erx - hox)
                        sy0 = max(0.0, ecy - band_h * 0.5 - hoy)
                        sx1 = min(float(how), ecx + erx - hox)
                        sy1 = min(float(hoh), ecy + band_h * 0.5 - hoy)
                        if sx1 > sx0 and sy1 > sy0:
                            comp = 1.0 - 0.55 * b_eye
                            src_r = QRectF(
                                sx0 * (hpix.width() / max(1.0, float(how))),
                                sy0 * (hpix.height() / max(1.0, float(hoh))),
                                (sx1 - sx0) * (hpix.width() / max(1.0, float(how))),
                                (sy1 - sy0) * (hpix.height() / max(1.0, float(hoh))),
                            )
                            half_dh = (sy1 - sy0) * 0.5 * comp
                            dst_r = QRectF(to_px_x(hox + sx0), to_px_y(ecy - half_dh), (sx1 - sx0) * px_sx, half_dh * 2.0 * px_sy)
                            painter.save()
                            apply_xform(mode="head", head_warp=True)
                            painter.drawPixmap(dst_r, hpix, src_r)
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

            hip_sway = float(frame.get("hip_sway", 0.0))
            for side, hname, ha in (("L", "idle_hand_L", idle_l_alpha), ("R", "idle_hand_R", idle_r_alpha)):
                sol = self.deformer._solve_v6_sleeve_ik(side, frame, compact_perch=compact_perch, alpha=ha)
                self.last_arm_joints[side] = sol["joints"]
                if ha <= 0.01 or hname not in self.layer_pixmaps:
                    continue
                pix, (ox, oy, ow, oh) = self.layer_pixmaps[hname]
                sh0 = sol["sh0"]
                el0 = sol["el0"]
                sh_now = sol["sh_now"]
                el_now = sol["el_now"]
                wr_with_tap = sol["wr_with_tap"]
                d_ang1 = sol["d_ang1"]
                l2_rest = sol["l2_rest"]
                base_ang2 = sol["base_ang2"]
                bx_u, by_u = sol["bisec"]
                px_u, py_u = -by_u, bx_u

                def _draw_sleeve_piece(piece: str) -> None:
                    painter.save()
                    painter.setOpacity(painter.opacity() * _clamp(ha, 0.0, 1.0))
                    if compact_perch:
                        painter.setClipRect(
                            QRectF(0.0, 0.0, sw, max(0.0, to_px_y(self.deformer.desk_cut_y))),
                            Qt.ClipOperation.IntersectClip,
                        )
                    apply_xform(mode="body")
                    if abs(hip_sway) > 1e-3:
                        painter.translate(to_px_x(hip[0]), to_px_y(hip[1]))
                        painter.rotate(hip_sway * 0.45)
                        painter.translate(-to_px_x(hip[0]), -to_px_y(hip[1]))
                    if piece == "upper":
                        painter.translate(to_px_x(sh_now[0]), to_px_y(sh_now[1]))
                        painter.rotate(math.degrees(d_ang1))
                        painter.translate(-to_px_x(sh0[0]), -to_px_y(sh0[1]))
                        clip_pts = (
                            (el0[0] + bx_u * 4.0 - px_u * 1200.0, el0[1] + by_u * 4.0 - py_u * 1200.0),
                            (el0[0] + bx_u * 4.0 + px_u * 1200.0, el0[1] + by_u * 4.0 + py_u * 1200.0),
                            (el0[0] - bx_u * 1200.0 + px_u * 1200.0, el0[1] - by_u * 1200.0 + py_u * 1200.0),
                            (el0[0] - bx_u * 1200.0 - px_u * 1200.0, el0[1] - by_u * 1200.0 - py_u * 1200.0),
                        )
                    else:
                        fdx = wr_with_tap[0] - el_now[0]
                        fdy = wr_with_tap[1] - el_now[1]
                        l2_eff = max(1.0, math.hypot(fdx, fdy))
                        fore_tap_ang = math.atan2(fdy, fdx)
                        painter.translate(to_px_x(el_now[0]), to_px_y(el_now[1]))
                        painter.rotate(math.degrees(fore_tap_ang))
                        painter.scale(l2_eff / max(1.0, l2_rest), 1.0)
                        painter.rotate(-math.degrees(base_ang2))
                        painter.translate(-to_px_x(el0[0]), -to_px_y(el0[1]))
                        clip_pts = (
                            (el0[0] - bx_u * 4.0 - px_u * 1200.0, el0[1] - by_u * 4.0 - py_u * 1200.0),
                            (el0[0] - bx_u * 4.0 + px_u * 1200.0, el0[1] - by_u * 4.0 + py_u * 1200.0),
                            (el0[0] + bx_u * 1200.0 + px_u * 1200.0, el0[1] + by_u * 1200.0 + py_u * 1200.0),
                            (el0[0] + bx_u * 1200.0 - px_u * 1200.0, el0[1] + by_u * 1200.0 - py_u * 1200.0),
                        )
                    cpath = QPainterPath()
                    cpath.addPolygon(QPolygonF([QPointF(to_px_x(p[0]), to_px_y(p[1])) for p in clip_pts]))
                    painter.setClipPath(cpath, Qt.ClipOperation.IntersectClip)
                    painter.drawPixmap(
                        QRectF(to_px_x(ox), to_px_y(oy), ow * px_sx, oh * px_sy),
                        pix,
                        QRectF(0, 0, pix.width(), pix.height()),
                    )
                    painter.restore()

                _draw_sleeve_piece("upper")
                _draw_sleeve_piece("fore")

            mouse_grab_sw = _clamp(float(frame.get("mouse_grab_mix", 0.0)), 0.0, 1.0)
            msw_x_sw = float(frame.get("mouse_sweep_x", 0.0))
            msw_y_sw = float(frame.get("mouse_sweep_y", 0.0))
            mtilt_sw = float(frame.get("mouse_tilt_deg", 0.0))
            mclick_sw = float(frame.get("mouse_click_flash", 0.0))
            for pname, p_alpha in active_poses:
                pose_a = min(1.0, float(p_alpha) * 1.18)
                if pose_a <= 0.01:
                    continue
                painter.save()
                if compact_perch:
                    painter.setClipRect(QRectF(0.0, 0.0, sw, max(0.0, to_px_y(self.deformer.desk_cut_y))), Qt.ClipOperation.IntersectClip)
                if pname == "pose_left_tap" and mouse_grab_sw > 0.01 and not compact_perch:
                    from pet_core import MOUSE_ARM_PIVOT, compute_mouse_arm_transform
                    rot_sw, dy_sw, _wx, _wy = compute_mouse_arm_transform(msw_x_sw, msw_y_sw, mclick_sw)
                    draw_sprite(pname, tx=0.0, ty=dy_sw * 0.5, rot=rot_sw, piv=MOUSE_ARM_PIVOT, alpha=pose_a, mode="body")
                else:
                    draw_sprite(pname, alpha=pose_a, mode="body")
                painter.restore()

            painter.restore()
            return

        if not hide_desk_chair:
            draw_sprite("chair_back", tx=float(frame.get("chair_tx", 0.0)), ty=float(frame.get("chair_ty", 0.0)))

        # Segmented tail rotation
        tail_chain = frame.get("tail_chain") or [[0.0, 0.0, 0.0]] * 5
        tail_ang = math.degrees(float(tail_chain[2][0])) if len(tail_chain) >= 3 else 0.0
        tail_ox = float(tail_chain[2][1]) if len(tail_chain) >= 3 else 0.0
        tail_oy = float(tail_chain[2][2]) if len(tail_chain) >= 3 else 0.0
        draw_sprite(
            "tail",
            tx=tail_ox + (-40.0 if walking_in else 0.0),
            ty=tail_oy,
            rot=tail_ang,
            piv=tuple(float(v) for v in pivots.get("tail", [798, 695])),
            mode="body",
        )
        draw_sprite("hair_back", tx=float(hair_p.get("back_x", frame.get("hair_back_dx", 0.0))), ty=float(hair_p.get("back_y", 0.0)), mode="hair_back")

        def draw_3joint(side: str, arm_pose: dict[str, Any], parts: tuple[str, ...], alpha_arm: float = 1.0) -> None:
            kin = self.deformer.arm_kin[side]
            sh0 = (float(kin["shoulder"][0]), float(kin["shoulder"][1]))
            el0 = (float(kin["elbow"][0]), float(kin["elbow"][1]))
            wr0 = (float(kin["wrist"][0]), float(kin["wrist"][1]))
            sh_deg = float(arm_pose.get("shoulder_deg", 0.0))
            el_deg = float(arm_pose.get("elbow_deg", 0.0))
            wr_deg = float(arm_pose.get("wrist_deg", 0.0))
            tap = float(arm_pose.get("tap_depth", 0.0))
            el1 = _rot_point(el0, sh0, sh_deg)
            wr1 = _rot_point(_rot_point(wr0, sh0, sh_deg), el1, el_deg)
            wr_tap = (wr1[0], wr1[1] + tap * 2.5)
            def _sw_body(pt: tuple[float, float]) -> tuple[float, float]:
                bx = pt[0] + float(frame.get("body_tx", 0.0)) * 0.65
                by = pt[1] + float(frame.get("body_ty", 0.0)) * 0.70
                if abs(bs - 1.0) > 1e-3:
                    bx = hip[0] + (bx - hip[0]) * bs
                    by = hip[1] + (by - hip[1]) * bs
                bx += ent_x
                by += ent_y
                if abs(sq_x - 1.0) > 1e-3 or abs(sq_y - 1.0) > 1e-3:
                    bx = hip[0] + (bx - hip[0]) * sq_x
                    by = self.deformer.squash_anchor_y + (by - self.deformer.squash_anchor_y) * sq_y
                return (bx, by)
            sh_w = _sw_body(sh0)
            el_w = _sw_body(el1)
            wr_w = _sw_body(wr_tap)
            self.last_arm_joints[side] = {
                "shoulder": sh_w,
                "elbow": el_w,
                "wrist": wr_w,
                "forearm_angle": math.atan2(wr_w[1] - el_w[1], wr_w[0] - el_w[0]),
                "hand_angle": math.atan2(wr_w[1] - el_w[1], wr_w[0] - el_w[0]) + math.radians(wr_deg),
                "wrist_deg": wr_deg,
                "alpha": float(alpha_arm),
            }
            if alpha_arm <= 0.01:
                return
            for part in parts:
                if part.startswith("upper_arm"):
                    draw_sprite(part, rot=sh_deg, piv=sh0, alpha=alpha_arm, mode="body")
                elif part.startswith("forearm"):
                    draw_sprite(part, tx=el1[0] - el0[0], ty=el1[1] - el0[1] + tap * 2.5, rot=sh_deg + el_deg, piv=el1, alpha=alpha_arm, mode="body")
                elif part.startswith("hand") and not bool(frame.get("use_articulated_hands", True)):
                    draw_sprite(part, tx=wr1[0] - wr0[0], ty=wr1[1] - wr0[1] + tap * 4.5, rot=sh_deg + el_deg + wr_deg, piv=wr1, alpha=alpha_arm, mode="body")

        l_pose = frame.get("left_arm_pose") or {}
        r_pose = frame.get("right_arm_pose") or {}
        reach_mix = _clamp(float(frame.get("reach_mix", 0.0)), 0.0, 1.0)
        reach_side = "R" if str(frame.get("reach_side") or "left") == "right" else "L"
        idle_gl = _clamp(float(frame.get("idle_gesture_l", 0.0)), 0.0, 1.0)
        idle_gr = _clamp(float(frame.get("idle_gesture_r", 0.0)), 0.0, 1.0)
        cute_fists_on = float(frame.get("cute_fists_mix", 0.0)) > 0.005
        alpha_l = 0.0 if (idle_gl > 0.005 or (reach_mix > 0.005 and reach_side == "L") or cute_fists_on) else 1.0
        alpha_r = 0.0 if (idle_gr > 0.005 or (reach_mix > 0.005 and reach_side == "R") or cute_fists_on) else 1.0
        if self.deformer.has_3joint:
            draw_3joint("L", l_pose, ("upper_arm_L",), alpha_l)
            draw_3joint("R", r_pose, ("upper_arm_R",), alpha_r)

        draw_sprite("torso_body", tx=float(frame.get("body_tx", 0.0)) * 0.65, ty=float(frame.get("body_ty", 0.0)) * 0.7, mode="body")
        self._bell_rendered_last = False
        ornament = str((frame.get("milestone") or {}).get("ornament") or "bell_bow")
        if (
            (not walking_in)
            and (not bool(frame.get("squeezed")))
            and ornament in ("bell_bow", "kitten_bows")
            and self._bell_pix is not None
            and not self._bell_pix.isNull()
        ):
            bb = self.deformer.geom.get("bellBow") or [512.0, 456.0]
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
        draw_sprite("ear_left", rot=float(frame.get("ear_l_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("ear_left", [418, 165])), mode="head", head_warp=True)
        draw_sprite("ear_right", rot=float(frame.get("ear_r_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("ear_right", [606, 165])), mode="head", head_warp=True)
        draw_sprite("head_base", mode="head", head_warp=True)

        if self.deformer.is_v5:
            draw_sprite("blush", alpha=blush_mix, mode="head", head_warp=True)
            wink_r = _clamp(float(frame.get("wink_r", 0.0)), 0.0, 1.0)
            eye_alpha = (1.0 - happy_mix) if not dizzy_active else 0.0
            if eye_alpha > 0.01:
                for side in ("L", "R"):
                    b_eye = blink_mix if side == "L" else max(blink_mix, wink_r)
                    ap = self.deformer.eye_aperture[side]
                    open_sc = max(0.02, 1.0 - (b_eye ** 0.85) * 0.98) * (1.0 - squint_mix * 0.28)
                    ap_cy = float(ap["cy"]) + b_eye * 3.5
                    for nm, dx, dy in (
                        (f"sclera_{side}", 0.0, 0.0),
                        (f"eye_iris_{side}", float(frame.get("iris_dx", 0.0)), float(frame.get("iris_dy", 0.0))),
                        (f"eye_highlight_{side}", float(frame.get("iris_dx", 0.0)) * 1.15, float(frame.get("iris_dy", 0.0)) * 1.15),
                    ):
                        if nm in self.layer_pixmaps:
                            pix, (ox, oy, ow, oh) = self.layer_pixmaps[nm]
                            painter.save()
                            painter.setOpacity(painter.opacity() * eye_alpha)
                            apply_xform(mode="head", head_warp=True)
                            ap_path = QPainterPath()
                            ap_path.addEllipse(QPointF(to_px_x(ap["cx"]), to_px_y(ap_cy)), ap["rx"] * 1.04 * px_sx, ap["ry"] * open_sc * px_sy)
                            painter.setClipPath(ap_path)
                            painter.drawPixmap(QRectF(to_px_x(ox + dx), to_px_y(oy + dy), ow * px_sx, oh * px_sy), pix, QRectF(0, 0, pix.width(), pix.height()))
                            painter.restore()
                    draw_sprite(f"eyelid_upper_{side}", ty=b_eye * 24.0 + squint_mix * 5.0, alpha=eye_alpha, mode="head", head_warp=True)
                    draw_sprite(f"eyelid_lower_{side}", ty=-(b_eye * 6.0 + squint_mix * 4.5), alpha=eye_alpha, mode="head", head_warp=True)
            for b_name in ("brow_L", "brow_R"):
                draw_sprite(b_name, ty=-float(frame.get("brow_y", 0.0)) * 5.0, mode="head", head_warp=True)
            if happy_mix > 0.01 and not dizzy_active:
                draw_sprite("face_happy", alpha=happy_mix, mode="head", head_warp=True)
            viseme = str(frame.get("mouth_viseme") or "closed")
            mouth_name = f"mouth_{viseme}" if f"mouth_{viseme}" in self.layer_pixmaps else "mouth_closed"
            speaking = float(frame.get("mouth_open_y", 0.0)) > 0.14 and viseme != "closed"
            mouth_alpha = 1.0 if speaking else max(0.0, 1.0 - happy_mix * 0.85)
            draw_sprite(mouth_name, alpha=mouth_alpha, mode="head", head_warp=True)
        else:
            draw_sprite("eye_iris_L", tx=float(frame.get("iris_dx", 0.0)), ty=float(frame.get("iris_dy", 0.0)), mode="head", head_warp=True)
            draw_sprite("eye_iris_R", tx=float(frame.get("iris_dx", 0.0)), ty=float(frame.get("iris_dy", 0.0)), mode="head", head_warp=True)
            draw_sprite("eye_lids_mask", mode="head", head_warp=True)
            if blink_mix > 0.01 and happy_mix < 0.98:
                draw_sprite("eyes_blink", alpha=blink_mix * (1.0 - happy_mix), mode="head", head_warp=True)
            if happy_mix > 0.01 and not dizzy_active:
                draw_sprite("face_happy", alpha=happy_mix, mode="head", head_warp=True)

        draw_sprite("hair_lock_left", rot=float(frame.get("lock_l_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("hair_lock_left", [398, 345])), mode="head", head_warp=True)
        draw_sprite("hair_lock_right", rot=float(frame.get("lock_r_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("hair_lock_right", [624, 345])), mode="head", head_warp=True)
        draw_sprite("hair_bangs_front", tx=float(hair_p.get("bangs_x", 0.0)) * 0.5, ty=float(hair_p.get("bangs_y", 0.0)) * 0.5, mode="head", head_warp=True)
        draw_sprite("ahoge", rot=float(frame.get("ahoge_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("ahoge", [506, 106])), mode="head", head_warp=True)

        if not hide_desk_chair:
            kb_drop = (
                max(float(frame.get("left_tap_pulse", 0.0)), float(frame.get("right_tap_pulse", 0.0))) * 1.65
                + float(frame.get("kb_tap_offset", 0.0))
            )
            draw_sprite("keyboard_fg", ty=kb_drop)

        if self.deformer.has_3joint:
            l_parts = ("forearm_L",) if bool(frame.get("use_articulated_hands", True)) else ("hand_L", "forearm_L")
            r_parts = ("forearm_R",) if bool(frame.get("use_articulated_hands", True)) else ("hand_R", "forearm_R")
            draw_3joint("L", l_pose, l_parts, alpha_l)
            draw_3joint("R", r_pose, r_parts, alpha_r)
        else:
            l_arm = "arm_left_tap" if (not walking_in and frame.get("left_down")) else "arm_left_idle"
            r_arm = "arm_right_tap" if (not walking_in and frame.get("right_down")) else "arm_right_idle"
            if alpha_l > 0.01:
                draw_sprite(l_arm, ty=float(frame.get("body_ty", 0.0)) * 0.5, alpha=alpha_l, mode="body")
            if alpha_r > 0.01:
                draw_sprite(r_arm, ty=float(frame.get("body_ty", 0.0)) * 0.5, alpha=alpha_r, mode="body")

        painter.restore()
