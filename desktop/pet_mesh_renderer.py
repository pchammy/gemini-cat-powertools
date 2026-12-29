"""Zero-dependency PyQt6.QtOpenGL offscreen ArtMesh renderer + software fallback for Gemini Cat."""

from __future__ import annotations

from collections import OrderedDict
import logging
import math
from pathlib import Path
from typing import Any

import numpy as np
from PyQt6.QtCore import QPointF, QRectF, Qt
from PyQt6.QtGui import (
    QColor,
    QFont,
    QGuiApplication,
    QImage,
    QPainter,
    QPainterPath,
    QPen,
    QPixmap,
)

_LOG = logging.getLogger("gemini_cat.renderer")

try:
    from pet_core import load_outfit_manifest, log_rate_limited, normalize_outfit_id
    from pet_moc3_adapter import Moc3ModelAdapter
    from pet_mesh_deformer import ArtMeshDeformer, _clamp
    from pet_mesh_gpu import GpuOffscreenArtMeshRenderer
    from pet_mesh_software import SoftwareArtMeshRenderer
except ImportError:
    from .pet_core import load_outfit_manifest, log_rate_limited, normalize_outfit_id
    from .pet_moc3_adapter import Moc3ModelAdapter
    from .pet_mesh_deformer import ArtMeshDeformer, _clamp
    from .pet_mesh_gpu import GpuOffscreenArtMeshRenderer
    from .pet_mesh_software import SoftwareArtMeshRenderer

__all__ = [
    "ArtMeshDeformer",
    "CharacterStageRenderer",
    "GpuOffscreenArtMeshRenderer",
    "Moc3ModelAdapter",
    "SoftwareArtMeshRenderer",
]


