"""GPU offscreen OpenGL ArtMesh renderer extracted from pet_mesh_renderer.py."""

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
    from pet_mesh_deformer import ArtMeshDeformer, _clamp
except ImportError:
    from .pet_mesh_deformer import ArtMeshDeformer, _clamp


class GpuOffscreenArtMeshRenderer:
    """Native PyQt6.QtOpenGL offscreen FBO renderer with hardware stencil eye clipping."""

    def __init__(self) -> None:
        self._surface: QOffscreenSurface | None = None
        self._ctx: QOpenGLContext | None = None
        self._gl: Any = None
        self._prog: QOpenGLShaderProgram | None = None
        self._vbo: QOpenGLBuffer | None = None
        self._ibo: QOpenGLBuffer | None = None
        self._vbo_capacity: int = 0
        self._ibo_capacity: int = 0
        self._tex: QOpenGLTexture | None = None
        self._fbo: QOpenGLFramebufferObject | None = None
        self._atlas_image: QImage | None = None
        self._desk_image: QImage | None = None
        self._desk_tex: QOpenGLTexture | None = None
        self._bell_image: QImage | None = None
        self._bell_tex: QOpenGLTexture | None = None
        self._bell_rendered_last: bool = False
        self._deformer: ArtMeshDeformer | None = None
        self._ready = False
        self._failed = False
        self._init_permanently_failed = False
        self._transient_failures = 0
        self._gpu_retry_after = 0.0
        self._last_error: str | None = None
        self.last_arm_joints: dict[str, dict[str, Any] | None] = {"L": None, "R": None}
        self._pos_loc = -1
        self._uv_loc = -1
        self._alpha_loc = -1

    @property
    def is_ready(self) -> bool:
        return self._ready and not self._failed

    def set_atlas(self, atlas_path: Path, manifest: dict[str, Any]) -> None:
        self._deformer = ArtMeshDeformer(manifest)
        self._bell_rendered_last = False
        img = QImage(str(atlas_path))
        if img.isNull() and atlas_path.suffix.lower() == ".webp":
            png_path = atlas_path.with_suffix(".png")
            if png_path.exists():
                img = QImage(str(png_path))
        if img.isNull():
            self._failed = True
            self._last_error = f"Failed to load atlas: {atlas_path}"
            return
        if img.format() != QImage.Format.Format_RGBA8888:
            img = img.convertToFormat(QImage.Format.Format_RGBA8888)
        self._atlas_image = img
        if self._deformer is not None:
            try:
                ptr = img.constBits()
                ptr.setsize(img.sizeInBytes())
                bpl = img.bytesPerLine()
                raw_buf = np.frombuffer(ptr, dtype=np.uint8).reshape(img.height(), bpl)
                rgba_arr = raw_buf[:, : img.width() * 4].reshape(img.height(), img.width(), 4).copy()
                self._deformer.set_atlas_rgba(rgba_arr)
            except Exception as exc:
                _LOG.debug("GPU atlas RGBA extraction failed: %s", exc)
        self._bell_image = None
        self._desk_image = None
        for ext in (".webp", ".png"):
            dp = Path(atlas_path).parent / f"prop-desk-table{ext}"
            if dp.exists():
                dimg = QImage(str(dp))
                if not dimg.isNull():
                    if dimg.format() != QImage.Format.Format_RGBA8888:
                        dimg = dimg.convertToFormat(QImage.Format.Format_RGBA8888)
                    self._desk_image = dimg
                    break
        for ext in (".webp", ".png"):
            bp = Path(atlas_path).parent / f"prop-bell-bow{ext}"
            if bp.exists():
                bimg = QImage(str(bp))
                if not bimg.isNull():
                    if bimg.format() != QImage.Format.Format_RGBA8888:
                        bimg = bimg.convertToFormat(QImage.Format.Format_RGBA8888)
                    self._bell_image = bimg
                    break
        if self._ready and self._ctx is not None and self._surface is not None:
            if self._ctx.makeCurrent(self._surface):
                try:
                    self._upload_texture()
                finally:
                    self._ctx.doneCurrent()

    def _upload_texture(self) -> None:
        if self._atlas_image is None:
            return
        self._tex = None
        tex = QOpenGLTexture(self._atlas_image, QOpenGLTexture.MipMapGeneration.GenerateMipMaps)
        tex.setMinMagFilters(
            QOpenGLTexture.Filter.LinearMipMapLinear,
            QOpenGLTexture.Filter.Linear,
        )
        tex.setWrapMode(QOpenGLTexture.WrapMode.ClampToEdge)
        self._tex = tex
        self._bell_tex = None
        self._desk_tex = None
        if self._desk_image is not None:
            dtex = QOpenGLTexture(self._desk_image, QOpenGLTexture.MipMapGeneration.GenerateMipMaps)
            dtex.setMinMagFilters(
                QOpenGLTexture.Filter.LinearMipMapLinear,
                QOpenGLTexture.Filter.Linear,
            )
            dtex.setWrapMode(QOpenGLTexture.WrapMode.ClampToEdge)
            self._desk_tex = dtex
        if self._bell_image is not None:
            btex = QOpenGLTexture(self._bell_image, QOpenGLTexture.MipMapGeneration.GenerateMipMaps)
            btex.setMinMagFilters(
                QOpenGLTexture.Filter.LinearMipMapLinear,
                QOpenGLTexture.Filter.Linear,
            )
            btex.setWrapMode(QOpenGLTexture.WrapMode.ClampToEdge)
            self._bell_tex = btex

    def can_attempt(self) -> bool:
        return (not self._init_permanently_failed) and (not self._failed) and time.monotonic() >= self._gpu_retry_after

    def _ensure_init(self) -> bool:
        if self._init_permanently_failed or self._failed:
            return False
        if time.monotonic() < self._gpu_retry_after:
            return False
        if self._ready:
            return True
        ctx_bound = False
        ctx: QOpenGLContext | None = None
        surf: QOffscreenSurface | None = None
        try:
            fmt = QSurfaceFormat()
            fmt.setVersion(2, 0)
            fmt.setAlphaBufferSize(8)
            fmt.setStencilBufferSize(8)
            fmt.setDepthBufferSize(16)

            surf = QOffscreenSurface()
            surf.setFormat(fmt)
            surf.create()
            if not surf.isValid():
                self._init_permanently_failed = True
                self._failed = True
                return False

            ctx = QOpenGLContext()
            ctx.setFormat(fmt)
            if not ctx.create() or not ctx.makeCurrent(surf):
                self._init_permanently_failed = True
                self._failed = True
                return False
            ctx_bound = True

            gl = QOpenGLVersionFunctionsFactory.get(QOpenGLVersionProfile(fmt), ctx)
            if gl is None:
                self._init_permanently_failed = True
                self._failed = True
                return False

            prog = QOpenGLShaderProgram()
            if not prog.addShaderFromSourceCode(QOpenGLShader.ShaderTypeBit.Vertex, _VERT_SHADER):
                raise RuntimeError(prog.log())
            if not prog.addShaderFromSourceCode(QOpenGLShader.ShaderTypeBit.Fragment, _FRAG_SHADER):
                raise RuntimeError(prog.log())
            if not prog.link():
                raise RuntimeError(prog.log())

            vbo = QOpenGLBuffer(QOpenGLBuffer.Type.VertexBuffer)
            vbo.create()
            ibo = QOpenGLBuffer(QOpenGLBuffer.Type.IndexBuffer)
            ibo.create()

            self._surface = surf
            self._ctx = ctx
            self._gl = gl
            self._prog = prog
            self._vbo = vbo
            self._ibo = ibo
            self._vbo_capacity = 0
            self._ibo_capacity = 0
            self._pos_loc = prog.attributeLocation("a_pos")
            self._uv_loc = prog.attributeLocation("a_uv")
            self._alpha_loc = prog.attributeLocation("a_alpha")
            self._upload_texture()
            self._ready = True
            self._transient_failures = 0
            return True
        except Exception as exc:
            self._last_error = str(exc)
            self._transient_failures += 1
            if self._transient_failures >= 5:
                self._init_permanently_failed = True
                self._failed = True
            else:
                self._gpu_retry_after = time.monotonic() + 3.0
            self.cleanup()
            return False
        finally:
            if ctx_bound and ctx is not None:
                try:
                    ctx.doneCurrent()
                except Exception as exc:
                    _LOG.debug("GPU init doneCurrent failed: %s", exc)
            if not self._ready and self._surface is None and surf is not None:
                try:
                    surf.destroy()
                except Exception as exc:
                    _LOG.debug("GPU init surface destroy failed: %s", exc)

    def _draw_mesh(
        self,
        pts: np.ndarray,
        uvs: np.ndarray,
        tris: np.ndarray,
        opacity: float,
        zoom_x: float,
        zoom_y: float,
        cx: float,
        cy: float,
        clip_max_world_y: float | None = None,
        v_alphas: np.ndarray | None = None,
    ) -> None:
        gl = self._gl
        prog = self._prog
        vbo = self._vbo
        ibo = self._ibo
        if gl is None or prog is None or vbo is None or ibo is None:
            return

        # Convert 1024-base coords to GL NDC (flip Y so top of canvas maps to top of fbo.toImage())
        n = pts.shape[0]
        vdata = np.empty((n, 5), dtype=np.float32)
        vdata[:, 0] = ((pts[:, 0] - cx) / 512.0) * zoom_x
        vdata[:, 1] = -((pts[:, 1] - cy) / 512.0) * zoom_y
        vdata[:, 2] = uvs[:, 0]
        vdata[:, 3] = uvs[:, 1]
        vdata[:, 4] = v_alphas if (v_alphas is not None and v_alphas.shape[0] == n) else 1.0

        raw_v = vdata.tobytes()
        raw_i = tris.tobytes()
        vbo.bind()
        if len(raw_v) > self._vbo_capacity:
            new_vcap = max(4096, len(raw_v))
            pad_v = new_vcap - len(raw_v)
            vbo.allocate(raw_v if pad_v == 0 else raw_v + (b"\x00" * pad_v), new_vcap)
            self._vbo_capacity = new_vcap
        else:
            vbo.write(0, raw_v, len(raw_v))
        ibo.bind()
        if len(raw_i) > self._ibo_capacity:
            new_icap = max(4096, len(raw_i))
            pad_i = new_icap - len(raw_i)
            ibo.allocate(raw_i if pad_i == 0 else raw_i + (b"\x00" * pad_i), new_icap)
            self._ibo_capacity = new_icap
        else:
            ibo.write(0, raw_i, len(raw_i))

        clip_min_ndc_y = (
            -((float(clip_max_world_y) - cy) / 512.0) * zoom_y
            if clip_max_world_y is not None
            else -9.0
        )

        prog.enableAttributeArray(self._pos_loc)
        prog.enableAttributeArray(self._uv_loc)
        prog.enableAttributeArray(self._alpha_loc)
        prog.setAttributeBuffer(self._pos_loc, GL_FLOAT, 0, 2, 20)
        prog.setAttributeBuffer(self._uv_loc, GL_FLOAT, 8, 2, 20)
        prog.setAttributeBuffer(self._alpha_loc, GL_FLOAT, 16, 1, 20)
        prog.setUniformValue("u_mode", 0)
        prog.setUniformValue("u_opacity", float(opacity))
        prog.setUniformValue("u_clip_min_ndc_y", float(clip_min_ndc_y))
        gl.glDrawElements(
            GL_TRIANGLES,
            int(tris.size),
            GL_UNSIGNED_SHORT,
            sip.voidptr(0, int(tris.nbytes)),
        )

    def _draw_stencil_fan(
        self,
        ring_pts: np.ndarray,
        zoom_x: float,
        zoom_y: float,
        cx: float,
        cy: float,
    ) -> None:
        gl = self._gl
        prog = self._prog
        vbo = self._vbo
        if gl is None or prog is None or vbo is None:
            return
        n = ring_pts.shape[0]
        vdata = np.zeros((n, 5), dtype=np.float32)
        vdata[:, 0] = ((ring_pts[:, 0] - cx) / 512.0) * zoom_x
        vdata[:, 1] = -((ring_pts[:, 1] - cy) / 512.0) * zoom_y
        vdata[:, 4] = 1.0
        raw_v = vdata.tobytes()
        vbo.bind()
        if len(raw_v) > self._vbo_capacity:
            new_vcap = max(4096, len(raw_v))
            pad_v = new_vcap - len(raw_v)
            vbo.allocate(raw_v if pad_v == 0 else raw_v + (b"\x00" * pad_v), new_vcap)
            self._vbo_capacity = new_vcap
        else:
            vbo.write(0, raw_v, len(raw_v))
        prog.enableAttributeArray(self._pos_loc)
        prog.enableAttributeArray(self._uv_loc)
        prog.enableAttributeArray(self._alpha_loc)
        prog.setAttributeBuffer(self._pos_loc, GL_FLOAT, 0, 2, 20)
        prog.setAttributeBuffer(self._uv_loc, GL_FLOAT, 8, 2, 20)
        prog.setAttributeBuffer(self._alpha_loc, GL_FLOAT, 16, 1, 20)
        prog.setUniformValue("u_mode", 1)
        prog.setUniformValue("u_opacity", 1.0)
        prog.setUniformValue("u_clip_min_ndc_y", -9.0)
        gl.glDrawArrays(GL_TRIANGLE_FAN, 0, n)

    def render_image(
        self,
        width: int,
        height: int,
        frame: dict[str, Any],
        *,
        zoom_x: float,
        zoom_y: float,
        cx: float,
        cy: float,
        compact_perch: bool = False,
        pass_stage: str = "all",
    ) -> QImage | None:
        """Render deformed character meshes into an offscreen premultiplied RGBA QImage."""
        if self._deformer is None or not self._ensure_init():
            return None
        if self._ctx is None or self._surface is None or self._tex is None or self._prog is None:
            return None

        w = max(16, int(width))
        h = max(16, int(height))
        ctx_bound = False
        try:
            if not self._ctx.makeCurrent(self._surface):
                return None
            ctx_bound = True

            if self._fbo is None or self._fbo.size() != QSize(w, h):
                fbo_fmt = QOpenGLFramebufferObjectFormat()
                fbo_fmt.setAttachment(QOpenGLFramebufferObject.Attachment.CombinedDepthStencil)
                self._fbo = QOpenGLFramebufferObject(w, h, fbo_fmt)
            if not self._fbo.isValid() or not self._fbo.bind():
                return None

            gl = self._gl
            gl.glViewport(0, 0, w, h)
            gl.glClearColor(0.0, 0.0, 0.0, 0.0)
            gl.glClearStencil(0)
            gl.glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT | GL_STENCIL_BUFFER_BIT)

            gl.glEnable(GL_BLEND)
            gl.glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA)

            self._prog.bind()
            self._tex.bind(0)
            self._prog.setUniformValue("u_tex", 0)

            passes = self._deformer.build_render_passes(frame, compact_perch=compact_perch)
            self.last_arm_joints = dict(self._deformer.last_arm_joints)

            perch_cut_y = (
                self._deformer.desk_cut_y
                if (compact_perch and self._deformer.is_hybrid_v6)
                else None
            )
            draw_back = pass_stage in ("all", "under_hands")
            if draw_back:
                bell_drawn = False
                back_va = passes.get("back_v_alphas") or {}
                for idx_b, (lname, pts, uvs, tris, alpha) in enumerate(passes["back_meshes"]):
                    if alpha <= 0.01:
                        continue
                    clip_y = perch_cut_y if lname in ("tail", "torso_body") else None
                    if lname == "prop_desk_table":
                        if self._desk_tex is not None:
                            self._desk_tex.bind(0)
                            self._draw_mesh(pts, uvs, tris, alpha, zoom_x, zoom_y, cx, cy, clip_max_world_y=None)
                            self._tex.bind(0)
                        continue
                    if lname == "prop_bell_bow":
                        if self._bell_tex is not None:
                            self._bell_tex.bind(0)
                            self._draw_mesh(pts, uvs, tris, alpha, zoom_x, zoom_y, cx, cy, clip_max_world_y=clip_y)
                            self._tex.bind(0)
                            bell_drawn = True
                        continue
                    self._draw_mesh(pts, uvs, tris, alpha, zoom_x, zoom_y, cx, cy, clip_max_world_y=clip_y, v_alphas=back_va.get(idx_b))
                self._bell_rendered_last = bell_drawn

                # Hardware stencil clipping for eye apertures
                for _, ap_pts, _, eye_layers in passes["eye_stencils"]:
                    gl.glEnable(GL_STENCIL_TEST)
                    gl.glClearStencil(0)
                    gl.glClear(GL_STENCIL_BUFFER_BIT)
                    gl.glColorMask(False, False, False, False)
                    gl.glStencilFunc(GL_ALWAYS, 1, 0xFF)
                    gl.glStencilOp(GL_REPLACE, GL_REPLACE, GL_REPLACE)
                    self._draw_stencil_fan(ap_pts, zoom_x, zoom_y, cx, cy)

                    gl.glColorMask(True, True, True, True)
                    gl.glStencilFunc(GL_EQUAL, 1, 0xFF)
                    gl.glStencilOp(GL_KEEP, GL_KEEP, GL_KEEP)
                    for _, pts, uvs, tris, alpha in eye_layers:
                        self._draw_mesh(pts, uvs, tris, alpha, zoom_x, zoom_y, cx, cy)
                    gl.glDisable(GL_STENCIL_TEST)

            ae_va = passes.get("after_eyes_v_alphas") or {}
            for idx_ae, (lname, pts, uvs, tris, alpha) in enumerate(passes["after_eyes_meshes"]):
                if alpha <= 0.01:
                    continue
                is_hand_layer = lname in ("idle_hand_L", "idle_hand_R") or lname.startswith("pose_")
                if pass_stage == "under_hands" and is_hand_layer:
                    continue
                if pass_stage == "hands_only" and not is_hand_layer:
                    continue
                clip_y = perch_cut_y if lname.startswith("pose_") else None
                self._draw_mesh(
                    pts, uvs, tris, alpha, zoom_x, zoom_y, cx, cy,
                    clip_max_world_y=clip_y, v_alphas=ae_va.get(idx_ae),
                )

            if self._vbo is not None:
                self._vbo.release()
            if self._ibo is not None:
                self._ibo.release()
            self._tex.release()
            self._prog.release()
            self._fbo.release()

            img = self._fbo.toImage()
            self._transient_failures = 0

            # Preserve exact premultiplied alpha bytes if driver returns non-premultiplied enum
            if img.format() == QImage.Format.Format_ARGB32:
                img.reinterpretAsFormat(QImage.Format.Format_ARGB32_Premultiplied)
            elif img.format() == QImage.Format.Format_RGBA8888:
                img.reinterpretAsFormat(QImage.Format.Format_RGBA8888_Premultiplied)
            elif img.format() != QImage.Format.Format_ARGB32_Premultiplied:
                img = img.convertToFormat(QImage.Format.Format_ARGB32_Premultiplied)
            return img
        except Exception as exc:
            self._last_error = str(exc)
            self._transient_failures += 1
            if self._transient_failures >= 5:
                self._init_permanently_failed = True
                self._failed = True
            else:
                self._gpu_retry_after = time.monotonic() + 3.0
                if ctx_bound and self._ctx is not None:
                    try:
                        self._ctx.doneCurrent()
                        ctx_bound = False
                    except Exception as exc:
                        _LOG.debug("GPU recovery doneCurrent failed: %s", exc)
                self.cleanup()
            return None
        finally:
            if ctx_bound and self._ctx is not None:
                try:
                    self._ctx.doneCurrent()
                except Exception as exc:
                    _LOG.debug("GPU render doneCurrent failed: %s", exc)

    def cleanup(self) -> None:
        try:
            if self._ctx is not None and self._surface is not None:
                if self._ctx.makeCurrent(self._surface):
                    try:
                        if self._vbo is not None:
                            self._vbo.destroy()
                        if self._ibo is not None:
                            self._ibo.destroy()
                        self._tex = None
                        self._bell_tex = None
                        self._fbo = None
                        self._prog = None
                    finally:
                        self._ctx.doneCurrent()
        except Exception as exc:
            _LOG.debug("GPU cleanup error: %s", exc)
        self._vbo = None
        self._ibo = None
        self._vbo_capacity = 0
        self._ibo_capacity = 0
        self._tex = None
        self._bell_tex = None
        self._fbo = None
        self._prog = None
        self._gl = None
        if self._surface is not None:
            try:
                self._surface.destroy()
            except Exception as exc:
                _LOG.debug("GPU cleanup surface destroy failed: %s", exc)
        self._surface = None
        self._ctx = None
        self._ready = False
