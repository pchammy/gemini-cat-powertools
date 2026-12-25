"""Zero-dependency PyQt6.QtOpenGL offscreen ArtMesh renderer + software fallback for Gemini Cat."""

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
    from pet_mesh_gpu import GpuOffscreenArtMeshRenderer
    from pet_mesh_software import SoftwareArtMeshRenderer
except ImportError:
    from .pet_mesh_deformer import ArtMeshDeformer, _clamp, _rot_point, _rot_pts_2d
    from .pet_mesh_gpu import GpuOffscreenArtMeshRenderer
    from .pet_mesh_software import SoftwareArtMeshRenderer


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
        self._active_kind: str = "moc3" if self.moc3.can_render() else "opengl"
        self.last_arm_joints: dict[str, dict[str, Any] | None] = {"L": None, "R": None}

    @property
    def renderer_kind(self) -> str:
        return self._active_kind

    def set_atlas(self, atlas_path: Path | str, manifest: dict[str, Any]) -> None:
        self.atlas_path = Path(atlas_path)
        self.manifest = manifest or {}
        self.gpu.set_atlas(self.atlas_path, self.manifest)
        self.software.set_atlas(self.atlas_path, self.manifest)
        if self.moc3.can_render():
            self._active_kind = "moc3"
        elif not self.gpu._failed:
            self._active_kind = "opengl"
        else:
            self._active_kind = "software"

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

        dpr = 1.0
        try:
            dev = painter.device()
            if dev is not None and hasattr(dev, "devicePixelRatioF"):
                dpr = max(1.0, min(2.0, float(dev.devicePixelRatioF())))
        except Exception:
            dpr = 1.0
        fbo_w = max(32, min(1536, round(sw * dpr)))
        fbo_h = max(32, min(1536, round(sh * dpr)))

        if self.moc3.can_render():
            img_m = self.moc3.render_image(fbo_w, fbo_h, frame, compact_perch=compact_perch)
            if img_m is not None and not img_m.isNull():
                self._active_kind = "moc3"
                painter.drawImage(stage_rect, img_m)
                return

        zoom_x, zoom_y, cx, cy = self._resolve_camera(stage_rect, frame, compact_perch)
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
                return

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

    def cleanup(self) -> None:
        """Release GL FBO, contexts, textures, and optional moc3 resources."""
        self.moc3.cleanup()
        self.gpu.cleanup()