class CharacterStageRenderer:
    """Facade selecting moc3 -> native QtOpenGL offscreen ArtMesh -> pure QPainter fallback."""

    def __init__(self, parent: Any = None, plugin_root: Path | str | None = None) -> None:
        self._parent = parent
        self.plugin_root = (
            Path(plugin_root)
            if plugin_root is not None
            else Path(__file__).resolve().parent.parent
        )
        self.moc3 = Moc3ModelAdapter(self.plugin_root)
        self.gpu = GpuOffscreenArtMeshRenderer()
        self.software = SoftwareArtMeshRenderer()
        self.manifest: dict[str, Any] = {}
        self.atlas_path: Path | None = None
        self._outfit: str = "starry-dress"
        self._outfit_manifest: dict[str, Any] = load_outfit_manifest(self.plugin_root)
        self._action_pix_cache: OrderedDict[str, QPixmap] = OrderedDict()
        self._prop_pix_cache: OrderedDict[str, QPixmap] = OrderedDict()
        self._shared_prop_images: OrderedDict[str, QImage] = OrderedDict()
        self._max_cache_entries: int = 48
        self.shared_atlas_image: QImage | None = None
        self.atlas_load_error: str | None = None
        self._active_kind: str = "moc3" if self.moc3.can_render() else "none"
        self._pass_cache_key: tuple[Any, ...] | None = None
        self._pass_cache_val: dict[str, Any] | None = None
        self.last_arm_joints: dict[str, dict[str, Any] | None] = {"L": None, "R": None}

    @property
    def renderer_kind(self) -> str:
        return self._active_kind

    def set_outfit(self, outfit: str) -> None:
        self._outfit = normalize_outfit_id(outfit)
        self._outfit_manifest = load_outfit_manifest(self.plugin_root)

    def _get_seated_action_meta(self, pose_key: str) -> dict[str, Any]:
        oid = normalize_outfit_id(self._outfit)
        for item in self._outfit_manifest.get("outfits") or []:
            if isinstance(item, dict) and str(item.get("id") or "") == oid:
                meta = (item.get("seatedActions") or {}).get(pose_key)
                if isinstance(meta, dict):
                    return meta
        return {}

    def _lru_put(self, cache: OrderedDict[str, Any], key: str, val: Any) -> None:
        cache[key] = val
        cache.move_to_end(key)
        while len(cache) > self._max_cache_entries:
            cache.popitem(last=False)

    def _get_prop_pixmap(self, filename: str) -> QPixmap | None:
        if filename in self._prop_pix_cache:
            self._prop_pix_cache.move_to_end(filename)
            pm = self._prop_pix_cache[filename]
            return None if pm.isNull() else pm
        p = self.plugin_root / "media" / filename
        pm = QPixmap(str(p)) if p.exists() else QPixmap()
        self._lru_put(self._prop_pix_cache, filename, pm)
        return None if pm.isNull() else pm

    def _get_action_pixmap(self, pose_key: str) -> QPixmap | None:
        if not pose_key:
            return None
        cache_id = f"{self._outfit}:{pose_key}"
        if cache_id in self._action_pix_cache:
            self._action_pix_cache.move_to_end(cache_id)
            pm = self._action_pix_cache[cache_id]
            return None if pm.isNull() else pm
        p = self.plugin_root / "media" / "actions" / self._outfit / f"{pose_key}.webp"
        pm = QPixmap(str(p)) if p.exists() else QPixmap()
        self._lru_put(self._action_pix_cache, cache_id, pm)
        return None if pm.isNull() else pm

    def _install_deformer_pass_cache(self, deformer: Any) -> None:
        """Memoize ArtMeshDeformer.build_render_passes across split_kb under_hands + hands_only calls."""
        if deformer is None or getattr(deformer, "_gcp_pass_cached", False):
            return
        orig_build = deformer.build_render_passes

        def _cached_build(frame: dict[str, Any], *, compact_perch: bool = False, simplify_props: bool = False) -> dict[str, Any]:
            key = (
                id(frame),
                float(frame.get("t", -1.0)),
                bool(compact_perch),
                bool(simplify_props or frame.get("simplify_props", False)),
                bool(frame.get("cat_visible", True)),
            )
            if self._pass_cache_key == key and self._pass_cache_val is not None:
                return self._pass_cache_val
            res = orig_build(frame, compact_perch=compact_perch, simplify_props=simplify_props)
            self._pass_cache_key = key
            self._pass_cache_val = res
            return res

        deformer.build_render_passes = _cached_build
        deformer._gcp_pass_cached = True

    def _load_shared_prop_image(self, stem: str, media_dir: Path | None = None) -> QImage | None:
        if stem in self._shared_prop_images:
            self._shared_prop_images.move_to_end(stem)
            img = self._shared_prop_images[stem]
            return None if img.isNull() else img
        base_dir = media_dir if media_dir is not None else (self.plugin_root / "media")
        for ext in (".webp", ".png"):
            p = base_dir / f"{stem}{ext}"
            if p.exists():
                img = QImage(str(p))
                if not img.isNull():
                    self._lru_put(self._shared_prop_images, stem, img)
                    self._lru_put(self._prop_pix_cache, f"{stem}{ext}", QPixmap.fromImage(img))
                    return img
        self._lru_put(self._shared_prop_images, stem, QImage())
        return None

    def set_atlas(self, atlas_path: Path | str, manifest: dict[str, Any]) -> None:
        self.atlas_path = Path(atlas_path)
        self.manifest = manifest or {}
        self._pass_cache_key = None
        self._pass_cache_val = None
        self.atlas_load_error = None
        self.shared_atlas_image = None
        # Decode atlas image, RGBA buffer & shared props ONCE and pass to GPU + software backends
        shared_img: QImage | None = None
        shared_rgba: np.ndarray | None = None
        img = QImage(str(self.atlas_path))
        if img.isNull() and self.atlas_path.suffix.lower() == ".webp":
            png_path = self.atlas_path.with_suffix(".png")
            if png_path.exists():
                img = QImage(str(png_path))
        if img.isNull():
            self.atlas_load_error = f"Failed to load atlas: {self.atlas_path.name}"
            _LOG.error("CharacterStageRenderer atlas load failed: %s", self.atlas_path)
        else:
            if img.format() != QImage.Format.Format_RGBA8888:
                img = img.convertToFormat(QImage.Format.Format_RGBA8888)
            shared_img = img
            self.shared_atlas_image = img
            try:
                ptr = img.constBits()
                ptr.setsize(img.sizeInBytes())
                bpl = img.bytesPerLine()
                raw_buf = np.frombuffer(ptr, dtype=np.uint8).reshape(img.height(), bpl)
                shared_rgba = raw_buf[:, : img.width() * 4].reshape(img.height(), img.width(), 4).copy()
            except Exception as exc:
                _LOG.debug("Shared atlas RGBA extraction failed: %s", exc)
        desk_img = self._load_shared_prop_image("prop-desk-table", self.atlas_path.parent)
        bell_img = self._load_shared_prop_image("prop-bell-bow", self.atlas_path.parent)
        self.gpu.set_atlas(
            self.atlas_path,
            self.manifest,
            rgba_data=shared_rgba,
            atlas_image=shared_img,
            desk_image=desk_img,
            bell_image=bell_img,
        )
        self._install_deformer_pass_cache(getattr(self.gpu, "_deformer", None))
        self.software.set_atlas(
            self.atlas_path,
            self.manifest,
            rgba_data=shared_rgba,
            atlas_image=shared_img,
            desk_image=desk_img,
            bell_image=bell_img,
        )
        if self.atlas_load_error:
            self._active_kind = "error"
        elif self.moc3.can_render():
            self._active_kind = "moc3"
        elif self.gpu._failed:
            self._active_kind = "software"
        else:
            self._active_kind = "none"

    def _paint_atlas_error_fallback(self, painter: QPainter, stage_rect: QRectF, frame: dict[str, Any]) -> None:
        """Visible placeholder card when atlas fails to decode (T12: never vanish silently)."""
        lang = str(frame.get("language") or "zh")
        sw, sh = stage_rect.width(), stage_rect.height()
        card_w = min(sw * 0.78, 240.0)
        card_h = min(sh * 0.42, 112.0)
        cx = stage_rect.left() + sw * 0.5
        cy = stage_rect.top() + sh * 0.52
        card = QRectF(cx - card_w * 0.5, cy - card_h * 0.5, card_w, card_h)
        painter.save()
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setBrush(QColor(30, 27, 75, 222))
        painter.setPen(QPen(QColor(244, 114, 182, 220), 2.0))
        painter.drawRoundedRect(card, 14.0, 14.0)
        title = "Atlas Unavailable" if lang == "en" else "角色贴图加载失败"
        detail = self.atlas_load_error or ("Missing atlas asset" if lang == "en" else "贴图文件缺失或损坏")
        painter.setPen(QColor(251, 207, 232))
        painter.setFont(QFont("Segoe UI", max(9, round(min(card_w, card_h) * 0.13)), QFont.Weight.Bold))
        painter.drawText(card.adjusted(10, 10, -10, -card_h * 0.42), Qt.AlignmentFlag.AlignCenter, title)
        painter.setPen(QColor(226, 232, 240))
        painter.setFont(QFont("Segoe UI", max(7, round(min(card_w, card_h) * 0.09))))
        painter.drawText(
            card.adjusted(10, card_h * 0.48, -10, -10),
            Qt.AlignmentFlag.AlignCenter | Qt.TextFlag.TextWordWrap,
            detail,
        )
        painter.restore()

    def _resolve_camera(
        self, stage_rect: QRectF, frame: dict[str, Any], compact_perch: bool
    ) -> tuple[float, float, float, float]:
        sw = max(1.0, float(stage_rect.width()))
        sh = max(1.0, float(stage_rect.height()))
        aspect = sw / sh
        if self._parent is not None and hasattr(self._parent, "sim") and hasattr(self._parent.sim, "get_camera_projection"):
            return self._parent.sim.get_camera_projection(sw, sh)
        cams = self.manifest.get("cameras") or {}
        cam_key = "compact_perch" if compact_perch else str(frame.get("camera_preset") or "full")
        cam = cams.get(cam_key) or cams.get("full") or {"scale": 1.0, "centerX": 512.0, "centerY": 512.0}
        zoom_y = float(frame.get("camera_scale", cam["scale"]))
        zoom_x = zoom_y / max(0.35, aspect)
        return zoom_x, zoom_y, float(cam["centerX"]), float(cam["centerY"])

    def render_to_painter(
        self,
        painter: QPainter,
        stage_rect: QRectF,
        frame: dict[str, Any],
        compact_perch: bool = False,
        pass_stage: str = "all",
    ) -> None:
        """Draw the character stage into painter; skips cleanly when cat_visible is False."""
        if not bool(frame.get("cat_visible", True)):
            return
        sw = stage_rect.width()
        sh = stage_rect.height()
        if sw <= 2.0 or sh <= 2.0:
            return

        if self.atlas_load_error:
            if pass_stage in ("all", "under_hands"):
                self._active_kind = "error"
                self._paint_atlas_error_fallback(painter, stage_rect, frame)
            return

        dpr = 1.0
        try:
            dev = painter.device()
            if dev is not None and hasattr(dev, "devicePixelRatioF"):
                dpr = max(1.0, min(3.5, float(dev.devicePixelRatioF())))
        except Exception as exc:
            log_rate_limited(_LOG, "renderer_dpr", logging.DEBUG, "devicePixelRatioF fallback to 1.0: %s", exc)
            dpr = 1.0
        # Keep FBO crisp on 250%-300% HiDPI monitors while bounding VRAM to <=2048px per edge
        fbo_w = max(32, min(2048, round(sw * dpr)))
        fbo_h = max(32, min(2048, round(sh * dpr)))

        if self.moc3.can_render():
            if pass_stage == "hands_only":
                return
            img_m = self.moc3.render_image(fbo_w, fbo_h, frame, compact_perch=compact_perch)
            if img_m is not None and not img_m.isNull():
                self._active_kind = "moc3"
                painter.drawImage(stage_rect, img_m)
                return

        zoom_x, zoom_y, cx, cy = self._resolve_camera(stage_rect, frame, compact_perch)
        action_key = str(frame.get("action_pose_key") or "").strip()
        action_mix = _clamp(float(frame.get("action_pose_mix", 0.0)), 0.0, 1.0)
        # Binary peak swap: NEVER alpha-crossfade static pose_*.webp over the live rig.
        use_action_pose = bool(action_key and action_mix >= 0.5 and not compact_perch)
        action_pix = self._get_action_pixmap(action_key) if use_action_pose else None
        if action_pix is not None:
            if pass_stage == "hands_only":
                self._paint_transition_vfx(painter, stage_rect, frame, zoom_x=zoom_x, zoom_y=zoom_y, cx=cx, cy=cy)
                return
            self._active_kind = "action_pose"
            self._paint_action_pose_overlay(
                painter,
                stage_rect,
                action_pix,
                frame,
                action_key=action_key,
                zoom_x=zoom_x,
                zoom_y=zoom_y,
                cx=cx,
                cy=cy,
                alpha=1.0,
            )
            self._paint_transition_vfx(painter, stage_rect, frame, zoom_x=zoom_x, zoom_y=zoom_y, cx=cx, cy=cy)
            frame["bell_bow_rendered_in_stage"] = True
            self.last_arm_joints = {"L": None, "R": None}
            return

        if pass_stage in ("all", "under_hands"):
            self._pass_cache_key = None
            self._pass_cache_val = None

        tr_dx = float(frame.get("pose_tr_dx", 0.0))
        tr_dy = float(frame.get("pose_tr_dy", 0.0))
        tr_rot = float(frame.get("pose_tr_rot_deg", 0.0))
        apply_tr_xform = (abs(tr_dx) > 0.05 or abs(tr_dy) > 0.05 or abs(tr_rot) > 0.05) and not compact_perch
        if apply_tr_xform:
            px_sx = (sw * 0.5 * zoom_x) / 512.0
            px_sy = (sh * 0.5 * zoom_y) / 512.0
            piv_x = stage_rect.left() + ((((504.0 - cx) / 512.0) * zoom_x) * 0.5 + 0.5) * sw
            piv_y = stage_rect.top() + ((((770.0 - cy) / 512.0) * zoom_y) * 0.5 + 0.5) * sh
            painter.save()
            painter.translate(piv_x + tr_dx * px_sx, piv_y + tr_dy * px_sy)
            painter.rotate(tr_rot)
            painter.translate(-piv_x, -piv_y)

        rendered_gpu = False
        if self.gpu.can_attempt():
            img = self.gpu.render_image(
                fbo_w,
                fbo_h,
                frame,
                zoom_x=zoom_x,
                zoom_y=zoom_y,
                cx=cx,
                cy=cy,
                compact_perch=compact_perch,
                pass_stage=pass_stage,
            )
            if img is not None and not img.isNull():
                self._active_kind = "opengl"
                self.last_arm_joints = dict(self.gpu.last_arm_joints)
                if pass_stage in ("all", "under_hands"):
                    frame["bell_bow_rendered_in_stage"] = bool(self.gpu._bell_rendered_last)
                painter.drawImage(stage_rect, img)
                rendered_gpu = True
            elif not getattr(self.gpu, "_last_error", None):
                self.gpu._last_error = "OpenGL offscreen context unavailable or render returned None (falling back to software)"

        if not rendered_gpu:
            self._active_kind = "software"
            self.software.render_to_painter(
                painter,
                stage_rect,
                frame,
                zoom_x=zoom_x,
                zoom_y=zoom_y,
                cx=cx,
                cy=cy,
                compact_perch=compact_perch,
                pass_stage=pass_stage,
            )
            frame["bell_bow_rendered_in_stage"] = bool(self.software._bell_rendered_last)
            self.last_arm_joints = dict(self.software.last_arm_joints)

        if apply_tr_xform:
            painter.restore()
        if pass_stage in ("all", "hands_only"):
            self._paint_transition_vfx(painter, stage_rect, frame, zoom_x=zoom_x, zoom_y=zoom_y, cx=cx, cy=cy)

    def _paint_transition_vfx(
        self,
        painter: QPainter,
        stage_rect: QRectF,
        frame: dict[str, Any],
        *,
        zoom_x: float,
        zoom_y: float,
        cx: float,
        cy: float,
    ) -> None:
        particles = frame.get("transition_particles") or []
        if not particles:
            return
        sw, sh = stage_rect.width(), stage_rect.height()
        px_sx = (sw * 0.5 * zoom_x) / 512.0
        px_sy = (sh * 0.5 * zoom_y) / 512.0
        sc = min(px_sx, px_sy)
        tx0 = ((((0.0 - cx) / 512.0) * zoom_x) * 0.5 + 0.5) * sw
        ty0 = ((((0.0 - cy) / 512.0) * zoom_y) * 0.5 + 0.5) * sh
        painter.save()
        painter.translate(stage_rect.left(), stage_rect.top())
        for tp in particles:
            age = float(tp.get("age", 0.0))
            dur = max(0.05, float(tp.get("dur", 0.4)))
            life = _clamp(1.0 - age / dur, 0.0, 1.0)
            if life <= 0.02:
                continue
            kind = str(tp.get("kind") or "sparkle")
            rgb = tp.get("rgb") or (196, 181, 253)
            px = tx0 + float(tp.get("x", 512.0)) * px_sx
            py = ty0 + float(tp.get("y", 440.0)) * px_sy
            sz = float(tp.get("size", 8.0)) * sc * (0.65 + 0.35 * life)
            col = QColor(int(rgb[0]), int(rgb[1]), int(rgb[2]), round(235 * life))
            if kind in ("dust", "steam"):
                painter.setPen(Qt.PenStyle.NoPen)
                painter.setBrush(col)
                painter.drawEllipse(QPointF(px, py), sz * 0.9, sz * 0.72)
            elif kind == "zzz":
                painter.setPen(col)
                painter.setFont(QFont("Segoe UI", max(7, round(sz * 0.95)), QFont.Weight.Bold))
                painter.drawText(QPointF(px, py), "Z")
            else:
                fx_name = "fx-heart.webp" if kind == "heart" else ("fx-pounce-paw.webp" if kind == "paw" else "fx-sparkle.webp")
                fx_pm = self._get_prop_pixmap(fx_name)
                if fx_pm is not None and not fx_pm.isNull():
                    fw = sz * (2.3 if kind == "paw" else 1.9)
                    fh = fw * (float(fx_pm.height()) / max(1.0, float(fx_pm.width())))
                    painter.save()
                    painter.setOpacity(painter.opacity() * life)
                    painter.translate(px, py)
                    painter.rotate(math.degrees(float(tp.get("rot", 0.0))))
                    painter.drawPixmap(QRectF(-fw * 0.5, -fh * 0.5, fw, fh), fx_pm, QRectF(fx_pm.rect()))
                    painter.restore()
                elif kind == "sparkle":
                    painter.setPen(Qt.PenStyle.NoPen)
                    painter.setBrush(col)
                    painter.drawEllipse(QPointF(px, py), max(1.5, sz * 0.25), max(1.5, sz * 0.25))
        painter.restore()

    def _paint_action_pose_overlay(
        self,
        painter: QPainter,
        stage_rect: QRectF,
        pix: QPixmap,
        frame: dict[str, Any],
        *,
        action_key: str = "",
        zoom_x: float,
        zoom_y: float,
        cx: float,
        cy: float,
        alpha: float,
    ) -> None:
        sw, sh = stage_rect.width(), stage_rect.height()
        px_sx = (sw * 0.5 * zoom_x) / 512.0
        px_sy = (sh * 0.5 * zoom_y) / 512.0
        sc = min(px_sx, px_sy)
        tx0 = ((((0.0 - cx) / 512.0) * zoom_x) * 0.5 + 0.5) * sw
        ty0 = ((((0.0 - cy) / 512.0) * zoom_y) * 0.5 + 0.5) * sh
        breath = float(frame.get("breath", 0.0))
        pose_meta = self._get_seated_action_meta(action_key)
        pose_scale = float(pose_meta.get("drawScale") or 1.0)
        pose_anchor_x = float(pose_meta.get("anchorX") or 0.4793)
        anchor_comp_dx = (0.4793 - pose_anchor_x) * 1024.0 * px_sx
        tr_dx = float(frame.get("pose_tr_dx", 0.0)) * px_sx
        tr_dy = float(frame.get("pose_tr_dy", 0.0)) * px_sy
        tr_rot = float(frame.get("pose_tr_rot_deg", 0.0))
        sq_x = float(frame.get("squash_x", 1.0)) * (1.0 + 0.0025 * breath)
        sq_y = float(frame.get("squash_y", 1.0)) * (1.0 - 0.0025 * breath)
        painter.save()
        painter.translate(stage_rect.left(), stage_rect.top())
        painter.setOpacity(painter.opacity() * _clamp(alpha, 0.0, 1.0))
        painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)
        desk_pm = None
        use_dark_desk = bool(frame.get("dark_theme")) or str(frame.get("theme") or "").lower() == "dark"
        if use_dark_desk:
            desk_pm = self._get_prop_pixmap("prop-desk-table-dark.webp")
        if desk_pm is None:
            desk_pm = self._get_prop_pixmap("prop-desk-table.webp")
        if desk_pm is not None:
            painter.drawPixmap(QRectF(tx0 + 42.0 * px_sx, ty0 + 718.0 * px_sy, 940.0 * px_sx, 255.0 * px_sy), desk_pm, QRectF(desk_pm.rect()))
        mouse_pm = self._get_prop_pixmap("prop-desk-mouse.webp")
        if mouse_pm is not None:
            geom = self.manifest.get("geometry") or {}
            dm = geom.get("deskMouse") or [788.0, 804.0]
            mw = 60.0 * sc
            mh = mw * (mouse_pm.height() / max(1.0, float(mouse_pm.width()))) * 0.92
            painter.save()
            painter.translate(tx0 + float(dm[0]) * px_sx, ty0 + float(dm[1]) * px_sy)
            painter.rotate(2.3)
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(49, 46, 129, 51))
            painter.drawEllipse(QPointF(2.0 * sc, 4.0 * sc), mw * 0.44, mh * 0.42)
            painter.drawPixmap(QRectF(-mw * 0.5, -mh * 0.5, mw, mh), mouse_pm, QRectF(mouse_pm.rect()))
            painter.restore()
        ax = tx0 + 504.0 * px_sx
        ay = ty0 + 770.0 * px_sy
        painter.translate(ax + tr_dx + anchor_comp_dx, ay + tr_dy)
        if abs(tr_rot) > 0.01:
            painter.rotate(tr_rot)
        if abs(sq_x * pose_scale - 1.0) > 1e-4 or abs(sq_y * pose_scale - 1.0) > 1e-4:
            painter.scale(sq_x * pose_scale, sq_y * pose_scale)
        painter.translate(-ax, -ay)
        dest = QRectF(tx0, ty0, 1024.0 * px_sx, 1024.0 * px_sy)
        painter.drawPixmap(dest, pix, QRectF(0, 0, pix.width(), pix.height()))
        painter.restore()

    def cleanup(self) -> None:
        """Release GL FBO, contexts, textures, and optional moc3 resources."""
        self._pass_cache_key = None
        self._pass_cache_val = None
        self._action_pix_cache.clear()
        self._prop_pix_cache.clear()
        self._shared_prop_images.clear()
        self.shared_atlas_image = None
        self.moc3.cleanup()
        self.gpu.cleanup()
