"""Pure-Python core logic, physics, key deck, and state persistence for Gemini Cat Desktop Pet."""

from __future__ import annotations

from datetime import datetime
import json
import locale
import logging
import math
import os
import random
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes
else:
    ctypes = None  # type: ignore[assignment]
    wintypes = None  # type: ignore[assignment]

_LOG = logging.getLogger("gemini_cat")

_PLUGIN_ROOT_DIR = Path(__file__).resolve().parent.parent

def load_shared_rules(plugin_root: Path | str | None = None) -> dict[str, Any]:
    root = Path(plugin_root) if plugin_root is not None else _PLUGIN_ROOT_DIR
    p = root / "media" / "sharedRules.json"
    try:
        if p.exists():
            parsed = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(parsed, dict):
                return parsed
    except Exception as exc:
        _LOG.warning("Failed to load sharedRules.json: %s", exc)
    return {
        "defaultSkin": "grown-adult",
        "validSkins": ["grown-adult"],
        "defaultScale": 0.9,
        "smallScaleSimplifyThreshold": 0.9,
        "errorReasonPattern": "(error|fail|abort|timeout|cancel|exception)",
        "errorStatusPattern": "^(error|fail|failure)$",
        "quotaWarnFraction": 0.2,
        "quotaCriticalFraction": 0.05,
        "privacyNoticeVersion": 1,
        "idleFps": {"asleep": 4, "calm": 6, "pulse": 18, "active": 60},
    }

def load_i18n(plugin_root: Path | str | None = None) -> dict[str, Any]:
    root = Path(plugin_root) if plugin_root is not None else _PLUGIN_ROOT_DIR
    p = root / "media" / "i18n.json"
    try:
        if p.exists():
            parsed = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(parsed, dict):
                return parsed
    except Exception as exc:
        _LOG.warning("Failed to load i18n.json: %s", exc)
    return {}

SHARED_RULES: dict[str, Any] = load_shared_rules()

I18N_BUNDLE: dict[str, Any] = load_i18n()

def should_simplify_props(scale_factor: float) -> bool:
    threshold = float(SHARED_RULES.get("smallScaleSimplifyThreshold") or 0.9)
    return float(scale_factor) < threshold

def compute_desktop_target_fps(
    sim: Any,
    *,
    dragging: bool = False,
    visible: bool = True,
    framing: str = "full",
    agent_state: str = "idle",
    whisper_active: bool = False,
    bubble_visible: bool = False,
    gaze_settling: bool = False,
    focus_mode: bool = False,
) -> int:
    """Adaptive FPS cap matching overlay strategy: 4 asleep/capsule/focus, 6 calm idle, 18 pulse, 60 active."""
    fps_cfg = SHARED_RULES.get("idleFps") or {}
    fps_asleep = max(1, int(fps_cfg.get("asleep", 4)))
    fps_calm = max(2, int(fps_cfg.get("calm", 6)))
    fps_pulse = max(6, int(fps_cfg.get("pulse", 18)))
    fps_active = max(30, int(fps_cfg.get("active", 60)))

    if not visible or framing == "capsule" or getattr(sim, "goodnight_phase", "none") == "done":
        return fps_asleep
    if dragging:
        return fps_active
    if focus_mode:
        if (
            getattr(sim, "pressed_extended", None)
            or getattr(sim, "extended_pressed_codes", None)
            or getattr(sim, "key_press_anim", None)
        ):
            return fps_pulse
        return fps_asleep
    if getattr(sim, "entrance_phase", "live") != "live":
        return fps_active
    if getattr(sim, "goodnight_phase", "none") not in ("none", "done"):
        return fps_active
    if (
        getattr(sim, "bug_phase", "none") != "none"
        or getattr(sim, "fish_phase", "none") != "none"
    ):
        return fps_active
    if (
        getattr(sim, "pressed_extended", None)
        or getattr(sim, "extended_pressed_codes", None)
        or getattr(sim, "key_press_anim", None)
        or float(getattr(sim, "left_tap_pulse", 0.0)) > 0.02
        or float(getattr(sim, "right_tap_pulse", 0.0)) > 0.02
        or float(getattr(sim, "mouse_grab_mix", 0.0)) > 0.02
        or float(getattr(sim, "mouse_click_flash", 0.0)) > 0.02
        or getattr(sim, "sparkles", None)
        or getattr(sim, "key_bubbles", None)
    ):
        return fps_active
    t = float(getattr(sim, "t", 0.0))
    if (
        t < float(getattr(sim, "dizzy_until", -10.0))
        or t < float(getattr(sim, "chase_until", -10.0))
        or t < float(getattr(sim, "headpat_until", -10.0))
        or t < float(getattr(sim, "tail_pet_until", -10.0))
        or t < float(getattr(sim, "belly_pet_until", -10.0))
    ):
        return fps_active
    tcam = getattr(sim, "target_cam", None) or {}
    if abs(float(getattr(sim, "cur_scale", 1.0)) - float(tcam.get("scale", 1.0))) > 0.01:
        return fps_active
    if (t - float(getattr(sim, "last_activity_at", 0.0))) < 1.2:
        return fps_active
    if (
        agent_state in ("waiting_approval", "error")
        or getattr(sim, "idle_action", "none") != "none"
        or gaze_settling
        or whisper_active
        or bubble_visible
    ):
        return fps_pulse
    if (t - float(getattr(sim, "last_activity_at", 0.0))) > 25.0:
        return fps_asleep
    return fps_calm

_ACADEMIC_MODEL_RE = re.compile(
    r"(?<![a-z0-9])(xhigh|pro|opus|thinking|reason(?:ing|er)?)(?![a-z0-9])"
)

_TURBO_MODEL_RE = re.compile(r"(?<![a-z0-9])(flash|mini)(?![a-z0-9])")

_ERROR_REASON_RE = re.compile(
    str(SHARED_RULES.get("errorReasonPattern") or r"(error|fail|abort|timeout|cancel|exception)"),
    re.IGNORECASE,
)

BASE_SIZE = (1024, 1024)

