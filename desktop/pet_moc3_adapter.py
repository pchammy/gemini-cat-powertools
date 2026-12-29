"""Optional live2d-py (.moc3 / .model3.json) drop-in adapter for Gemini Cat Desktop Pet."""

from __future__ import annotations

import importlib
import logging
import time
from pathlib import Path
from typing import Any

_LOG = logging.getLogger("gemini_cat.moc3")

from PyQt6.QtCore import QSize
from PyQt6.QtGui import QImage, QOffscreenSurface, QOpenGLContext, QSurfaceFormat
from PyQt6.QtOpenGL import QOpenGLFramebufferObject, QOpenGLFramebufferObjectFormat


def _clamp(val: float, lo: float, hi: float) -> float:
    return lo if val < lo else (hi if val > hi else val)


def _probe_live2d_v3() -> Any | None:
    try:
        mod = importlib.import_module("live2d.v3")
        if hasattr(mod, "LAppModel"):
            return mod
    except Exception as exc:
        _LOG.debug("Optional live2d.v3 probe failed: %s", exc)
    return None


class Moc3ModelAdapter:
    """Drop-in Cubism 3/4 (.model3.json) runtime bridge with graceful availability probing."""

    CUBISM_STANDARD_PARAM_IDS: tuple[str, ...] = (
        "ParamAngleX",
        "ParamAngleY",
        "ParamAngleZ",
        "ParamEyeLOpen",
        "ParamEyeROpen",
        "ParamEyeLSmile",
        "ParamEyeRSmile",
        "ParamEyeBallX",
        "ParamEyeBallY",
        "ParamBrowLY",
        "ParamBrowRY",
        "ParamBrowLX",
        "ParamBrowRX",
        "ParamBrowLAngle",
        "ParamBrowRAngle",
        "ParamMouthOpenY",
        "ParamMouthForm",
        "ParamCheek",
        "ParamSmile",
        "ParamBreath",
        "ParamBodyAngleX",
        "ParamBodyAngleY",
        "ParamBodyAngleZ",
        "ParamHairFront",
        "ParamHairSide",
        "ParamHairBack",
        "ParamTailWag",
        "ParamSquashX",
        "ParamSquashY",
        "ParamArmLShoulder",
        "ParamArmLElbow",
        "ParamArmLHand",
        "ParamArmRShoulder",
        "ParamArmRElbow",
        "ParamArmRHand",
    )

    def __init__(self, plugin_root: Path | str | None = None) -> None:
        self.plugin_root = (
            Path(plugin_root)
            if plugin_root is not None
            else Path(__file__).resolve().parent.parent
        )
        self.model_path: Path | None = self.discover_model(self.plugin_root)
        self._live2d = _probe_live2d_v3()
        self._model: Any = None
        self._gl_ctx: QOpenGLContext | None = None
        self._surface: QOffscreenSurface | None = None
        self._fbo: QOpenGLFramebufferObject | None = None
        self._live2d_inited = False
        self._gl_inited = False
        self._failed = False
        self._transient_failures = 0
        self._retry_after = 0.0
        self._last_error: str | None = None

    @staticmethod
    def is_available() -> bool:
        """Return True if optional live2d.v3 (live2d-py) runtime is importable."""
        return _probe_live2d_v3() is not None

    @staticmethod
    def discover_model(plugin_root: Path | str | None = None) -> Path | None:
        """Locate the first *.model3.json under <plugin_root>/media/live2d_model/."""
        root = (
            Path(plugin_root)
            if plugin_root is not None
            else Path(__file__).resolve().parent.parent
        )
        model_dir = root / "media" / "live2d_model"
        if not model_dir.is_dir():
            return None
        matches = sorted(model_dir.rglob("*.model3.json"))
        return matches[0] if matches else None

    def can_render(self) -> bool:
        """Return True only when live2d.v3 runtime + .model3.json exist and circuit breaker is open."""
        if self._failed or time.monotonic() < self._retry_after:
            return False
        return self._live2d is not None and self.model_path is not None and self.model_path.exists()

    def map_frame_to_cubism_params(self, frame: dict[str, Any]) -> dict[str, float]:
        """Map a RigSimulation.step() frame dict to clamped Cubism 4 standard parameters."""
        raw_params = frame.get("params") if isinstance(frame.get("params"), dict) else {}

        def _f(key: str, default: float = 0.0) -> float:
            try:
                return float(frame.get(key, default) or 0.0)
            except (TypeError, ValueError):
                return default

        def _p(pid: str, fallback: float) -> float:
            if pid in raw_params:
                try:
                    return float(raw_params[pid])
                except (TypeError, ValueError):
                    pass
            return float(fallback)

        look_x = _clamp(_f("look_x"), -1.0, 1.0)
        look_y = _clamp(_f("look_y"), -1.0, 1.0)
        blink = _clamp(_f("blink_mix"), 0.0, 1.0)
        wink_r = _clamp(_f("wink_r"), 0.0, 1.0)
        squint = _clamp(_f("squint_mix"), 0.0, 1.0)
        eye_l_open = _clamp((1.0 - blink) * (1.0 - squint * 0.28), 0.0, 1.0)
        eye_r_open = _clamp((1.0 - max(blink, wink_r)) * (1.0 - squint * 0.28), 0.0, 1.0)
        happy = _clamp(_f("happy_mix"), 0.0, 1.0)
        brow_y = _clamp(_f("brow_y"), -1.0, 1.0)
        blush = _clamp(_f("blush_mix", 0.35), 0.0, 1.0)
        mouth_open = _clamp(_f("mouth_open_y"), 0.0, 1.0)
        mouth_form = _clamp(_f("mouth_form", 0.25), -1.0, 1.0)
        breath = _clamp(0.5 + 0.5 * _f("breath"), 0.0, 1.0)
        hip_sway = _f("hip_sway")
        body_y = _f("body_ty")
        hair_p = frame.get("hair_physics") if isinstance(frame.get("hair_physics"), dict) else {}
        tail_chain = frame.get("tail_chain") if isinstance(frame.get("tail_chain"), list) else []
        tail_ang = float(tail_chain[2][0]) if len(tail_chain) >= 3 and len(tail_chain[2]) >= 1 else 0.0
        arm_l = frame.get("left_arm_pose") if isinstance(frame.get("left_arm_pose"), dict) else {}
        arm_r = frame.get("right_arm_pose") if isinstance(frame.get("right_arm_pose"), dict) else {}

        return {
            "ParamAngleX": _clamp(_p("ParamAngleX", look_x * 26.0), -30.0, 30.0),
            "ParamAngleY": _clamp(_p("ParamAngleY", -look_y * 22.0), -30.0, 30.0),
            "ParamAngleZ": _clamp(_p("ParamAngleZ", _f("head_rot_deg")), -30.0, 30.0),
            "ParamEyeLOpen": _clamp(_p("ParamEyeLOpen", eye_l_open), 0.0, 1.0),
            "ParamEyeROpen": _clamp(_p("ParamEyeROpen", eye_r_open), 0.0, 1.0),
            "ParamEyeLSmile": _clamp(_p("ParamEyeLSmile", happy), 0.0, 1.0),
            "ParamEyeRSmile": _clamp(_p("ParamEyeRSmile", happy), 0.0, 1.0),
            "ParamEyeBallX": _clamp(_p("ParamEyeBallX", look_x), -1.0, 1.0),
            "ParamEyeBallY": _clamp(_p("ParamEyeBallY", -look_y), -1.0, 1.0),
            "ParamBrowLY": _clamp(_p("ParamBrowLY", brow_y), -1.0, 1.0),
            "ParamBrowRY": _clamp(_p("ParamBrowRY", brow_y), -1.0, 1.0),
            "ParamBrowLX": _clamp(_p("ParamBrowLX", look_x * 0.15), -1.0, 1.0),
            "ParamBrowRX": _clamp(_p("ParamBrowRX", look_x * 0.15), -1.0, 1.0),
            "ParamBrowLAngle": _clamp(_p("ParamBrowLAngle", brow_y * 0.4), -1.0, 1.0),
            "ParamBrowRAngle": _clamp(_p("ParamBrowRAngle", brow_y * 0.4), -1.0, 1.0),
            "ParamMouthOpenY": _clamp(_p("ParamMouthOpenY", mouth_open), 0.0, 1.0),
            "ParamMouthForm": _clamp(_p("ParamMouthForm", mouth_form), -1.0, 1.0),
            "ParamCheek": _clamp(_p("ParamCheek", blush), 0.0, 1.0),
            "ParamSmile": _clamp(_p("ParamSmile", happy), 0.0, 1.0),
            "ParamBreath": _clamp(_p("ParamBreath", breath), 0.0, 1.0),
            "ParamBodyAngleX": _clamp(_p("ParamBodyAngleX", look_x * 8.0 + hip_sway * 0.5), -10.0, 10.0),
            "ParamBodyAngleY": _clamp(_p("ParamBodyAngleY", body_y * 1.6), -10.0, 10.0),
            "ParamBodyAngleZ": _clamp(_p("ParamBodyAngleZ", hip_sway * 0.6), -10.0, 10.0),
            "ParamHairFront": _clamp(_p("ParamHairFront", float(hair_p.get("bangs_x", 0.0)) / 10.0), -1.0, 1.0),
            "ParamHairSide": _clamp(
                _p(
                    "ParamHairSide",
                    (float(hair_p.get("lock_l_x", 0.0)) + float(hair_p.get("lock_r_x", 0.0))) / 14.0,
                ),
                -1.0,
                1.0,
            ),
            "ParamHairBack": _clamp(_p("ParamHairBack", float(hair_p.get("back_x", 0.0)) / 12.0), -1.0, 1.0),
            "ParamTailWag": _clamp(_p("ParamTailWag", tail_ang / 0.35), -1.0, 1.0),
            "ParamSquashX": _clamp(_p("ParamSquashX", float(frame.get("squash_x", 1.0))), 0.8, 1.2),
            "ParamSquashY": _clamp(_p("ParamSquashY", float(frame.get("squash_y", 1.0))), 0.8, 1.2),
            "ParamArmLShoulder": _clamp(_p("ParamArmLShoulder", float(arm_l.get("shoulder_deg", 0.0))), -48.0, 48.0),
            "ParamArmLElbow": _clamp(_p("ParamArmLElbow", float(arm_l.get("elbow_deg", 0.0))), -68.0, 68.0),
            "ParamArmLHand": _clamp(_p("ParamArmLHand", float(arm_l.get("wrist_deg", 0.0))), -40.0, 40.0),
            "ParamArmRShoulder": _clamp(_p("ParamArmRShoulder", float(arm_r.get("shoulder_deg", 0.0))), -48.0, 48.0),
            "ParamArmRElbow": _clamp(_p("ParamArmRElbow", float(arm_r.get("elbow_deg", 0.0))), -68.0, 68.0),
            "ParamArmRHand": _clamp(_p("ParamArmRHand", float(arm_r.get("wrist_deg", 0.0))), -40.0, 40.0),
        }

    def _record_failure(self, exc: Exception) -> None:
        self._last_error = str(exc)
        self._transient_failures += 1
        if self._transient_failures >= 5:
            self._failed = True
        else:
            self._retry_after = time.monotonic() + 5.0

    def _ensure_gl_and_model(self) -> bool:
        if not self.can_render():
            return False
        if self._model is not None and self._gl_ctx is not None:
            return True
        ctx_bound = False
        ctx: QOpenGLContext | None = None
        surface: QOffscreenSurface | None = None
        try:
            fmt = QSurfaceFormat()
            fmt.setVersion(2, 1)
            fmt.setAlphaBufferSize(8)
            fmt.setStencilBufferSize(8)
            fmt.setDepthBufferSize(16)
            surface = QOffscreenSurface()
            surface.setFormat(fmt)
            surface.create()
            if not surface.isValid():
                self._failed = True
                return False

            ctx = QOpenGLContext()
            ctx.setFormat(fmt)
            if not ctx.create() or not ctx.makeCurrent(surface):
                surface.destroy()
                self._record_failure(RuntimeError("Moc3 GL context creation failed"))
                return False
            ctx_bound = True

            if not self._live2d_inited:
                self._live2d.init()
                self._live2d_inited = True
            if not self._gl_inited:
                self._live2d.glInit()
                self._gl_inited = True

            model = self._live2d.LAppModel()
            model.LoadModelJson(str(self.model_path))
            self._surface = surface
            self._gl_ctx = ctx
            self._model = model
            self._transient_failures = 0
            return True
        except Exception as exc:
            self._record_failure(exc)
            if ctx_bound and ctx is not None:
                try:
                    ctx.doneCurrent()
                    ctx_bound = False
                except Exception as done_exc:
                    _LOG.debug("Moc3 init doneCurrent failed: %s", done_exc)
            self.cleanup()
            if surface is not None and self._surface is None:
                try:
                    surface.destroy()
                except Exception as destroy_exc:
                    _LOG.debug("Moc3 surface destroy failed: %s", destroy_exc)
            return False
        finally:
            if ctx_bound and ctx is not None:
                try:
                    ctx.doneCurrent()
                except Exception as done_exc:
                    _LOG.debug("Moc3 init finally doneCurrent failed: %s", done_exc)

    def render_image(
        self,
        width: int,
        height: int,
        frame: dict[str, Any],
        *,
        compact_perch: bool = False,
    ) -> QImage | None:
        """Render the loaded .moc3 model into an ARGB32_Premultiplied QImage, or None if unavailable."""
        _ = compact_perch
        if not self._ensure_gl_and_model():
            return None
        w = max(16, int(width))
        h = max(16, int(height))
        assert self._gl_ctx is not None and self._surface is not None and self._model is not None
        ctx_bound = False
        try:
            if not self._gl_ctx.makeCurrent(self._surface):
                self._record_failure(RuntimeError("Moc3 makeCurrent failed"))
                return None
            ctx_bound = True
            if self._fbo is None or self._fbo.size() != QSize(w, h):
                fbo_fmt = QOpenGLFramebufferObjectFormat()
                fbo_fmt.setAttachment(QOpenGLFramebufferObject.Attachment.CombinedDepthStencil)
                self._fbo = QOpenGLFramebufferObject(w, h, fbo_fmt)
            if not self._fbo.isValid() or not self._fbo.bind():
                self._record_failure(RuntimeError("Moc3 FBO invalid"))
                return None

            self._model.Resize(w, h)
            params = self.map_frame_to_cubism_params(frame)
            for pid, val in params.items():
                try:
                    self._model.SetParameterValue(pid, float(val), 1.0)
                except Exception as exc:
                    _LOG.debug("Moc3 SetParameterValue %s failed: %s", pid, exc)
            self._live2d.clearBuffer(0.0, 0.0, 0.0, 0.0)
            self._model.Update()
            self._model.Draw()
            self._fbo.release()

            img = self._fbo.toImage()
            if img.format() != QImage.Format.Format_ARGB32_Premultiplied:
                img = img.convertToFormat(QImage.Format.Format_ARGB32_Premultiplied)
            self._transient_failures = 0
            return img
        except Exception as exc:
            self._record_failure(exc)
            return None
        finally:
            if ctx_bound and self._gl_ctx is not None:
                try:
                    self._gl_ctx.doneCurrent()
                except Exception as done_exc:
                    _LOG.debug("Moc3 render doneCurrent failed: %s", done_exc)

    def cleanup(self) -> None:
        """Release instance GL FBO, offscreen surface, and model without disposing global live2d singleton."""
        try:
            if self._gl_ctx is not None and self._surface is not None:
                if self._gl_ctx.makeCurrent(self._surface):
                    try:
                        self._fbo = None
                        self._model = None
                    finally:
                        self._gl_ctx.doneCurrent()
        except Exception as exc:
            _LOG.debug("Moc3 GL cleanup error: %s", exc)
        self._fbo = None
        self._model = None
        self._gl_inited = False
        if self._surface is not None:
            try:
                self._surface.destroy()
            except Exception as exc:
                _LOG.debug("Moc3 surface destroy failed: %s", exc)
        self._surface = None
        self._gl_ctx = None

    @classmethod
    def shutdown_runtime(cls) -> None:
        """Explicitly dispose the process-wide live2d.v3 singleton at final application exit."""
        mod = _probe_live2d_v3()
        if mod is not None and hasattr(mod, "dispose"):
            try:
                mod.dispose()
            except Exception as exc:
                _LOG.debug("Moc3 global live2d.dispose failed: %s", exc)