MONITORED_KEYS: list[dict[str, Any]] = [
    {"code": "Escape", "vk": 0x1B, "label": "Esc", "side": "left", "row": 0, "span": 1.0},
    {"code": "KeyQ", "vk": 0x51, "label": "Q", "side": "left", "row": 0, "span": 1.0},
    {"code": "KeyW", "vk": 0x57, "label": "W", "side": "left", "row": 0, "span": 1.0},
    {"code": "KeyE", "vk": 0x45, "label": "E", "side": "left", "row": 0, "span": 1.0},
    {"code": "KeyR", "vk": 0x52, "label": "R", "side": "left", "row": 0, "span": 1.0},
    {"code": "Backspace", "vk": 0x08, "label": "⌫", "side": "right", "row": 0, "span": 1.0},
    {"code": "Tab", "vk": 0x09, "label": "Tab", "side": "left", "row": 1, "span": 1.0},
    {"code": "KeyA", "vk": 0x41, "label": "A", "side": "left", "row": 1, "span": 1.0},
    {"code": "KeyS", "vk": 0x53, "label": "S", "side": "left", "row": 1, "span": 1.0},
    {"code": "KeyD", "vk": 0x44, "label": "D", "side": "left", "row": 1, "span": 1.0},
    {"code": "KeyF", "vk": 0x46, "label": "F", "side": "left", "row": 1, "span": 1.0},
    {"code": "Enter", "vk": 0x0D, "label": "↵", "side": "right", "row": 1, "span": 1.0},
    {"code": "ShiftLeft", "vk": 0x10, "label": "Shift", "side": "left", "row": 2, "span": 1.0},
    {"code": "KeyZ", "vk": 0x5A, "label": "Z", "side": "left", "row": 2, "span": 1.0},
    {"code": "KeyX", "vk": 0x58, "label": "X", "side": "left", "row": 2, "span": 1.0},
    {"code": "KeyC", "vk": 0x43, "label": "C", "side": "left", "row": 2, "span": 1.0},
    {"code": "KeyV", "vk": 0x56, "label": "V", "side": "left", "row": 2, "span": 1.0},
    {"code": "Slash", "vk": 0xBF, "label": "/", "side": "right", "row": 2, "span": 1.0},
    {"code": "ControlLeft", "vk": 0x11, "label": "Ctrl", "side": "left", "row": 3, "span": 1.35},
    {"code": "AltLeft", "vk": 0x12, "label": "Alt", "side": "left", "row": 3, "span": 1.10},
    {"code": "Space", "vk": 0x20, "label": "Space", "side": "space", "row": 3, "span": 3.55},
]

KEY_ROWS: list[list[dict[str, Any]]] = [
    [k for k in MONITORED_KEYS if k["row"] == r] for r in range(4)
]

KEY_BY_CODE: dict[str, dict[str, Any]] = {k["code"]: k for k in MONITORED_KEYS}

_LEFT_HAND_LETTERS = frozenset("QWERTASDFGZXCVB")

_LEFT_HAND_DIGITS = frozenset("12345")

def _build_extended_keys() -> list[dict[str, Any]]:
    """Build compact staggered 75% QWERTY deck (A-Z, 0-9, plus 9 controls) with normalized [0..1] coords."""
    items: list[dict[str, Any]] = []
    vh = 0.16

    def add_row(
        u_start: float,
        u_span: float,
        v: float,
        specs: tuple[tuple[str, int, str, str, float], ...],
    ) -> None:
        scale_u = u_span / sum(s[4] for s in specs)
        cursor = u_start
        for code, vk, label, side, span in specs:
            uw = span * scale_u
            items.append(
                {
                    "code": code,
                    "vk": vk,
                    "label": label,
                    "side": side,
                    "u": round(cursor, 4),
                    "v": round(v, 4),
                    "uw": round(uw * 0.88, 4),
                    "vh": vh,
                }
            )
            cursor += uw

    # Row 0: Esc, 1..0, Backspace (leaves left 75% macro column clear)
    add_row(
        0.072,
        0.885,
        0.02,
        (
            ("Escape", 0x1B, "Esc", "left", 1.0),
            *(
                (f"Digit{ch}", ord(ch), ch, "left" if ch in _LEFT_HAND_DIGITS else "right", 1.0)
                for ch in "1234567890"
            ),
            ("Backspace", 0x08, "⌫", "right", 1.5),
        ),
    )
    # Row 1: Tab, Q..P
    add_row(
        0.072,
        0.895,
        0.21,
        (
            ("Tab", 0x09, "Tab", "left", 1.25),
            *(
                (f"Key{ch}", ord(ch), ch, "left" if ch in _LEFT_HAND_LETTERS else "right", 1.0)
                for ch in "QWERTYUIOP"
            ),
        ),
    )
    # Row 2: A..L, Enter (Caps offset at 0.165)
    add_row(
        0.165,
        0.805,
        0.41,
        (
            *(
                (f"Key{ch}", ord(ch), ch, "left" if ch in _LEFT_HAND_LETTERS else "right", 1.0)
                for ch in "ASDFGHJKL"
            ),
            ("Enter", 0x0D, "↵", "right", 1.85),
        ),
    )
    # Row 3: ShiftLeft, Z..M, Slash
    add_row(
        0.072,
        0.815,
        0.61,
        (
            ("ShiftLeft", 0x10, "Shift", "left", 1.8),
            *(
                (f"Key{ch}", ord(ch), ch, "left" if ch in _LEFT_HAND_LETTERS else "right", 1.0)
                for ch in "ZXCVBNM"
            ),
            ("Slash", 0xBF, "/", "right", 1.1),
        ),
    )
    # Row 4: Ctrl, Alt, Space (clear of bottom-right arrow cluster)
    add_row(
        0.072,
        0.635,
        0.80,
        (
            ("ControlLeft", 0x11, "Ctrl", "left", 1.25),
            ("AltLeft", 0x12, "Alt", "left", 1.75),
            ("Space", 0x20, "Space", "space", 4.1),
        ),
    )
    return items

EXTENDED_KEYS: list[dict[str, Any]] = _build_extended_keys()

DESK_KEY_BY_CODE: dict[str, dict[str, Any]] = {k["code"]: k for k in EXTENDED_KEYS}

KEY_FINGER_MAP: dict[str, tuple[str, int]] = {
    "Space": ("space", 0),
    "AltLeft": ("left", 0),
    "Digit4": ("left", 1), "Digit5": ("left", 1), "KeyR": ("left", 1), "KeyT": ("left", 1),
    "KeyF": ("left", 1), "KeyG": ("left", 1), "KeyV": ("left", 1), "KeyB": ("left", 1),
    "Digit3": ("left", 2), "KeyE": ("left", 2), "KeyD": ("left", 2), "KeyC": ("left", 2),
    "Digit2": ("left", 3), "KeyW": ("left", 3), "KeyS": ("left", 3), "KeyX": ("left", 3),
    "Escape": ("left", 4), "Digit1": ("left", 4), "Tab": ("left", 4), "KeyQ": ("left", 4),
    "KeyA": ("left", 4), "ShiftLeft": ("left", 4), "KeyZ": ("left", 4), "ControlLeft": ("left", 4),
    "Digit6": ("right", 1), "Digit7": ("right", 1), "KeyY": ("right", 1), "KeyU": ("right", 1),
    "KeyH": ("right", 1), "KeyJ": ("right", 1), "KeyN": ("right", 1), "KeyM": ("right", 1),
    "Digit8": ("right", 2), "KeyI": ("right", 2), "KeyK": ("right", 2),
    "Digit9": ("right", 3), "KeyO": ("right", 3), "KeyL": ("right", 3),
    "Digit0": ("right", 4), "Backspace": ("right", 4), "KeyP": ("right", 4), "Enter": ("right", 4), "Slash": ("right", 4),
}

HOME_FINGER_KEYS: dict[str, tuple[str, ...]] = {
    "left": ("Space", "KeyF", "KeyD", "KeyS", "KeyA"),
    "right": ("Space", "KeyJ", "KeyK", "KeyL", "Enter"),
}

CENTER_HIGHLIGHT_CODES: frozenset[str] = frozenset({
    "KeyG", "KeyH", "KeyT", "KeyY", "KeyB", "KeyN",
    "KeyF", "KeyJ", "KeyV", "KeyM", "Digit5", "Digit6",
})

MOUSE_ARM_PIVOT: tuple[float, float] = (604.0, 468.0)

MOUSE_ARM_REST_CENTER: tuple[float, float] = (753.4, 784.4)

def compute_mouse_arm_transform(
    sweep_x: float,
    sweep_y: float,
    click_flash: float = 0.0,
) -> tuple[float, float, float, float]:
    """Return (rot_deg, dy_shift, world_mouse_x, world_mouse_y) keeping full arm & shoulder seamless at (0,0)."""
    rot_deg = max(-2.3, min(2.3, -float(sweep_x) * 0.11))
    dy_shift = max(-7.0, min(7.0, float(sweep_y) * 0.72)) + float(click_flash) * 2.2
    rad = math.radians(rot_deg)
    c, s = math.cos(rad), math.sin(rad)
    dx0 = MOUSE_ARM_REST_CENTER[0] - MOUSE_ARM_PIVOT[0]
    dy0 = MOUSE_ARM_REST_CENTER[1] - MOUSE_ARM_PIVOT[1]
    wx = MOUSE_ARM_PIVOT[0] + dx0 * c - dy0 * s
    wy = MOUSE_ARM_PIVOT[1] + dx0 * s + dy0 * c + dy_shift
    return rot_deg, dy_shift, wx, wy

def get_keycap_stage_pos(
    quad: list[list[float]] | tuple[tuple[float, float], ...],
    code: str,
    side_hint: str = "left",
) -> tuple[float, float]:
    meta = DESK_KEY_BY_CODE.get(code) or DESK_KEY_BY_CODE["KeyJ" if side_hint == "right" else "KeyF"]
    if len(quad) < 4:
        return (512.0, 845.0)
    uw, vh = float(meta["uw"]), float(meta["vh"])
    u = float(meta["u"]) + (uw * (0.68 if side_hint == "right" else 0.32) if code == "Space" else uw * 0.5)
    v = float(meta["v"]) + vh * (0.44 if code == "Space" else 0.52)
    tl, tr, br, bl = quad[0], quad[1], quad[2], quad[3]
    tx0 = float(tl[0]) + (float(tr[0]) - float(tl[0])) * u
    ty0 = float(tl[1]) + (float(tr[1]) - float(tl[1])) * u
    tx1 = float(bl[0]) + (float(br[0]) - float(bl[0])) * u
    ty1 = float(bl[1]) + (float(br[1]) - float(bl[1])) * u
    return (tx0 + (tx1 - tx0) * v, ty0 + (ty1 - ty0) * v)

VALID_FRAMINGS = ("full", "half", "micro", "capsule")

VALID_KEY_HUD_MODES = ("desk", "compact", "full", "bubble", "hidden")

VALID_EXPRESSIONS = ("auto", "happy", "blink", "cozy", "starry")

VALID_SCENES = ("auto", "casual", "academic", "turbo", "night", "comfort")

VALID_SKINS = ("grown-adult",)

VALID_LANGUAGES = ("auto", "zh", "en")

_LEGACY_SKIN_MAP: dict[str, str] = {
    "auto": "grown-adult",
    "small-chibi": "grown-adult",
    "starry-modest": "grown-adult",
    "starry-academy": "grown-adult",
}

def normalize_skin_id(_skin: Any) -> str:
    return "grown-adult"

def is_hybrid_v6_manifest(manifest: dict[str, Any] | None) -> bool:
    if not isinstance(manifest, dict):
        return False
    if manifest.get("rigModel") == "hybrid-master-v6":
        return True
    return str(manifest.get("rigRevision") or "").startswith("hybrid-master-v6")

PART_HIT_ZONES: tuple[tuple[str, tuple[float, float, float, float], str], ...] = (
    ("ahoge", (0.449, 0.033, 0.539, 0.119), "head"),
    ("star_hairpin", (0.585, 0.165, 0.695, 0.275), "head"),
    ("ear_left", (0.320, 0.051, 0.443, 0.195), "head"),
    ("ear_right", (0.557, 0.045, 0.680, 0.165), "head"),
    ("forehead_bangs", (0.386, 0.117, 0.614, 0.278), "head"),
    ("cheek_left", (0.371, 0.317, 0.454, 0.389), "head"),
    ("cheek_right", (0.546, 0.317, 0.629, 0.389), "head"),
    ("hair_lock_left", (0.289, 0.269, 0.386, 0.625), "head"),
    ("hair_lock_right", (0.614, 0.269, 0.711, 0.625), "head"),
    ("tail", (0.742, 0.435, 0.962, 0.742), "body"),
    ("arm_left", (0.260, 0.560, 0.383, 0.796), "body"),
    ("arm_right", (0.617, 0.560, 0.740, 0.796), "body"),
    ("belly_torso", (0.381, 0.425, 0.619, 0.730), "body"),
    ("keyboard_desk", (0.014, 0.737, 0.986, 0.975), "stage"),
)

PART_TO_LEGACY_REGION: dict[str, str] = {
    "ahoge": "head",
    "star_hairpin": "head",
    "ear_left": "head",
    "ear_right": "head",
    "forehead_bangs": "head",
    "cheek_left": "head",
    "cheek_right": "head",
    "hair_lock_left": "body",
    "hair_lock_right": "body",
    "arm_left": "body",
    "arm_right": "body",
    "keyboard_desk": "body",
    "belly_torso": "belly",
    "tail": "tail",
}

def resolve_language(lang: str | None) -> str:
    val = str(lang or "auto").strip().lower()
    if val in ("zh", "en"):
        return val
    try:
        loc, _ = locale.getlocale()
        if loc and str(loc).lower().startswith("en"):
            return "en"
    except Exception as exc:
        _LOG.debug("Locale detection fallback to zh: %s", exc)
    return "zh"

def resolve_effective_skin(
    plugin_root: Path | str, skin: str = "grown-adult", milestone_id: int | None = None
) -> str:
    return str(SHARED_RULES.get("defaultSkin") or "grown-adult")

def resolve_skin_assets(
    plugin_root: Path | str, skin: str = "auto", milestone_id: int | None = None
) -> tuple[Path, Path]:
    media = Path(plugin_root) / "media"
    mod_w = media / "gemini-cat-atlas.webp"
    mod_p = media / "gemini-cat-atlas.png"
    return (mod_w if mod_w.exists() else mod_p), media / "catRigManifest.js"

IDLE_MICRO_ACTIONS: tuple[dict[str, Any], ...] = (
    {
        "id": "stretch_yawn",
        "label_zh": "伸懒腰打哈欠",
        "label_en": "Stretch & Yawn",
        "duration_sec": 3.4,
        "time_weights": {"morning": 1.6, "afternoon": 1.3, "evening": 1.1, "late_night": 1.7},
        "scene_weights": {"casual": 1.4, "academic": 0.9, "turbo": 0.6, "night": 1.7, "comfort": 1.5},
        "perch_ok": True,
        "whisper_zh": "唔哈——伸个大懒腰充能完毕喵~",
        "whisper_en": "Biiig stretch and yawn~ recharged nya!",
        "pose": {"arm_mode": "stretch", "head_tilt_deg": -5.0, "squint": 0.95, "eye_close": 0.96, "yawn": True},
    },
    {
        "id": "ear_radar",
        "label_zh": "猫耳雷达扫描",
        "label_en": "Ear Radar Sweep",
        "duration_sec": 2.8,
        "time_weights": {"morning": 1.2, "afternoon": 1.2, "evening": 1.3, "late_night": 1.1},
        "scene_weights": {"casual": 1.1, "academic": 1.5, "turbo": 1.6, "night": 1.0, "comfort": 0.8},
        "perch_ok": True,
        "whisper_zh": "动动猫耳雷达，听听主人在敲什么厉害代码喵~",
        "whisper_en": "Ear radar sweeping for awesome code signals nya~",
        "pose": {"arm_mode": "idle", "ear_radar": True, "head_tilt_deg": 7.5, "squint": 0.2},
    },
    {
        "id": "desk_doze",
        "label_zh": "伏案打盹摇晃",
        "label_en": "Desk Doze",
        "duration_sec": 4.2,
        "time_weights": {"morning": 0.6, "afternoon": 1.4, "evening": 1.2, "late_night": 2.1},
        "scene_weights": {"casual": 1.1, "academic": 0.8, "turbo": 0.4, "night": 2.2, "comfort": 1.4},
        "perch_ok": True,
        "whisper_zh": "呼噜…脑袋一点一点的…才没有打盹喵 💤",
        "whisper_en": "Nodding off softly... definitely not sleeping nya 💤",
        "pose": {"arm_mode": "desk_doze", "head_nod": True, "cozy": True, "eye_close": 0.99},
    },
    {
        "id": "sip_milk_tea",
        "label_zh": "捧喝星光奶茶",
        "label_en": "Sip Milk Tea",
        "duration_sec": 3.8,
        "time_weights": {"morning": 0.9, "afternoon": 1.8, "evening": 1.4, "late_night": 1.2},
        "scene_weights": {"casual": 1.5, "academic": 1.1, "turbo": 0.8, "night": 1.0, "comfort": 2.3},
        "perch_ok": True,
        "whisper_zh": "吸溜一口星光珍珠奶茶，甜度满分喵 🧋",
        "whisper_en": "Sipping starry milk tea, sweetness 100% nya 🧋",
        "pose": {"arm_mode": "sip_tea", "happy": True, "blush": 0.82, "prop": "milk_tea"},
    },
    {
        "id": "groom_paw",
        "label_zh": "抬手整理刘海",
        "label_en": "Smooth Cheek & Bangs",
        "duration_sec": 3.2,
        "time_weights": {"morning": 1.7, "afternoon": 1.2, "evening": 1.2, "late_night": 0.9},
        "scene_weights": {"casual": 1.6, "academic": 0.9, "turbo": 0.7, "night": 1.1, "comfort": 1.4},
        "perch_ok": True,
        "whisper_zh": "抬手轻拂脸颊与刘海，时刻保持可爱营业状态喵 ✨",
        "whisper_en": "Brushing cheek & bangs gently to stay cute nya ✨",
        "pose": {"arm_mode": "groom", "head_tilt_deg": 9.5, "happy": True, "blush": 0.80},
    },
    {
        "id": "play_tail",
        "label_zh": "好奇扑拨大尾巴",
        "label_en": "Play With Tail",
        "duration_sec": 3.5,
        "time_weights": {"morning": 1.3, "afternoon": 1.3, "evening": 1.2, "late_night": 0.8},
        "scene_weights": {"casual": 1.7, "academic": 0.7, "turbo": 0.8, "night": 0.9, "comfort": 1.3},
        "perch_ok": True,
        "whisper_zh": "抓到尾巴尖啦~ 毛茸茸的晃起来停不住喵 ♪",
        "whisper_en": "Caught the fluffy tail tip~ wagging non-stop nya ♪",
        "pose": {"arm_mode": "play_tail", "tail_play": True, "happy": True, "head_tilt_deg": 6.5, "gaze": (0.86, 0.34)},
    },
    {
        "id": "catch_star",
        "label_zh": "扑抓漂浮小星星",
        "label_en": "Catch Floating Star",
        "duration_sec": 3.2,
        "time_weights": {"morning": 1.3, "afternoon": 1.2, "evening": 1.6, "late_night": 1.4},
        "scene_weights": {"casual": 1.5, "academic": 1.0, "turbo": 1.2, "night": 1.4, "comfort": 1.3},
        "perch_ok": True,
        "whisper_zh": "咻——扑捉一颗路过的小星星送给主人喵 ✨",
        "whisper_en": "Pounce! Caught a stray little star for you nya ✨",
        "pose": {"arm_mode": "catch_star", "happy": True, "gaze": (-0.65, -0.45), "prop": "star"},
    },
    {
        "id": "chin_rest",
        "label_zh": "单手托腮歪头盯屏",
        "label_en": "Chin Rest Gaze",
        "duration_sec": 3.8,
        "time_weights": {"morning": 1.1, "afternoon": 1.4, "evening": 1.4, "late_night": 1.2},
        "scene_weights": {"casual": 1.2, "academic": 1.8, "turbo": 0.7, "night": 1.3, "comfort": 1.5},
        "perch_ok": True,
        "whisper_zh": "单手托腮认真围观主人写代码，这一行好优雅喵~",
        "whisper_en": "Resting chin on my hand to admire your clean code nya~",
        "pose": {"arm_mode": "chin_rest", "head_tilt_deg": -9.5, "blush": 0.65, "squint": 0.38, "gaze": (-0.18, 0.14)},
    },
    {
        "id": "look_around",
        "label_zh": "左右好奇巡视",
        "label_en": "Curious Look Around",
        "duration_sec": 3.0,
        "time_weights": {"morning": 1.5, "afternoon": 1.3, "evening": 1.1, "late_night": 0.9},
        "scene_weights": {"casual": 1.4, "academic": 1.1, "turbo": 1.2, "night": 0.8, "comfort": 1.0},
        "perch_ok": True,
        "whisper_zh": "左看右看…周围没有 Bug 偷偷冒出来吧喵？",
        "whisper_en": "Scanning left and right... any sneaky bugs around nya?",
        "pose": {"arm_mode": "idle", "look_scan": True, "ear_radar": True},
    },
    {
        "id": "shift_posture",
        "label_zh": "扭扭腰换坐姿",
        "label_en": "Shift Posture",
        "duration_sec": 2.6,
        "time_weights": {"morning": 1.1, "afternoon": 1.4, "evening": 1.2, "late_night": 1.1},
        "scene_weights": {"casual": 1.2, "academic": 1.3, "turbo": 1.0, "night": 1.1, "comfort": 1.2},
        "perch_ok": True,
        "whisper_zh": "挪挪小身子换个舒服角度，久坐记得活动下喵~",
        "whisper_en": "Shifting to a cozy angle—remember to stretch too nya~",
        "pose": {"arm_mode": "idle", "posture_shift": True},
    },
    {
        "id": "count_stars",
        "label_zh": "仰头数星星发呆",
        "label_en": "Count Stars",
        "duration_sec": 3.6,
        "time_weights": {"morning": 0.7, "afternoon": 0.9, "evening": 1.7, "late_night": 2.0},
        "scene_weights": {"casual": 1.3, "academic": 1.2, "turbo": 0.5, "night": 2.0, "comfort": 1.5},
        "perch_ok": True,
        "whisper_zh": "一颗星、两颗星…数着星光灵感就冒出来啦喵 ✨",
        "whisper_en": "One star, two stars... counting constellations for ideas nya ✨",
        "pose": {"arm_mode": "count_stars", "gaze": (0.38, -0.82), "head_tilt_deg": 6.0, "squint": 0.2},
    },
    {
        "id": "peek_master",
        "label_zh": "悄悄探头偷看主人",
        "label_en": "Peek At Master",
        "duration_sec": 3.2,
        "time_weights": {"morning": 1.3, "afternoon": 1.3, "evening": 1.4, "late_night": 1.2},
        "scene_weights": {"casual": 1.5, "academic": 1.1, "turbo": 0.9, "night": 1.3, "comfort": 1.7},
        "perch_ok": True,
        "whisper_zh": "悄悄探头眨眼偷看主人，有没有偷偷累着喵~ ♥",
        "whisper_en": "Peeking with a wink to check if you need a break nya~ ♥",
        "pose": {"arm_mode": "peek", "blush": 0.85, "wink_r": True, "head_tilt_deg": 11.5, "gaze": (-0.12, 0.04)},
    },
    {
        "id": "wipe_keyboard",
        "label_zh": "指尖轻擦键盘",
        "label_en": "Polish Keycaps",
        "duration_sec": 3.4,
        "time_weights": {"morning": 1.5, "afternoon": 1.2, "evening": 1.0, "late_night": 0.7},
        "scene_weights": {"casual": 1.3, "academic": 1.0, "turbo": 1.4, "night": 0.6, "comfort": 1.0},
        "perch_ok": False,
        "whisper_zh": "用纤细指尖和软袖口帮主人把键帽擦得亮晶晶喵 ✨",
        "whisper_en": "Polishing every keycap with soft fingertips & cuffs nya ✨",
        "pose": {"arm_mode": "wipe_kb", "happy": True, "gaze": (0.0, 0.68)},
    },
    {
        "id": "warm_paws",
        "label_zh": "哈气暖暖双手",
        "label_en": "Warm Hands",
        "duration_sec": 3.4,
        "time_weights": {"morning": 1.2, "afternoon": 0.9, "evening": 1.4, "late_night": 1.8},
        "scene_weights": {"casual": 1.1, "academic": 1.0, "turbo": 0.7, "night": 1.8, "comfort": 1.9},
        "perch_ok": True,
        "whisper_zh": "呼~ 把双手捧在一起哈口暖气，暖呼呼的喵 ♡",
        "whisper_en": "Cupping both hands together with a warm puff nya ♡",
        "pose": {"arm_mode": "warm_paws", "cozy": True, "blush": 0.80, "squint": 0.55},
    },
    {
        "id": "music_bob",
        "label_zh": "踩着节拍晃脑袋",
        "label_en": "Music Beat Bob",
        "duration_sec": 3.6,
        "time_weights": {"morning": 1.4, "afternoon": 1.5, "evening": 1.5, "late_night": 1.0},
        "scene_weights": {"casual": 1.7, "academic": 0.9, "turbo": 1.8, "night": 0.9, "comfort": 1.3},
        "perch_ok": True,
        "whisper_zh": "哒哒~ 跟着代码节拍摇摆心情超轻快喵 ♪",
        "whisper_en": "Bobbing along to the coding rhythm nya ♪",
        "pose": {"arm_mode": "music_bob", "music_bob": True, "happy": True},
    },
    {
        "id": "double_blink_daze",
        "label_zh": "连眨两眼放空呆萌",
        "label_en": "Double-Blink Daze",
        "duration_sec": 2.6,
        "time_weights": {"morning": 1.2, "afternoon": 1.3, "evening": 1.2, "late_night": 1.4},
        "scene_weights": {"casual": 1.4, "academic": 1.3, "turbo": 0.8, "night": 1.3, "comfort": 1.2},
        "perch_ok": True,
        "whisper_zh": "眨眨眼…刚才宇宙电波好像闪了一下喵 ✨",
        "whisper_en": "*blink blink* Just caught a cosmic daydream nya ✨",
        "pose": {"arm_mode": "idle", "double_blink": True, "head_tilt_deg": 4.5, "blush": 0.6},
    },
)

IDLE_MICRO_ACTION_BY_ID: dict[str, dict[str, Any]] = {a["id"]: a for a in IDLE_MICRO_ACTIONS}

MILESTONE_STAGES: tuple[dict[str, Any], ...] = (
    {
        "id": 4,
        "min_tokens": 0,
        "name": "Lv.4 银河星咏猫娘",
        "name_en": "Lv.4 Galaxy Star-Chanter",
        "head_scale": 1.0,
        "body_scale": 1.0,
        "ornament": "star_crown",
        "quote": "银河星咏形态喵♡ 无论多大的工程都会陪你走完喵~",
        "quote_en": "Galaxy Star-Chanter form nya♡ I'll see every epic project through with you~",
    },
)

SQUEEZE_QUOTES: tuple[str, ...] = (
    "被挤到桌底啦 (>_<)",
    "点我拉回椅子喵 ✨",
)

SQUEEZE_QUOTES_EN: tuple[str, ...] = (
    "Squeezed under desk (>_<)",
    "Click me back up ✨",
)

HEADPAT_QUOTES: tuple[str, ...] = (
    "呼噜呼噜~ 被主人摸头好开心喵 ✨",
    "唔喵~ 主人摸头的力道刚刚好，本猫都要化掉啦喵 ♡",
    "最喜欢主人的摸头杀啦喵！代码灵感瞬间 +100% 喵 ✨",
    "耳朵都随着主人摸头一抖一抖的喵~ 再多摸两下喵 ♪",
    "被主人摸头充电完成！马上精神百倍继续写代码喵 ⚡",
    "喵呜~ 呆毛也在跟着摸头开心地晃圈圈喵 ✨",
    "今天的工作好辛苦吧？被主人摸头的本猫也会给你加油喵 ♡",
    "软乎乎的头顶只给主人一个人摸头特权喵~ (≧◡≦)",
    "唔呼~ 摸头的时候感觉整片星空都亮起来了喵 ✨",
    "本猫可是很矜持的… 好吧主人摸头就破例多呼噜一会喵 ♪",
    "每次主人摸头，Bug 好像都吓得不敢冒出来了喵 ✨",
    "暖暖的手心摸头超安心的喵~ 今天也陪主人一起冲刺喵 ♥",
)

HEADPAT_QUOTES_EN: tuple[str, ...] = (
    "Purr~ Headpats from you feel the best nya ✨",
    "So cozy nya~ your headpat strength is just right ♡",
    "Headpat combo! Coding inspiration just spiked +100% nya ✨",
    "My cat ears are twitching happily—keep patting nya ♪",
)

BELLY_PET_QUOTES: tuple[str, ...] = (
    "呜喵？！软乎乎的小肚子好痒的啦喵~ 再揉本猫要缩成一团啦 ✨",
    "呀喵！小肚子是猫咪最怕痒的秘密开关喵… 不过主人轻一点可以喵 ♡",
    "呼噜~ 主人手心暖烘烘的，揉小肚子揉得本猫差点打起呼噜喵 ✨",
    "咪呜~ 星空小裙子下面的小肚子被揉得软绵绵的啦喵 ♪",
    "唔噗… 别突然挠小肚子啦喵！双手都要忍不住抱住主人手腕了喵 ♥",
    "肚子那里攒了好多星光和勇气喵~ 被主人一揉全都冒出来啦 ✨",
    "嘿嘿~ 本猫把最信赖的小肚子露给主人揉揉，可不准欺负猫哦喵 ♡",
    "软fufu的小肚子只接受十万伏特温柔揉揉喵~ (*/ω＼*)",
    "哇喵~ 肚子被揉得像刚出炉的舒芙蕾一样松软啦喵 ✨",
    "写代码累了就揉揉本猫的小肚子充能吧喵~ 随时营业中喵 ♥",
    "唔喵哈… 好痒好痒！肚子都要笑出小星星了啦喵 ✨",
    "本猫的小肚子可是特级治愈抱枕喵~ 主人尽情rua一会吧喵 ♡",
)

BELLY_PET_QUOTES_EN: tuple[str, ...] = (
    "Eep nya?! Tummy rubs tickle so much ✨",
    "So warm~ gentle tummy rubs are melting me nya ♡",
    "Belly battery charged with stardust—back to coding nya ♥",
)

TAIL_PET_QUOTES: tuple[str, ...] = (
    "唔喵？！尾巴很敏感的啦~ 不过轻一点的话可以喵… ♡",
    "呀啊！毛茸茸的尾巴尖突然被捉住了喵~ 尾巴都要炸成星云啦 ✨",
    "呜… 主人老是偷偷顺毛本猫的尾巴，尾巴自己都忍不住摇起来了喵 ♪",
    "尾巴那里藏着猫咪的平衡魔法喵~ 轻轻摸尾巴会变幸运哦 ✨",
    "咪呜~ 尾巴被主人顺得滑溜溜亮晶晶的喵 ♥",
    "别拽尾巴尖啦喵！只能像这样从头到尾温柔顺毛尾巴才行喵 ♡",
    "嘿咻~ 尾巴开心地摆成节拍器啦，主人打字速度也跟着变快了喵 ✨",
    "本猫的星空大尾巴可是非卖品，只借给主人摸一会会儿喵~ ♡",
)

TAIL_PET_QUOTES_EN: tuple[str, ...] = (
    "Nya?! The tail tip is sensitive~ gentle strokes only ♡",
    "Fluffy tail caught! It's wagging into a nebula swirl ✨",
    "Tail brushed sleek & starry~ lucky buff active nya ♥",
)

PART_HIT_QUOTES_ZH: dict[str, tuple[str, ...]] = {
    "ahoge": ("呀！呆毛是接收灵感的星光天线，弹起来啦喵 ✨", "噗~ 戳呆毛会收到宇宙代码信号哦喵 ☆"),
    "star_hairpin": ("星光发夹在闪闪发亮呢~ 喜欢这个配色吗喵 ✨", "叮铃！水晶发夹感应到主人的手指啦喵 ◇"),
    "ear_left": ("左边的猫耳一抖一抖~ 主人的指令收到了喵 ♪", "唔喵~ 轻轻捏左耳耳尖好酥麻喵 ♡"),
    "ear_right": ("右边的猫耳雷达启动！捕捉到满满的温柔喵 ♪", "呜… 揉右耳根的话要打呼噜啦喵 ♡"),
    "forehead_bangs": HEADPAT_QUOTES,
    "cheek_left": ("脸颊软软的吧喵~ 被戳出一个小酒窝啦 ♡", "唔呼… 揉左脸颊好害羞，红晕都要溢出屏幕啦喵 ✨"),
    "cheek_right": ("右边脸颊也给你戳戳~ 软绵绵像麻薯一样喵 ♡", "被戳脸颊充电完成！继续陪主人敲代码喵 ✨"),
    "hair_lock_left": ("这缕紫色侧发很好摸吧~ 刚梳理得滑溜溜的喵 ✨", "轻轻绕着左鬓角发丝打圈圈，好放松喵 ♪"),
    "hair_lock_right": ("别弄乱右边的长卷发啦~ 不过主人摸的话可以喵 ♡", "粉紫色的发梢也在泛着星光呢喵 ✨"),
    "tail": TAIL_PET_QUOTES,
    "arm_left": ("左手正乖乖放在键帽上哦~ 牵牵指尖加油喵 ♪", "软乎乎的袖口和手指~ 本猫敲 Left 键超稳的喵 ✨"),
    "arm_right": ("右手随时准备拍飞 Bug 喵~ 击掌击掌 ✨", "握握右手~ 一起把下一段代码写完吧喵 ♡"),
    "belly_torso": BELLY_PET_QUOTES,
    "keyboard_desk": ("哒哒！彩虹键帽跟着节奏亮起来啦喵 ⌨️", "桌垫和机械键盘准备就绪，随时开冲喵 ✨"),
}

PART_HIT_QUOTES_EN: dict[str, tuple[str, ...]] = {
    "ahoge": ("Boing! My ahoge antenna just caught coding inspiration nya ✨",),
    "star_hairpin": ("The crystal star hairpin twinkled at your touch nya ◇",),
    "ear_left": ("Left ear twitch! Signal locked on you nya ♪",),
    "ear_right": ("Right ear radar active~ gentle pets detected nya ♡",),
    "forehead_bangs": HEADPAT_QUOTES_EN,
    "cheek_left": ("Squishy left cheek~ soft as mochi nya ♡",),
    "cheek_right": ("Right cheek poke! Blush meter rising nya ✨",),
    "hair_lock_left": ("Silky lavender side-lock brushed neat just for you nya ✨",),
    "hair_lock_right": ("Careful with the right curls~ though your touch is welcome ♡",),
    "tail": TAIL_PET_QUOTES_EN,
    "arm_left": ("Left hand ready over home row—high five nya ♪",),
    "arm_right": ("Right hand ready to bonk sneaky bugs nya ✨",),
    "belly_torso": BELLY_PET_QUOTES_EN,
    "keyboard_desk": ("Keycaps rippling with stardust—ready to type nya ⌨️",),
}

COMBO_PRIORITY = {
    "ControlLeft": 1,
    "AltLeft": 2,
    "ShiftLeft": 3,
    "Escape": 4,
    "Tab": 5,
}

def _value_noise_1d(x: float, seed: float) -> float:
    i = math.floor(x)
    f = x - i
    # Quintic smoothstep for C2-continuous motion derivatives
    u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0)
    h0 = (math.sin(i * 127.1 + seed * 311.7) * 43758.5453123) % 1.0
    h1 = (math.sin((i + 1) * 127.1 + seed * 311.7) * 43758.5453123) % 1.0
    v0 = h0 * 2.0 - 1.0
    v1 = h1 * 2.0 - 1.0
    return v0 + (v1 - v0) * u

def fbm_noise(t: float, seed: float = 0.0, octaves: int = 3) -> float:
    """Deterministic multi-octave smooth value noise in [-1.0, 1.0] for organic idle motion."""
    total = 0.0
    amp = 1.0
    freq = 1.0
    norm = 0.0
    for oct_idx in range(max(1, int(octaves))):
        total += _value_noise_1d(t * freq, seed + oct_idx * 17.3) * amp
        norm += amp
        amp *= 0.5
        freq *= 2.0
    return total / norm if norm > 0.0 else 0.0

def _exp_blend(current: float, target: float, dt: float, tau_sec: float = 0.075) -> float:
    alpha = 1.0 - math.exp(-max(0.0, dt) / max(1e-4, tau_sec))
    nxt = current + (target - current) * alpha
    if abs(target - nxt) < 1e-4:
        return target
    return nxt

def _get_idle_gesture_arm_mask(idle_action: str, ia_env: float, compact_perch: bool) -> tuple[float, float]:
    if not idle_action or idle_action == "none" or ia_env <= 0.01:
        return (0.0, 0.0)
    t = _clamp(ia_env, 0.0, 1.0)
    m = t * t * (3.0 - 2.0 * t)
    if idle_action in ("stretch_yawn", "warm_paws"):
        return (m, m)
    if idle_action == "desk_doze":
        return (0.0, 0.0) if compact_perch else (m, m)
    if idle_action == "catch_star":
        return (m, 0.0)
    if idle_action in ("chin_rest", "sip_milk_tea", "groom_paw", "play_tail", "peek_master", "count_stars"):
        return (0.0, m)
    return (0.0, 0.0)

def _clamp(val: float, lo: float, hi: float) -> float:
    return lo if val < lo else (hi if val > hi else val)

def _solve_arm_ik_joints(
    arm_meta: dict[str, Any],
    side: str,
    target_x: float,
    target_y: float,
    *,
    hand_tilt_deg: float = 0.0,
    reach_blend: float = 0.0,
    shoulder_offset: tuple[float, float] = (0.0, 0.0),
) -> tuple[dict[str, float], dict[str, Any]]:
    """Solve 2-link analytical IK + wrist orientation into relative joint deltas and world joint coords."""
    sh0 = arm_meta.get("shoulder") or ([398.0, 530.0] if side == "L" else [626.0, 530.0])
    el = arm_meta.get("elbow") or ([328.0, 646.0] if side == "L" else [696.0, 646.0])
    wr = arm_meta.get("wrist") or ([356.0, 764.0] if side == "L" else [668.0, 764.0])
    home = arm_meta.get("keyboardHome") or ([380.0, 818.0] if side == "L" else [644.0, 818.0])

    sh = [float(sh0[0]) + shoulder_offset[0], float(sh0[1]) + shoulder_offset[1]]
    l1_rest = max(20.0, float(arm_meta.get("upperArmLength") or math.hypot(el[0] - sh0[0], el[1] - sh0[1])))
    l2_rest = max(20.0, float(arm_meta.get("forearmLength") or math.hypot(wr[0] - el[0], wr[1] - el[1])))
    l1_reach = max(l1_rest, float(arm_meta.get("upperArmReach") or l1_rest))
    l2_reach = max(l2_rest, float(arm_meta.get("forearmReach") or l2_rest))
    rb = _clamp(reach_blend, 0.0, 1.0)
    l1 = l1_rest + (l1_reach - l1_rest) * rb
    l2 = l2_rest + (l2_reach - l2_rest) * rb

    rest_hand_dx = float(home[0] - wr[0])
    rest_hand_dy = float(home[1] - wr[1])
    hand_len = max(12.0, float(arm_meta.get("handLength") or math.hypot(rest_hand_dx, rest_hand_dy) or 48.0))

    rest_upper_ang = math.atan2(el[1] - sh0[1], el[0] - sh0[0])
    rest_fore_ang = math.atan2(wr[1] - el[1], wr[0] - el[0])
    rest_hand_ang = math.atan2(rest_hand_dy, rest_hand_dx)

    # Shared approachDir back-off: normalize([sideSign * -0.10, 0.995]) rotated by hand_tilt_deg
    side_sign = -1.0 if side == "L" else 1.0
    ax0, ay0 = side_sign * -0.10, 0.995
    alen = math.hypot(ax0, ay0) or 1.0
    ax0 /= alen
    ay0 /= alen
    tilt_rad = math.radians(hand_tilt_deg)
    ct, st = math.cos(tilt_rad), math.sin(tilt_rad)
    approach_x = ax0 * ct - ay0 * st
    approach_y = ax0 * st + ay0 * ct

    want_hand_ang = math.atan2(approach_y, approach_x)
    wx = target_x - approach_x * (hand_len * 0.72)
    wy = target_y - approach_y * (hand_len * 0.72)

    vx = wx - sh[0]
    vy = wy - sh[1]
    min_reach = abs(l1 - l2) + 8.0
    max_reach = l1 + l2 - 2.0
    dist = _clamp(math.hypot(vx, vy), min_reach, max_reach)
    base_ang = math.atan2(vy, vx)
    cos_a = _clamp((l1 * l1 + dist * dist - l2 * l2) / (2.0 * l1 * dist), -1.0, 1.0)
    ang_a = math.acos(cos_a)

    # Outward elbow bend: +a for Left (clockwise in screen Y-down), -a for Right
    upper_ang = base_ang + ang_a if side == "L" else base_ang - ang_a
    ex = sh[0] + math.cos(upper_ang) * l1
    ey = sh[1] + math.sin(upper_ang) * l1
    fore_ang = math.atan2(wy - ey, wx - ex)
    wx_sol = ex + math.cos(fore_ang) * l2
    wy_sol = ey + math.sin(fore_ang) * l2

    def _wrap_deg(rad: float) -> float:
        return math.degrees((rad + math.pi) % (2.0 * math.pi) - math.pi)

    sh_deg = _clamp(_wrap_deg(upper_ang - rest_upper_ang), -48.0, 48.0)
    el_deg = _clamp(_wrap_deg(fore_ang - rest_fore_ang) - sh_deg, -68.0, 68.0)
    wr_deg = _clamp(_wrap_deg(want_hand_ang - rest_hand_ang) - (sh_deg + el_deg), -40.0, 40.0)
    angles = {
        "shoulder_deg": round(sh_deg, 3),
        "elbow_deg": round(el_deg, 3),
        "wrist_deg": round(wr_deg, 3),
    }
    joints = {
        "shoulder": [round(sh[0], 2), round(sh[1], 2)],
        "elbow": [round(ex, 2), round(ey, 2)],
        "wrist": [round(wx_sol, 2), round(wy_sol, 2)],
        "forearm_angle": round(fore_ang, 5),
        "hand_angle": round(want_hand_ang, 5),
        "wrist_deg": round(wr_deg, 3),
    }
    return angles, joints

def _solve_arm_ik(
    arm_meta: dict[str, Any],
    side: str,
    target_x: float,
    target_y: float,
    *,
    hand_tilt_deg: float = 0.0,
    reach_blend: float = 0.0,
) -> dict[str, float]:
    """Solve 2-link analytical IK + wrist orientation into relative joint deltas (degrees)."""
    angles, _ = _solve_arm_ik_joints(
        arm_meta,
        side,
        target_x,
        target_y,
        hand_tilt_deg=hand_tilt_deg,
        reach_blend=reach_blend,
    )
    return angles

_VISEME_VOWEL_HINTS = (
    ("a啊呀哈哇嘛啦巴帕达塔纳拉卡嘎撒擦查沙扎", "a"),
    ("i一衣咪嘻机七西你里比皮低提", "i"),
    ("u呜呼噗咕嘟吐努路哭苏出书朱", "u"),
    ("o哦喔咯波坡摸佛多拖挪罗科锅", "o"),
)

_SPEECH_PAUSE_CHARS = frozenset(" ，。！？、…~—·,.;:!?()[]{}\n\t")

def _char_to_viseme(ch: str) -> str:
    low = ch.lower()
    if low in ("a",):
        return "a"
    if low in ("e", "i"):
        return "i"
    if low in ("u", "w"):
        return "u"
    if low in ("o",):
        return "o"
    for chars, vis in _VISEME_VOWEL_HINTS:
        if low in chars:
            return vis
    cycle = ("a", "i", "o", "u", "a")
    return cycle[ord(ch) % len(cycle)]


from pet_platform import (ALLOWED_KEY_POLL_PROCESSES, COMPANION_RANKS, PetConfigStore, TypingStatsTracker, _WNDENUMPROC, _empty_typing_stats, _get_win_long, _is_meaningful_event, _kernel32, _set_win_long, _setup_win32_apis, _user32, clamp_position, clamp_position_screens, compute_event_total_tokens, compute_input_poll_interval_ms, default_plugin_data_dir, detect_scene_persona, ensure_single_instance_pet, extract_balanced_json_object, format_combo_label, format_compact_tokens, format_companion_rank_whisper, format_duration_ms, format_usd, get_foreground_window_info, get_monitor_rect_for_window, get_process_name_for_pid, get_window_class_name, get_window_dpi_scale, get_window_title, is_allowed_key_poll_foreground, is_error_task_event, is_fullscreen_app_active, is_vk_down, load_rig_manifest, physical_rect_to_logical, pick_cost_mood, pick_latest_task_event, query_user_notification_state, resolve_companion_rank, resolve_milestone_stage, should_auto_squeeze, summarize_today_tasks, sync_lifetime_tokens, write_json_atomic)
from pet_simulation import (KeyBubblePop, KeyTrailItem, RigSimulation, SparkleParticle, SpringValue)
from pet_owner_style import (OwnerStyleStore, PERSONA_MD_FILENAME, PERSONA_SCENES, _DEFAULT_PERSONA_RULES_BODY, _empty_owner_style_profile, _strip_ai_lines_from_persona_md, _write_text_atomic, build_default_persona_markdown, format_owner_mirrored_whisper, parse_persona_markdown, read_agent_state, read_quota_snapshot, request_jump_to_conversation)
