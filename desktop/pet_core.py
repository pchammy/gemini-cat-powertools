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
) -> int:
    """Adaptive FPS cap matching overlay strategy: 4 asleep/capsule, 6 calm idle, 18 pulse, 60 active."""
    fps_cfg = SHARED_RULES.get("idleFps") or {}
    fps_asleep = max(1, int(fps_cfg.get("asleep", 4)))
    fps_calm = max(2, int(fps_cfg.get("calm", 6)))
    fps_pulse = max(6, int(fps_cfg.get("pulse", 18)))
    fps_active = max(30, int(fps_cfg.get("active", 60)))

    if not visible or framing == "capsule" or getattr(sim, "goodnight_phase", "none") == "done":
        return fps_asleep
    if dragging:
        return fps_active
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

# Verified pose_left_tap (viewer-RIGHT arm + painted white wireless mouse) shoulder pivot & rest mouse center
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

# 14 fine-grained hit zones in 1024-normalized coords (strict priority order)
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


def _setup_win32_apis() -> tuple[Any, Any, Any, Any, Any]:
    if sys.platform != "win32" or ctypes is None or wintypes is None:
        return None, None, None, None, None
    user32, kernel32 = ctypes.windll.user32, ctypes.windll.kernel32
    is_64 = ctypes.sizeof(ctypes.c_void_p) == 8
    lp_t = ctypes.c_longlong if is_64 else ctypes.c_long
    get_win_long = user32.GetWindowLongPtrW if (is_64 and hasattr(user32, "GetWindowLongPtrW")) else user32.GetWindowLongW
    set_win_long = user32.SetWindowLongPtrW if (is_64 and hasattr(user32, "SetWindowLongPtrW")) else user32.SetWindowLongW
    get_win_long.argtypes, get_win_long.restype = [wintypes.HWND, ctypes.c_int], lp_t
    set_win_long.argtypes, set_win_long.restype = [wintypes.HWND, ctypes.c_int, lp_t], lp_t
    user32.SetWindowPos.argtypes, user32.SetWindowPos.restype = [wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT], wintypes.BOOL
    user32.GetAsyncKeyState.argtypes, user32.GetAsyncKeyState.restype = [ctypes.c_int], ctypes.c_short
    user32.GetForegroundWindow.argtypes, user32.GetForegroundWindow.restype = [], wintypes.HWND
    user32.GetWindowTextLengthW.argtypes, user32.GetWindowTextLengthW.restype = [wintypes.HWND], ctypes.c_int
    user32.GetWindowTextW.argtypes, user32.GetWindowTextW.restype = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int], ctypes.c_int
    user32.GetWindowRect.argtypes, user32.GetWindowRect.restype = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)], wintypes.BOOL
    user32.GetWindowThreadProcessId.argtypes, user32.GetWindowThreadProcessId.restype = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)], wintypes.DWORD
    user32.PostMessageW.argtypes, user32.PostMessageW.restype = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM], wintypes.BOOL
    wndenumproc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user32.EnumWindows.argtypes, user32.EnumWindows.restype = [wndenumproc, wintypes.LPARAM], wintypes.BOOL
    kernel32.OpenProcess.argtypes, kernel32.OpenProcess.restype = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD], wintypes.HANDLE
    kernel32.QueryFullProcessImageNameW.argtypes, kernel32.QueryFullProcessImageNameW.restype = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)], wintypes.BOOL
    kernel32.WaitForSingleObject.argtypes, kernel32.WaitForSingleObject.restype = [wintypes.HANDLE, wintypes.DWORD], wintypes.DWORD
    kernel32.TerminateProcess.argtypes, kernel32.TerminateProcess.restype = [wintypes.HANDLE, wintypes.UINT], wintypes.BOOL
    kernel32.CloseHandle.argtypes, kernel32.CloseHandle.restype = [wintypes.HANDLE], wintypes.BOOL
    return user32, kernel32, get_win_long, set_win_long, wndenumproc


_user32, _kernel32, _get_win_long, _set_win_long, _WNDENUMPROC = _setup_win32_apis()


def is_vk_down(vk: int) -> bool:
    return bool(_user32 is not None and (_user32.GetAsyncKeyState(vk) & 0x8000) != 0)


def get_window_title(hwnd: int) -> str:
    if _user32 is None or not hwnd or ctypes is None:
        return ""
    length = _user32.GetWindowTextLengthW(hwnd)
    if length <= 0:
        return ""
    buf = ctypes.create_unicode_buffer(length + 2)
    _user32.GetWindowTextW(hwnd, buf, length + 1)
    return buf.value


def get_foreground_window_info() -> tuple[int, str, tuple[int, int, int, int] | None, int]:
    if _user32 is None or ctypes is None or wintypes is None:
        return 0, "", None, 0
    hwnd = _user32.GetForegroundWindow()
    if not hwnd:
        return 0, "", None, 0
    title = get_window_title(hwnd)
    pid = wintypes.DWORD(0)
    _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    rect, fg_rect = wintypes.RECT(), None
    if _user32.GetWindowRect(hwnd, ctypes.byref(rect)):
        w, h = int(rect.right - rect.left), int(rect.bottom - rect.top)
        if w > 0 and h > 0:
            fg_rect = (int(rect.left), int(rect.top), w, h)
    return int(hwnd), title, fg_rect, int(pid.value)


def ensure_single_instance_pet(pid_file: Path) -> None:
    """Gracefully close an earlier verified Gemini Cat Desktop Pet instance if present."""
    pid_file.parent.mkdir(parents=True, exist_ok=True)
    my_pid = os.getpid()
    if pid_file.exists():
        try:
            old_pid = int(pid_file.read_text(encoding="utf-8").strip())
        except Exception:
            old_pid = 0
        if old_pid > 0 and old_pid != my_pid and sys.platform == "win32" and _kernel32 is not None and _user32 is not None and ctypes is not None and wintypes is not None:
            pet_hwnds: list[int] = []

            def _enum_cb(hwnd: int, _lp: int) -> bool:
                wpid = wintypes.DWORD(0)
                _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(wpid))
                if int(wpid.value) == old_pid and get_window_title(hwnd) == "Gemini Cat Desktop Pet":
                    pet_hwnds.append(int(hwnd))
                return True

            _user32.EnumWindows(_WNDENUMPROC(_enum_cb), 0)
            if pet_hwnds:
                for hwnd in pet_hwnds:
                    _user32.PostMessageW(hwnd, 0x0010, 0, 0)
                handle = _kernel32.OpenProcess(0x00101001, False, old_pid)
                if handle:
                    try:
                        if _kernel32.WaitForSingleObject(handle, 600) != 0:
                            buf, size = ctypes.create_unicode_buffer(512), wintypes.DWORD(512)
                            if _kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)) and "python" in Path(buf.value).name.lower():
                                _kernel32.TerminateProcess(handle, 0)
                                time.sleep(0.1)
                    finally:
                        _kernel32.CloseHandle(handle)
    pid_file.write_text(str(my_pid), encoding="utf-8")


def write_json_atomic(path: Path | str, data: Any, *, retries: int = 4) -> bool:
    """Write JSON via unique sibling tmp file with PermissionError retry and cleanup."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.parent / f".{target.name}.{os.getpid()}.{time.monotonic_ns()}.tmp"
    payload = json.dumps(data, ensure_ascii=False, indent=2)
    try:
        tmp.write_text(payload, encoding="utf-8")
        for attempt in range(max(1, int(retries))):
            try:
                tmp.replace(target)
                return True
            except PermissionError:
                if attempt + 1 >= max(1, int(retries)):
                    return False
                time.sleep(0.012 * (attempt + 1))
    except OSError:
        return False
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass
    return False


def physical_rect_to_logical(
    rect: tuple[int, int, int, int] | None, dpr: float = 1.0
) -> tuple[int, int, int, int] | None:
    """Convert Win32 physical pixel rect (x, y, w, h) into Qt logical pixel coordinates."""
    if rect is None:
        return None
    scale = max(1.0, float(dpr or 1.0))
    if abs(scale - 1.0) < 1e-3:
        return rect
    return (
        round(rect[0] / scale),
        round(rect[1] / scale),
        max(1, round(rect[2] / scale)),
        max(1, round(rect[3] / scale)),
    )


def extract_balanced_json_object(raw: str, start: int) -> str | None:
    """Extract a balanced {...} JSON object ignoring braces inside JSON strings."""
    if start < 0 or start >= len(raw) or raw[start] != "{":
        return None
    depth = 0
    in_string = False
    escaped = False
    for idx in range(start, len(raw)):
        ch = raw[idx]
        if in_string:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            continue
        if ch == '"':
            in_string = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return raw[start : idx + 1]
    return None


def load_rig_manifest(manifest_path: str | Path) -> dict[str, Any]:
    """Parse JSON object embedded inside media/catRigManifest.js without executing JS."""
    raw = Path(manifest_path).read_text(encoding="utf-8")
    eq_idx = raw.find("GeminiCatRigManifest")
    start = raw.find("{", eq_idx) if eq_idx != -1 else raw.find("{")
    if start == -1:
        start = raw.find("{")
    if start == -1:
        raise ValueError(f"Could not locate JSON manifest object in {manifest_path}")
    balanced = extract_balanced_json_object(raw, start)
    if balanced is not None:
        return json.loads(balanced)
    end = raw.rfind("}")
    if end <= start:
        raise ValueError(f"Could not locate JSON manifest object in {manifest_path}")
    return json.loads(raw[start : end + 1])


def format_usd(usd: Any) -> str:
    try:
        val = max(0.0, float(usd or 0.0))
    except (TypeError, ValueError):
        val = 0.0
    if val == 0.0:
        return "$0.000"
    if val < 0.001:
        return f"${val:.5f}"
    if val < 0.1:
        return f"${val:.4f}"
    if val < 1.0:
        return f"${val:.3f}"
    return f"${val:.2f}"


def format_duration_ms(ms: Any) -> str:
    try:
        safe = max(0.0, float(ms or 0.0))
    except (TypeError, ValueError):
        safe = 0.0
    if safe < 1000.0:
        return f"{round(safe)}ms"
    total_sec = safe / 1000.0
    if total_sec < 60.0:
        return f"{total_sec:.1f}s"
    mins = int(total_sec // 60)
    secs = round(total_sec % 60)
    if mins < 60:
        if secs == 60:
            return f"{mins + 1}m 0s"
        return f"{mins}m {secs}s"
    hours = mins // 60
    rem_mins = mins % 60
    return f"{hours}h {rem_mins:02d}m"


def format_compact_tokens(tokens: Any) -> str:
    try:
        safe = max(0, round(float(tokens or 0)))
    except (TypeError, ValueError):
        safe = 0
    if safe < 1000:
        return str(safe)
    if safe < 1_000_000:
        s = f"{safe / 1000.0:.1f}"
        if s.endswith(".0"):
            s = s[:-2]
        return f"{s}k"
    s = f"{safe / 1_000_000.0:.2f}".rstrip("0").rstrip(".")
    return f"{s}M"


def pick_cost_mood(usd: Any) -> str:
    try:
        val = float(usd or 0.0)
    except (TypeError, ValueError):
        val = 0.0
    if val <= 0.002:
        return "超省钱喵 ✨"
    if val <= 0.02:
        return "好快好稳喵~"
    return "辛苦啦喵 ♥"


def format_combo_label(pressed_codes: set[str] | list[str] | tuple[str, ...]) -> str:
    valid = [c for c in pressed_codes if c in DESK_KEY_BY_CODE or c in KEY_BY_CODE]
    if not valid:
        return "等待按键"
    ordered = sorted(valid, key=lambda c: (COMBO_PRIORITY.get(c, 99), c))
    return " + ".join(
        (DESK_KEY_BY_CODE.get(c) or KEY_BY_CODE[c])["label"] for c in ordered
    )


def compute_event_total_tokens(event: dict[str, Any]) -> int:
    try:
        total = float(event.get("totalTokens") or 0)
    except (TypeError, ValueError):
        total = 0.0
    if total > 0:
        return round(total)
    try:
        in_tok = float(event.get("inputTokens") or 0)
        cache_tok = float(event.get("cacheReadTokens") or 0)
        out_tok = float(event.get("outputTokens") or 0)
        return max(0, round(in_tok + cache_tok + out_tok))
    except (TypeError, ValueError):
        return 0


def _is_meaningful_event(event: Any) -> bool:
    if not isinstance(event, dict):
        return False
    if compute_event_total_tokens(event) > 0:
        return True
    try:
        return float(event.get("totalCostUsd") or 0.0) > 0.0
    except (TypeError, ValueError):
        return False


def pick_latest_task_event(
    data: dict[str, Any] | None, *, allow_zero_fallback: bool = False
) -> dict[str, Any] | None:
    """Return newest non-zero task-completion event, falling back cleanly if requested."""
    if not isinstance(data, dict):
        return None
    candidates: list[dict[str, Any]] = []
    if isinstance(data.get("lastEvent"), dict):
        candidates.append(data["lastEvent"])
    history = data.get("history")
    if isinstance(history, list):
        seen_ids = {c.get("eventId") for c in candidates if c.get("eventId")}
        for item in history:
            if isinstance(item, dict):
                eid = item.get("eventId")
                if not eid or eid not in seen_ids:
                    candidates.append(item)
                    if eid:
                        seen_ids.add(eid)

    for cand in candidates:
        if _is_meaningful_event(cand):
            return cand
    if allow_zero_fallback and candidates:
        return candidates[0]
    return None


def is_error_task_event(event: dict[str, Any] | None) -> bool:
    """Return True if a task-completion event represents a failure, error, or timeout."""
    if not isinstance(event, dict):
        return False
    if event.get("error"):
        return True
    for key in ("status", "outcome"):
        val = str(event.get(key) or "").strip().lower()
        if val in ("error", "failed", "failure"):
            return True
    reason = str(event.get("terminationReason") or "").strip()
    return bool(reason and _ERROR_REASON_RE.search(reason))


def summarize_today_tasks(
    task_events_data: dict[str, Any] | None, *, now_ts: float | None = None
) -> dict[str, Any]:
    """Summarize today's completed meaningful tasks for the goodnight farewell card."""
    summary: dict[str, Any] = {"task_count": 0, "total_tokens": 0, "total_cost_usd": 0.0}
    if not isinstance(task_events_data, dict):
        return summary

    ref_ts = time.time() if now_ts is None else float(now_ts)
    target_date = datetime.fromtimestamp(ref_ts).date()

    raw_items: list[dict[str, Any]] = []
    if isinstance(task_events_data.get("lastEvent"), dict):
        raw_items.append(task_events_data["lastEvent"])
    history = task_events_data.get("history")
    if isinstance(history, list):
        raw_items.extend(item for item in history if isinstance(item, dict))

    seen_keys: set[str] = set()
    for item in raw_items:
        eid = str(item.get("eventId") or "").strip()
        key = eid or f"{item.get('completedAtMs')}|{item.get('taskTitle')}"
        if key in seen_keys:
            continue
        seen_keys.add(key)

        try:
            ms = float(item.get("completedAtMs") or 0.0)
        except (TypeError, ValueError):
            ms = 0.0
        if not (ms > 0.0):
            continue
        ev_date = datetime.fromtimestamp(ms / 1000.0).date()
        if ev_date != target_date:
            continue

        if not _is_meaningful_event(item):
            continue

        summary["task_count"] += 1
        summary["total_tokens"] += compute_event_total_tokens(item)
        try:
            summary["total_cost_usd"] += max(0.0, float(item.get("totalCostUsd") or 0.0))
        except (TypeError, ValueError):
            pass

    summary["total_cost_usd"] = round(summary["total_cost_usd"], 6)
    return summary


def default_plugin_data_dir() -> Path:
    env_app = os.environ.get("ANTIGRAVITY_APP_DATA_DIR", "").strip()
    if env_app:
        return Path(env_app) / "plugin_data" / "gemini-cat-powertools"
    return Path.home() / ".gemini" / "antigravity" / "plugin_data" / "gemini-cat-powertools"


def clamp_position(
    x: int,
    y: int,
    width: int,
    height: int,
    avail_rect: tuple[int, int, int, int],
) -> tuple[int, int]:
    ax, ay, aw, ah = avail_rect
    max_x = max(ax, ax + aw - width)
    max_y = max(ay, ay + ah - height)
    cx = max(ax, min(int(x), max_x))
    cy = max(ay, min(int(y), max_y))
    return cx, cy


def resolve_milestone_stage(
    lifetime_tokens: int, override_id: int | None = None
) -> dict[str, Any]:
    """Always return the single adult max milestone stage."""
    return dict(MILESTONE_STAGES[-1])


def sync_lifetime_tokens(
    task_events_data: dict[str, Any] | None, config_store: PetConfigStore
) -> tuple[int, dict[str, Any], bool]:
    """Accumulate unseen task-event tokens into PetConfigStore (keeping latest 500 event IDs)."""
    old_tokens = max(0, int(config_store.state.get("lifetime_tokens") or 0))
    counted_ids = [
        str(eid)
        for eid in (config_store.state.get("counted_event_ids") or [])
        if str(eid).strip()
    ]
    counted_set = set(counted_ids)
    override_id = config_store.state.get("milestone_override")
    old_natural_stage = resolve_milestone_stage(old_tokens, override_id=None)

    if not isinstance(task_events_data, dict):
        return old_tokens, resolve_milestone_stage(old_tokens, override_id=override_id), False

    # Process oldest-to-newest so [-500:] preserves the most recent event IDs.
    ordered_events: list[dict[str, Any]] = []
    history = task_events_data.get("history")
    if isinstance(history, list):
        for item in reversed(history):
            if isinstance(item, dict):
                ordered_events.append(item)
    last_ev = task_events_data.get("lastEvent")
    if isinstance(last_ev, dict):
        ordered_events.append(last_ev)

    added_tokens = 0
    ids_changed = False
    for ev in ordered_events:
        eid = str(ev.get("eventId") or "").strip()
        if not eid or eid in counted_set:
            continue
        counted_set.add(eid)
        counted_ids.append(eid)
        ids_changed = True
        added_tokens += compute_event_total_tokens(ev)

    new_tokens = old_tokens + added_tokens
    if added_tokens > 0 or ids_changed:
        config_store.update(
            {
                "lifetime_tokens": new_tokens,
                "counted_event_ids": counted_ids[-500:],
            }
        )

    active_stage = resolve_milestone_stage(new_tokens, override_id=override_id)
    return new_tokens, active_stage, False


def detect_scene_persona(
    event: dict[str, Any] | None,
    *,
    keys_per_5s: int = 0,
    local_hour: int = 12,
    idle_sec: float = 0.0,
    fg_title: str = "",
    recent_complete_sec: float | None = None,
) -> str:
    """Classify active scenario persona ('casual'|'academic'|'turbo'|'night'|'comfort')."""
    ev = event if isinstance(event, dict) else {}
    model = str(ev.get("modelName") or ev.get("model") or "").lower()
    tokens = compute_event_total_tokens(ev) if ev else 0
    try:
        duration_ms = max(0.0, float(ev.get("durationMs") or 0.0))
    except (TypeError, ValueError):
        duration_ms = 0.0
    try:
        cost_usd = max(0.0, float(ev.get("totalCostUsd") or 0.0))
    except (TypeError, ValueError):
        cost_usd = 0.0
    try:
        kps = max(0, int(keys_per_5s or 0))
    except (TypeError, ValueError):
        kps = 0
    try:
        hour = int(local_hour) % 24
    except (TypeError, ValueError):
        hour = 12
    try:
        idle = max(0.0, float(idle_sec or 0.0))
    except (TypeError, ValueError):
        idle = 0.0

    comfort_window_ok = True
    if recent_complete_sec is not None:
        try:
            rc = float(recent_complete_sec)
            comfort_window_ok = 0.0 <= rc <= 25.0
        except (TypeError, ValueError):
            comfort_window_ok = False

    if comfort_window_ok and (cost_usd >= 0.15 or duration_ms >= 120_000):
        return "comfort"
    if kps >= 12:
        return "turbo"
    if hour >= 23 or hour < 5 or idle >= 28.0:
        return "night"

    title_lower = (fg_title or "").lower()
    is_academic_model = bool(_ACADEMIC_MODEL_RE.search(model))
    is_academic_title = any(
        tok in title_lower for tok in ("arxiv", "scholar", "paper", "thesis", "research")
    )
    if is_academic_model or tokens >= 80_000 or duration_ms >= 45_000 or is_academic_title:
        return "academic"
    if _TURBO_MODEL_RE.search(model):
        return "turbo"
    return "casual"


def should_auto_squeeze(
    fg_rect: tuple[int, int, int, int] | list[int] | None,
    avail_rect: tuple[int, int, int, int] | list[int] | None,
    pet_width: float,
    *,
    enabled: bool = True,
    currently_squeezed: bool = False,
) -> bool:
    """Determine whether the pet should squeeze under the desk edge, with width hysteresis."""
    if not enabled or not fg_rect or not avail_rect:
        return False
    if len(fg_rect) != 4 or len(avail_rect) != 4:
        return False
    try:
        fx, _fy, fw, fh = (float(v) for v in fg_rect)
        ax, _ay, aw, ah = (float(v) for v in avail_rect)
    except (TypeError, ValueError):
        return False
    if fw <= 0 or fh <= 0 or aw <= 0 or ah <= 0:
        return False
    if fw >= 1020.0:
        return False
    if fw < 960.0:
        return True
    if currently_squeezed:
        return True
    right_margin = (ax + aw) - (fx + fw)
    _ = pet_width  # Preserved in signature for caller geometry context.
    return right_margin > 240.0


def _empty_typing_stats(date_key: str | None = None) -> dict[str, Any]:
    dk = date_key or datetime.now().strftime("%Y-%m-%d")
    return {
        "version": 1,
        "todayDate": dk,
        "totalChars": 0,
        "todayChars": 0,
        "totalKeystrokes": 0,
        "todayKeystrokes": 0,
        "charCounts": {},
        "todayCharCounts": {},
        "keyCounts": {},
        "todayKeyCounts": {},
        "updatedAt": round(time.time() * 1000),
    }


class TypingStatsTracker:
    """Race-free local key delta buffer syncing via Sidecar HTTP API with atomic file fallback."""

    def __init__(self, data_dir: Path | None = None, sidecar_url: str = "http://127.0.0.1:47121") -> None:
        self.data_dir = Path(data_dir) if data_dir is not None else default_plugin_data_dir()
        self.sidecar_url = sidecar_url.rstrip("/")
        self._buf_chars: dict[str, int] = {}
        self._buf_keys: dict[str, int] = {}
        self._buf_count = 0
        self._last_flush_at = time.monotonic()
        self._file_lock = threading.Lock()
        self._flush_lock = threading.Lock()
        self._flush_threads: set[threading.Thread] = set()

    def is_overlay_active(self) -> bool:
        p = self.data_dir / "overlay-status.json"
        if not p.exists():
            return False
        try:
            st = json.loads(p.read_text(encoding="utf-8"))
            ts = float(st.get("updatedAt") or st.get("ts") or 0.0)
            if ts > 1e12:
                ts /= 1000.0
            if ts > 0.0 and (time.time() - ts) > 15.0:
                return False
            return bool(st.get("overlayAttached") or int(st.get("attachedCount") or 0) > 0 or st.get("mounted"))
        except Exception:
            return False

    def record_key(self, code: str, *, fg_is_antigravity: bool = False) -> None:
        if fg_is_antigravity and self.is_overlay_active():
            return
        self._buf_keys[code] = self._buf_keys.get(code, 0) + 1
        if code.startswith("Key") and len(code) == 4:
            ch = code[3].lower()
            if ch.isalpha():
                self._buf_chars[ch] = self._buf_chars.get(ch, 0) + 1
        self._buf_count += 1

    def wait_pending_flush(self, timeout: float = 1.5) -> None:
        deadline = time.monotonic() + max(0.0, float(timeout))
        while True:
            with self._flush_lock:
                threads = [t for t in self._flush_threads if t.is_alive()]
            if not threads:
                return
            rem = deadline - time.monotonic()
            if rem <= 0:
                return
            threads[0].join(timeout=rem)

    def _deliver_delta(self, payload: dict[str, Any]) -> None:
        try:
            req = urllib.request.Request(
                f"{self.sidecar_url}/api/typing-stats/delta",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=0.25) as resp:
                if 200 <= resp.status < 300:
                    return
        except Exception:
            pass
        self._merge_file_atomic(payload)

    def flush(self, *, force: bool = False) -> bool:
        if force:
            self.wait_pending_flush(timeout=1.5)
        if self._buf_count <= 0:
            return False
        now = time.monotonic()
        if not force and self._buf_count < 8 and (now - self._last_flush_at) < 1.5:
            return False
        payload = {"chars": dict(self._buf_chars), "keys": dict(self._buf_keys), "keyCount": int(self._buf_count)}
        self._buf_chars.clear()
        self._buf_keys.clear()
        self._buf_count = 0
        self._last_flush_at = now
        if force:
            self._deliver_delta(payload)
            return True

        def _bg() -> None:
            try:
                self._deliver_delta(payload)
            finally:
                with self._flush_lock:
                    self._flush_threads.discard(threading.current_thread())

        worker = threading.Thread(target=_bg, daemon=True, name="gcp-typing-flush")
        with self._flush_lock:
            self._flush_threads.add(worker)
        worker.start()
        return True

    def _merge_file_atomic(self, delta: dict[str, Any]) -> dict[str, Any]:
        with self._file_lock:
            today = datetime.now().strftime("%Y-%m-%d")
            p = self.data_dir / "typing-stats.json"
            cur = self._load_stats_unlocked()
            for k, n in (delta.get("chars") or {}).items():
                kl = str(k).lower()
                if len(kl) == 1 and kl.isalpha() and int(n) > 0:
                    cur["charCounts"][kl] = int(cur["charCounts"].get(kl, 0)) + int(n)
                    cur["todayCharCounts"][kl] = int(cur["todayCharCounts"].get(kl, 0)) + int(n)
                    cur["totalChars"] += int(n)
                    cur["todayChars"] += int(n)
            for k, n in (delta.get("keys") or {}).items():
                ks = str(k)
                if ks and int(n) > 0:
                    cur["keyCounts"][ks] = int(cur["keyCounts"].get(ks, 0)) + int(n)
                    cur["todayKeyCounts"][ks] = int(cur["todayKeyCounts"].get(ks, 0)) + int(n)
            kc = max(0, int(delta.get("keyCount") or 0))
            cur["totalKeystrokes"] += kc
            cur["todayKeystrokes"] += kc
            cur["todayDate"] = today
            cur["updatedAt"] = round(time.time() * 1000)
            write_json_atomic(p, cur)
            return cur

    def _load_stats_unlocked(self) -> dict[str, Any]:
        today = datetime.now().strftime("%Y-%m-%d")
        p = self.data_dir / "typing-stats.json"
        if not p.exists():
            return _empty_typing_stats(today)
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
            out = _empty_typing_stats(today)
            if str(raw.get("todayDate") or "") == today:
                out["todayChars"] = max(0, int(raw.get("todayChars") or 0))
                out["todayKeystrokes"] = max(0, int(raw.get("todayKeystrokes") or 0))
                out["todayCharCounts"] = dict(raw.get("todayCharCounts") or {})
                out["todayKeyCounts"] = dict(raw.get("todayKeyCounts") or {})
            out["totalChars"] = max(0, int(raw.get("totalChars") or 0))
            out["totalKeystrokes"] = max(0, int(raw.get("totalKeystrokes") or 0))
            out["charCounts"] = dict(raw.get("charCounts") or {})
            out["keyCounts"] = dict(raw.get("keyCounts") or {})
            return out
        except Exception:
            return _empty_typing_stats(today)

    def load_stats(self) -> dict[str, Any]:
        with self._file_lock:
            return self._load_stats_unlocked()

    def reset_stats(self) -> dict[str, Any]:
        self.wait_pending_flush(timeout=1.5)
        self._buf_chars.clear()
        self._buf_keys.clear()
        self._buf_count = 0
        try:
            req = urllib.request.Request(f"{self.sidecar_url}/api/typing-stats/reset", data=b"{}", method="POST")
            with urllib.request.urlopen(req, timeout=0.25) as resp:
                if 200 <= resp.status < 300:
                    return json.loads(resp.read().decode("utf-8"))
        except Exception:
            pass
        empty = _empty_typing_stats()
        with self._file_lock:
            write_json_atomic(self.data_dir / "typing-stats.json", empty)
        return empty


class PetConfigStore:
    """Persistent user preference & window coordinate store."""

    DEFAULTS: dict[str, Any] = {
        "x": None,
        "y": None,
        "scale": 0.9,
        "scale_compact_migrated": True,
        "scale_half_migrated": True,
        "scale_125_migrated": True,
        "scale_100_migrated": True,
        "scale_09_migrated": True,
        "scale_110_migrated": True,
        "framing": "full",
        "key_hud_mode": "desk",
        "follow_antigravity": False,
        "locked": False,
        "show_key_bubbles": True,
        "show_key_heatmap": False,
        "mouse_tracking": True,
        "skin": "grown-adult",
        "language": "auto",
        "lifetime_tokens": 0,
        "counted_event_ids": [],
        "milestone_override": None,
        "scene_override": "auto",
        "auto_squeeze": True,
        "squeezed": False,
        "privacy_notice_shown": False,
        "privacy_notice_version": 0,
    }

    def __init__(self, path: str | Path | None = None) -> None:
        self.path = (
            Path(path)
            if path is not None
            else default_plugin_data_dir() / "desktop-pet-state.json"
        )
        self.state: dict[str, Any] = self._fresh_defaults()
        self.load()

    @classmethod
    def _fresh_defaults(cls) -> dict[str, Any]:
        out = dict(cls.DEFAULTS)
        out["counted_event_ids"] = []
        return out

    def _snapshot_state(self) -> dict[str, Any]:
        out = dict(self.state)
        out["counted_event_ids"] = list(self.state.get("counted_event_ids") or [])
        return out

    def load(self) -> dict[str, Any]:
        self.state = self._fresh_defaults()
        migrated = False
        try:
            if self.path.exists():
                loaded = json.loads(self.path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    if "skin" in loaded and loaded.get("skin") != "grown-adult":
                        loaded["skin"] = "grown-adult"
                        migrated = True
                    if loaded.get("milestone_override") is not None:
                        loaded["milestone_override"] = None
                        migrated = True
                    if loaded.get("framing") == "compact_perch":
                        loaded["framing"] = "full"
                        migrated = True
                    if not loaded.get("scale_09_migrated"):
                        loaded["scale"] = 0.9
                        loaded["x"] = None
                        loaded["y"] = None
                        loaded["scale_compact_migrated"] = True
                        loaded["scale_half_migrated"] = True
                        loaded["scale_125_migrated"] = True
                        loaded["scale_100_migrated"] = True
                        loaded["scale_09_migrated"] = True
                        loaded["scale_110_migrated"] = True
                        migrated = True
                    elif not loaded.get("scale_110_migrated"):
                        loaded["scale_110_migrated"] = True
                        migrated = True
                    elif not loaded.get("scale_125_migrated"):
                        loaded["scale"] = 1.0
                        loaded["x"] = None
                        loaded["y"] = None
                        loaded["scale_compact_migrated"] = True
                        loaded["scale_half_migrated"] = True
                        loaded["scale_125_migrated"] = True
                        loaded["scale_100_migrated"] = True
                        migrated = True
                    elif not loaded.get("scale_100_migrated"):
                        try:
                            if abs(float(loaded.get("scale", 1.0)) - 1.25) < 1e-3:
                                loaded["scale"] = 1.0
                        except (TypeError, ValueError):
                            loaded["scale"] = 1.0
                        loaded["scale_100_migrated"] = True
                        migrated = True
                    self.update(loaded, persist=False)
        except Exception:
            self.state = self._fresh_defaults()
            migrated = False
        if migrated:
            try:
                self.save()
            except Exception:
                pass
        return self._snapshot_state()

    def update(self, patch: dict[str, Any], *, persist: bool = True) -> dict[str, Any]:
        if not isinstance(patch, dict):
            return self._snapshot_state()
        if "x" in patch:
            self.state["x"] = int(patch["x"]) if patch["x"] is not None else None
        if "y" in patch:
            self.state["y"] = int(patch["y"]) if patch["y"] is not None else None
        if "scale" in patch and patch["scale"] is not None:
            try:
                sc = float(patch["scale"])
                self.state["scale"] = round(max(0.35, min(2.0, sc)), 3)
            except (TypeError, ValueError):
                pass
        if "scale_compact_migrated" in patch:
            self.state["scale_compact_migrated"] = bool(patch["scale_compact_migrated"])
        if "scale_half_migrated" in patch:
            self.state["scale_half_migrated"] = bool(patch["scale_half_migrated"])
        if "scale_125_migrated" in patch:
            self.state["scale_125_migrated"] = bool(patch["scale_125_migrated"])
        if "scale_100_migrated" in patch:
            self.state["scale_100_migrated"] = bool(patch["scale_100_migrated"])
        if "scale_09_migrated" in patch:
            self.state["scale_09_migrated"] = bool(patch["scale_09_migrated"])
        if "scale_110_migrated" in patch:
            self.state["scale_110_migrated"] = bool(patch["scale_110_migrated"])
        if patch.get("framing") in VALID_FRAMINGS:
            self.state["framing"] = patch["framing"]
        if patch.get("key_hud_mode") in VALID_KEY_HUD_MODES:
            self.state["key_hud_mode"] = patch["key_hud_mode"]
        if "follow_antigravity" in patch:
            self.state["follow_antigravity"] = bool(patch["follow_antigravity"])
        if "locked" in patch:
            self.state["locked"] = bool(patch["locked"])
        if "show_key_bubbles" in patch:
            self.state["show_key_bubbles"] = bool(patch["show_key_bubbles"])
        if "show_key_heatmap" in patch:
            self.state["show_key_heatmap"] = bool(patch["show_key_heatmap"])
        if "mouse_tracking" in patch:
            self.state["mouse_tracking"] = bool(patch["mouse_tracking"])
        if "skin" in patch:
            self.state["skin"] = normalize_skin_id(patch["skin"])
        if patch.get("language") in VALID_LANGUAGES:
            self.state["language"] = patch["language"]
        if "lifetime_tokens" in patch and patch["lifetime_tokens"] is not None:
            try:
                self.state["lifetime_tokens"] = max(0, int(patch["lifetime_tokens"]))
            except (TypeError, ValueError):
                pass
        if "counted_event_ids" in patch and isinstance(patch["counted_event_ids"], (list, tuple)):
            deduped: list[str] = []
            seen: set[str] = set()
            for item in patch["counted_event_ids"]:
                eid = str(item).strip()
                if eid and eid not in seen:
                    seen.add(eid)
                    deduped.append(eid)
            self.state["counted_event_ids"] = deduped[-500:]
        if "milestone_override" in patch:
            self.state["milestone_override"] = None
        if patch.get("scene_override") in VALID_SCENES:
            self.state["scene_override"] = patch["scene_override"]
        if "auto_squeeze" in patch:
            self.state["auto_squeeze"] = bool(patch["auto_squeeze"])
        if "squeezed" in patch:
            self.state["squeezed"] = bool(patch["squeezed"])
        if persist:
            self.save()
        return self._snapshot_state()

    def save(self) -> None:
        write_json_atomic(self.path, self.state)


@dataclass
class SpringValue:
    pos: float = 0.0
    vel: float = 0.0

    def step(self, target: float, stiffness: float, damping: float, dt: float) -> float:
        acc = (target - self.pos) * stiffness - self.vel * damping
        self.vel += acc * dt
        self.pos += self.vel * dt
        return self.pos


@dataclass
class SparkleParticle:
    x: float
    y: float
    vx: float
    vy: float
    size: float
    rot: float
    palette: int
    dur: float
    age: float = 0.0


@dataclass
class KeyTrailItem:
    code: str
    side: str
    start_t: float
    end_t: float | None = None


@dataclass
class KeyBubblePop:
    label: str
    side: str
    start_t: float
    x_norm: float
    y_norm: float
    dur: float = 1.4


class RigSimulation:
    """60fps animation, gaze, key-tap, camera framing & particle state matching live2dRig.js."""

    IDLE_LOUNGE_SEC = 28.0

    def __init__(self, manifest: dict[str, Any]) -> None:
        self.set_manifest(manifest)

        self.t = 0.0
        self.last_activity_at = 0.0
        self.look_x = 0.0
        self.look_y = 0.0
        self.target_look_x = 0.0
        self.target_look_y = 0.0
        self.prev_look_x = 0.0

        self.pressed_codes: set[str] = set()
        self.extended_pressed_codes: set[str] = set()
        self.desk_active_keys: list[str] = []
        self.recent_typed_text: str = ""
        self.hit_counts: dict[str, int] = {}
        self.total_presses = 0
        self.trails: list[KeyTrailItem] = []
        self.key_bubbles: list[KeyBubblePop] = []

        self.left_down = False
        self.right_down = False
        self.left_tap_pulse = 0.0
        self.right_tap_pulse = 0.0
        self.left_tap_hold_until = -10.0
        self.right_tap_hold_until = -10.0
        self._space_hand_toggle = False
        self._space_active_side = "left"

        self.expression_override = "auto"
        self.expression_until = -10.0
        self.happy_until = -10.0
        self.headpat_until = -10.0
        self.tail_pet_until = -10.0
        self.belly_pet_until = -10.0
        self.whisper_text = ""
        self.whisper_kind = "normal"
        self.whisper_until = -10.0
        self._whisper_started_at = -10.0

        self.next_blink_at = 2.6
        self.blink_start = -10.0
        self._double_blink_pending_at: float | None = None
        self.next_twitch_at = 4.2
        self.twitch_side = "left"
        self.twitch_start = -10.0

        self.hair_back_spring = SpringValue()
        self.hair_back_y_spring = SpringValue()
        self.bangs_x_spring = SpringValue()
        self.bangs_y_spring = SpringValue()
        self.lock_l_spring = SpringValue()
        self.lock_l_y_spring = SpringValue()
        self.lock_r_spring = SpringValue()
        self.lock_r_y_spring = SpringValue()
        self.ahoge_spring = SpringValue()
        self.ahoge_y_spring = SpringValue()
        # 27-node coupled 2D spring-pendulum hair chains (3+2+2+2+1+1+4+4+4+4 = 27)
        self._hair_chain_specs: dict[str, tuple[int, float, float, float]] = {
            # (node_count, stiffness, zeta[0.42..0.55], drag_factor[0.10..0.25])
            "ahoge": (3, 155.0, 0.44, 0.24),
            "bangsL": (2, 185.0, 0.52, 0.14),
            "bangsC": (2, 195.0, 0.54, 0.12),
            "bangsR": (2, 185.0, 0.52, 0.14),
            "bunL": (1, 145.0, 0.50, 0.15),
            "bunR": (1, 145.0, 0.50, 0.15),
            "lockL": (4, 128.0, 0.46, 0.21),
            "lockR": (4, 128.0, 0.46, 0.21),
            "flowL": (4, 96.0, 0.43, 0.24),
            "flowR": (4, 96.0, 0.43, 0.24),
        }
        self._hair_chains: dict[str, list[list[float]]] = {
            name: [[0.0, 0.0, 0.0, 0.0] for _ in range(cnt)]
            for name, (cnt, _, _, _) in self._hair_chain_specs.items()
        }
        self._prev_head_rot_deg = 0.0
        self.ear_l_spring = SpringValue()
        self.ear_r_spring = SpringValue()
        self.hairpin_spring = SpringValue()
        self.cheek_l_spring = SpringValue()
        self.cheek_r_spring = SpringValue()
        self.arm_l_spring = SpringValue()
        self.arm_r_spring = SpringValue()
        self.kb_tap_spring = SpringValue()
        self.chair_bounce_spring = SpringValue()
        self.belly_spring = SpringValue()
        self.squash_x_spring = SpringValue()
        self.squash_y_spring = SpringValue()
        self.tail_wag_boost_until = -10.0
        self.ear_blush_until = -10.0
        self.language = "auto"
        self.mouse_tracking = True
        self._last_head_tx = 0.0
        self._last_head_ty = 0.0
        self.cute_fists_until = -10.0
        self.cute_fists_mix = 0.0
        self.fish_phase = "none"
        self.fish_elapsed = 0.0
        self.fish_progress = 0.0
        self.fish_bites = 0
        self.fish_crumbs: list[dict[str, Any]] = []
        self._fish_bloom_triggered = False
        self._tail_angle_springs = [SpringValue() for _ in range(5)]
        self._tail_x_springs = [SpringValue() for _ in range(5)]
        self._tail_y_springs = [SpringValue() for _ in range(5)]
        self.tail_chain: list[list[float]] = [[0.0, 0.0, 0.0] for _ in range(5)]

        # Smooth crossfade state machine weights & lip-sync state
        self.happy_mix = 0.0
        self.cozy_mix = 0.0
        self.blush_mix = 0.38
        self.squint_mix = 0.0
        self.brow_y = 0.0
        self.typing_mix = 0.0
        self.mouth_viseme = "closed"
        self.mouth_open_y = 0.0
        self.mouth_form = 0.25

        # 2D head acceleration, drag inertia, walk cycle & 3-joint arms
        self._prev_head_tx = 0.0
        self._prev_head_ty = 0.0
        self._prev_head_vx = 0.0
        self._prev_head_vy = 0.0
        self._drag_vel_x = 0.0
        self._drag_vel_y = 0.0
        self._drag_active_until = -10.0
        self.compact_perch = False
        self.walk_stride_phase = 0.0
        self.hip_sway = 0.0
        self.arm_swing = 0.0

        l_idle = self.arm_kinematics["L"]["idleTarget"]
        r_idle = self.arm_kinematics["R"]["idleTarget"]
        self._left_hand_target = [float(l_idle[0]), float(l_idle[1])]
        self._right_hand_target = [float(r_idle[0]), float(r_idle[1])]
        self._left_key_target: tuple[float, float] | None = None
        self._right_key_target: tuple[float, float] | None = None
        self._left_tap_code: str | None = None
        self._right_tap_code: str | None = None
        self._left_tap_start_t = -10.0
        self._right_tap_start_t = -10.0
        self._left_linger_until = -10.0
        self._right_linger_until = -10.0
        self._key_press_start: dict[str, float] = {}
        self._tap_depth_l = 0.0
        self._tap_depth_r = 0.0
        self.last_typing_at = -10.0
        self.last_typed_side = "left"
        self._last_typed_code_by_side: dict[str, str | None] = {"left": None, "right": None}
        self.typing_posture_mix = 0.0
        self.typing_focus_mix = 0.0
        self.typing_gaze_smooth_x = 0.0
        self.mouse_grab_mix = 0.0
        self.mouse_sweep_x = 0.0
        self.mouse_sweep_y = 0.0
        self.mouse_tilt_deg = 0.0
        self.mouse_click_flash = 0.0
        self.mouse_active_until = -10.0
        self._last_right_typing_at = -10.0
        self._mouse_prev_sweep_x = 0.0
        self._mouse_prev_sweep_y = 0.0
        self._left_center_reach = 0.0
        self._right_center_reach = 0.0
        self._left_active_key_code: str | None = None
        self._right_active_key_code: str | None = None
        self.key_press_anim: dict[str, float] = {}
        self.fingers: dict[str, list[dict[str, Any]]] = {
            "left": [{"x": 400.0 + i * 16.0, "y": 845.0, "press": 0.0, "lift": 0.0, "code": HOME_FINGER_KEYS["left"][i], "active": False} for i in range(5)],
            "right": [{"x": 545.0 + i * 16.0, "y": 845.0, "press": 0.0, "lift": 0.0, "code": HOME_FINGER_KEYS["right"][i], "active": False} for i in range(5)],
        }
        self.left_arm_pose: dict[str, float] = {
            "shoulder_deg": 0.0,
            "elbow_deg": 0.0,
            "wrist_deg": 0.0,
            "tap_depth": 0.0,
            "target_x": float(l_idle[0]),
            "target_y": float(l_idle[1]),
        }
        self.right_arm_pose: dict[str, float] = {
            "shoulder_deg": 0.0,
            "elbow_deg": 0.0,
            "wrist_deg": 0.0,
            "tap_depth": 0.0,
            "target_x": float(r_idle[0]),
            "target_y": float(r_idle[1]),
        }
        self.arm_joints: dict[str, dict[str, Any]] = {
            "L": {
                "shoulder": [float(v) for v in self.arm_kinematics["L"]["shoulder"][:2]],
                "elbow": [float(v) for v in self.arm_kinematics["L"]["elbow"][:2]],
                "wrist": [float(v) for v in self.arm_kinematics["L"]["wrist"][:2]],
                "forearm_angle": 0.0,
                "hand_angle": 0.0,
                "wrist_deg": 0.0,
                "alpha": 1.0,
            },
            "R": {
                "shoulder": [float(v) for v in self.arm_kinematics["R"]["shoulder"][:2]],
                "elbow": [float(v) for v in self.arm_kinematics["R"]["elbow"][:2]],
                "wrist": [float(v) for v in self.arm_kinematics["R"]["wrist"][:2]],
                "forearm_angle": 0.0,
                "hand_angle": 0.0,
                "wrist_deg": 0.0,
                "alpha": 1.0,
            },
        }

        # 16 idle micro-actions scheduler
        self.idle_action = "none"
        self._idle_action_start = -10.0
        self._idle_action_dur = 0.0
        self.idle_action_progress = 0.0
        self._next_idle_action_at = 9.0
        self._last_idle_action_id = ""
        self._idle_double_blink_done = False
        self._quote_bags: dict[str, list[str]] = {}
        self._last_picked_quote: dict[str, str] = {}

        self.camera_preset = "full"
        full_cam = self.cameras.get("full", {"scale": 1.0, "centerX": 512.0, "centerY": 520.0})
        self.cur_scale = float(full_cam["scale"])
        self.cur_cx = float(full_cam["centerX"])
        self.cur_cy = float(full_cam["centerY"])
        self.target_cam = dict(full_cam)

        self.sparkles: list[SparkleParticle] = []
        self._streak_count = 0
        self._last_key_down_t = -10.0
        self._last_streak_whisper_t = -20.0
        self._key_press_timestamps: list[float] = []
        self._was_cozy_idle = False

        # v3 Entrance choreography (steady 'live' by default for backward compatibility)
        self._entrance_active = False
        self.entrance_elapsed = 3.65
        self.entrance_phase = "live"
        self.cat_visible = True
        self.entrance_offset_x = 0.0
        self.entrance_hop_y = 0.0
        self._entrance_triggered_walk = True
        self._entrance_triggered_sit = True
        self._entrance_triggered_zoom = True

        # v3 Wholesome milestones, scene persona & squeezed edge state
        self.milestone: dict[str, Any] = resolve_milestone_stage(0)
        self.evolution_flash = 0.0
        self.scene_override = "auto"
        self.active_scene = "casual"
        self.squeezed = False
        self.squeeze_progress = 0.0
        self.squeeze_quote = ""
        self._squeeze_quote_idx = 0

        # v3.1 #1 Cursor chase & dizzy swirl
        self._cursor_prev_pos: tuple[float, float] | None = None
        self._cursor_prev_angle: float | None = None
        self._cursor_fast_sec = 0.0
        self._cursor_spin_rad = 0.0
        self.chase_until = -10.0
        self.proximity_chase_until = -10.0
        self.claw_slash_start = -10.0
        self.claw_slash_side = "left"
        self.dizzy_until = -10.0
        self.cursor_target_bx = 220.0
        self.cursor_target_by = 320.0
        self.reach_mix = 0.0
        self.reach_grab_phase = 0.0
        self.reach_grab_curl = 0.0
        self.qa_grab_phase: float | None = None

        # v3.1 #2 Error red-bug radar & desktop slap (anchored directly on bugHome [650, 825])
        self.bug_phase = "none"
        self.bug_elapsed = 0.0
        self.bug_x = self._bug_home[0]
        self.bug_y = self._bug_home[1]
        self.bug_progress = 0.0
        self.bug_error_hint = ""
        self._bug_slap_triggered = False
        self._bug_victory_triggered = False
        self.active_work_sec = 0.0

        # v3.1 #10 Goodnight farewell ritual
        self.goodnight_phase = "none"
        self.goodnight_elapsed = 0.0
        self.goodnight_alpha = 1.0
        self.goodnight_summary: dict[str, Any] = {
            "task_count": 0,
            "total_tokens": 0,
            "total_cost_usd": 0.0,
        }
        self.goodnight_finished = False
        self._goodnight_wave_whispered = False

    def set_manifest(self, manifest: dict[str, Any]) -> None:
        self.manifest = manifest or {}
        self.is_hybrid_v6 = is_hybrid_v6_manifest(self.manifest)
        self.rig_model = str(
            self.manifest.get("rigModel")
            or ("hybrid-master-v6" if self.is_hybrid_v6 else "artmesh-v5")
        )
        base = self.manifest.get("baseSize") or [1024, 1024]
        self.base_w = float(base[0])
        self.base_h = float(base[1])
        self.cameras = dict(self.manifest.get("cameras") or {})
        self.cameras.setdefault("full", {"scale": 1.0, "centerX": 512.0, "centerY": 520.0})
        self.cameras.setdefault("half", {"scale": 1.04, "centerX": 512.0, "centerY": 514.0})
        self.cameras.setdefault("micro", {"scale": 1.98, "centerX": 512.0, "centerY": 274.0})
        self.cameras.setdefault("compact_perch", {"scale": 1.38, "centerX": 512.0, "centerY": 372.0})
        self.head_region = tuple(float(v) for v in (self.manifest.get("headRegion") or [0.37, 0.03, 0.62, 0.27])[:4])
        self.tail_region = tuple(float(v) for v in (self.manifest.get("tailRegion") or [0.74, 0.43, 0.98, 0.75])[:4])
        self.belly_region = tuple(float(v) for v in (self.manifest.get("bellyRegion") or [0.37, 0.45, 0.63, 0.74])[:4])
        self.chair_region = tuple(float(v) for v in (self.manifest.get("chairRegion") or [0.20, 0.24, 0.82, 0.74])[:4])
        raw_zones = self.manifest.get("partHitZones")
        if isinstance(raw_zones, (list, tuple)) and len(raw_zones) > 0:
            parsed_zones: list[tuple[str, tuple[float, float, float, float], str]] = []
            for z in raw_zones:
                if isinstance(z, (list, tuple)) and len(z) >= 3 and isinstance(z[1], (list, tuple)) and len(z[1]) >= 4:
                    b = z[1]
                    parsed_zones.append((str(z[0]), (float(b[0]), float(b[1]), float(b[2]), float(b[3])), str(z[2])))
            self.part_hit_zones: tuple[tuple[str, tuple[float, float, float, float], str], ...] = tuple(parsed_zones) if parsed_zones else PART_HIT_ZONES
        else:
            self.part_hit_zones = PART_HIT_ZONES
        self.iris_travel = self.manifest.get("irisTravel") or {"maxX": 2.9, "maxY": 2.1}
        anchors = self.manifest.get("sparkleAnchors") or {}
        self.anchor_head = anchors.get("head") or [504.0, 118.0]
        self.anchor_tail = anchors.get("tail") or [885.0, 575.0]
        self.anchor_left_hand = anchors.get("leftHand") or [254.0, 468.0]
        self.anchor_right_hand = anchors.get("rightHand") or [348.0, 492.0]
        self.orbit_stars = anchors.get("orbitStars") or []
        geom = self.manifest.get("geometry") or {}
        na = geom.get("neckAnchor") or [512.0, 418.0]
        ha = geom.get("hipAnchor") or [512.0, 745.0]
        self.neck_anchor = (float(na[0]), float(na[1]))
        self.hip_anchor = (float(ha[0]), float(ha[1]))
        self.mid_x = float(geom.get("midX") or self.neck_anchor[0] or (self.base_w * 0.5))
        self.crown_y = float(geom.get("crownY") or 160.0)
        self.desk_cut_y = float(geom.get("deskCutY") or 724.0)
        self.belly_center = (
            (self.belly_region[0] + self.belly_region[2]) * 0.5 * self.base_w,
            (self.belly_region[1] + self.belly_region[3]) * 0.5 * self.base_h,
        )
        self.desk_kb_quad = tuple(
            tuple(float(v) for v in pt)
            for pt in (geom.get("deskKbQuad") or [[292.0, 796.0], [732.0, 796.0], [758.0, 894.0], [266.0, 894.0]])
        )
        raw_arms = self.manifest.get("armKinematics") or {}
        self.arm_kinematics: dict[str, dict[str, Any]] = {
            "L": raw_arms.get("L")
            or {
                "shoulder": [398.0, 530.0],
                "elbow": [328.0, 646.0],
                "wrist": [356.0, 764.0],
                "upperArmLength": 135.5,
                "forearmLength": 121.3,
                "handLength": 62.8,
                "idleTarget": [298.0, 796.0],
                "keyboardHome": [380.0, 818.0],
            },
            "R": raw_arms.get("R")
            or {
                "shoulder": [626.0, 530.0],
                "elbow": [696.0, 646.0],
                "wrist": [668.0, 764.0],
                "upperArmLength": 135.5,
                "forearmLength": 121.3,
                "handLength": 62.8,
                "idleTarget": [726.0, 796.0],
                "keyboardHome": [644.0, 818.0],
            },
        }
        raw_tail_spine = self.manifest.get("tailSpine") or [
            [798.0, 695.0],
            [890.0, 710.0],
            [940.0, 620.0],
            [924.0, 535.0],
            [854.0, 492.0],
        ]
        self.tail_spine: list[tuple[float, float]] = [
            (float(pt[0]), float(pt[1])) for pt in raw_tail_spine[:5]
        ]
        while len(self.tail_spine) < 5:
            self.tail_spine.append(self.tail_spine[-1] if self.tail_spine else (850.0, 550.0))
        bug_home = geom.get("bugHome") or [650.0, 825.0]
        self._bug_home = (float(bug_home[0]), float(bug_home[1]))
        if hasattr(self, "camera_preset"):
            cam = self.cameras.get(self.camera_preset) or self.cameras["full"]
            self.target_cam = {
                "scale": float(cam["scale"]),
                "centerX": float(cam["centerX"]),
                "centerY": float(cam["centerY"]),
            }

    def set_camera_preset(self, preset: str, *, instant: bool = False) -> None:
        key = preset if preset in ("full", "half", "micro", "compact_perch") else "full"
        self.camera_preset = key
        cam = self.cameras.get(key) or self.cameras["full"]
        self.target_cam = {
            "scale": float(cam["scale"]),
            "centerX": float(cam["centerX"]),
            "centerY": float(cam["centerY"]),
        }
        if instant:
            self.cur_scale = self.target_cam["scale"]
            self.cur_cx = self.target_cam["centerX"]
            self.cur_cy = self.target_cam["centerY"]

    def set_compact_perch(self, enabled: bool) -> None:
        flag = bool(enabled)
        self.compact_perch = flag
        if flag:
            self.set_camera_preset("compact_perch")
        elif self.camera_preset == "compact_perch":
            self.set_camera_preset("half")

    def feed_drag_velocity(self, vx: float, vy: float) -> None:
        cvx = _clamp(float(vx), -2400.0, 2400.0)
        cvy = _clamp(float(vy), -2400.0, 2400.0)
        self._drag_vel_x = cvx
        self._drag_vel_y = cvy
        self._drag_active_until = self.t + 0.12
        self.hair_back_spring.vel -= cvx * 0.035
        self.hair_back_y_spring.vel -= cvy * 0.030
        self.lock_l_spring.vel -= cvx * 0.025
        self.lock_r_spring.vel -= cvx * 0.025
        self.ahoge_spring.vel -= cvx * 0.045
        for idx, sp_x in enumerate(self._tail_x_springs):
            sp_x.vel -= cvx * (0.015 + idx * 0.008)
            self._tail_y_springs[idx].vel -= cvy * (0.015 + idx * 0.008)

    def trigger_drag_release(self) -> None:
        speed = math.hypot(self._drag_vel_x, self._drag_vel_y)
        self._drag_vel_x = 0.0
        self._drag_vel_y = 0.0
        self._drag_active_until = -10.0
        bounce = min(1.8, 0.75 + speed / 1200.0)
        self.squash_y_spring.vel -= 1.65 * bounce
        self.squash_x_spring.vel += 1.35 * bounce
        self.chair_bounce_spring.vel -= 75.0 * bounce
        self.ahoge_spring.vel -= 95.0 * bounce

    def _cancel_idle_action(self) -> None:
        self.idle_action = "none"
        self._idle_action_start = -10.0
        self._idle_action_dur = 0.0
        self.idle_action_progress = 0.0
        self._idle_double_blink_done = False

    def trigger_idle_action(self, action_id: str | None = None, *, whisper: bool = True) -> str:
        chosen: dict[str, Any] | None = (
            IDLE_MICRO_ACTION_BY_ID.get(str(action_id)) if action_id else None
        )
        if chosen is None:
            hour = datetime.now().hour
            if 6 <= hour < 12:
                tod = "morning"
            elif 12 <= hour < 18:
                tod = "afternoon"
            elif 18 <= hour < 23:
                tod = "evening"
            else:
                tod = "late_night"
            scene = (
                self.scene_override
                if self.scene_override != "auto"
                else self.active_scene
            )
            candidates = [
                a
                for a in IDLE_MICRO_ACTIONS
                if (not self.compact_perch or a.get("perch_ok", True))
                and a["id"] != self._last_idle_action_id
            ] or list(IDLE_MICRO_ACTIONS)
            weights = [
                max(
                    0.05,
                    float(a["time_weights"].get(tod, 1.0))
                    * float(a["scene_weights"].get(scene, 1.0)),
                )
                for a in candidates
            ]
            chosen = random.choices(candidates, weights=weights, k=1)[0]

        self.idle_action = str(chosen["id"])
        self._last_idle_action_id = self.idle_action
        self._idle_action_start = self.t
        self._idle_action_dur = max(0.8, float(chosen["duration_sec"]))
        self.idle_action_progress = 0.0
        self._idle_double_blink_done = False
        self._next_idle_action_at = self.t + self._idle_action_dur + 7.5 + random.random() * 6.5

        pose = chosen.get("pose") or {}
        if pose.get("double_blink"):
            self.blink_start = self.t
            self._double_blink_pending_at = self.t + 0.24
        if pose.get("prop") == "star":
            self.spawn_sparkles(self.anchor_head[0] - 85.0, self.anchor_head[1] + 55.0, count=6, speed=40.0)
        elif pose.get("tail_play"):
            self.spawn_sparkles(self.anchor_tail[0], self.anchor_tail[1], count=5, speed=38.0)

        if whisper:
            wtxt = chosen["whisper_en"] if self._resolved_lang() == "en" else chosen["whisper_zh"]
            self.set_whisper(str(wtxt), min(3.4, self._idle_action_dur), "happy" if pose.get("happy") else "cozy")
        if pose.get("tail_play"):
            self.tail_wag_boost_until = max(self.tail_wag_boost_until, self.t + self._idle_action_dur)
        return self.idle_action

    def _resolved_lang(self) -> str:
        return resolve_language(self.language)

    def _tr(self, zh: str, en: str) -> str:
        return en if self._resolved_lang() == "en" else zh

    def set_language(self, lang: str) -> None:
        if lang in VALID_LANGUAGES:
            self.language = lang

    def set_mouse_tracking(self, enabled: bool) -> None:
        self.mouse_tracking = bool(enabled)
        if not self.mouse_tracking:
            self.set_target_gaze(0.0, 0.0)
            self.proximity_chase_until = -10.0
            self.mouse_active_until = -10.0
            self.mouse_click_flash = 0.0

    def trigger_cute_fist_pose(self, duration_sec: float = 3.2) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.cute_fists_until = max(self.cute_fists_until, self.t + max(1.0, float(duration_sec)))
        self.happy_until = max(self.happy_until, self.cute_fists_until)
        self.cheek_l_spring.vel += 65.0
        self.cheek_r_spring.vel += 65.0
        self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1] + 24.0, count=8, speed=46.0)
        self.set_whisper(self._tr("举高双拳给主人加油打气喵 (ง •̀_•́)ง ✨", "Both fists up! Cheering you on nya (ง •̀_•́)ง ✨"), 3.0, "happy")

    def trigger_starlight_fish_feast(self) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.fish_phase = "portal"
        self.fish_elapsed = 0.0
        self.fish_progress = 0.0
        self.fish_bites = 0
        self.fish_crumbs = []
        self._fish_bloom_triggered = False
        self.happy_until = max(self.happy_until, self.t + 3.8)
        self.spawn_sparkles(self.anchor_head[0] + 90.0, self.anchor_head[1] - 40.0, count=7, speed=48.0)
        self.set_whisper(self._tr("哇喵！星光传送门召唤出香喷喷小鱼干啦 ✨🐟", "Yay nya! A starry portal summoned crispy fish treats ✨🐟"), 3.4, "happy")

    def set_fish_feast_snapshot(self, phase: str, progress: float = 0.5) -> None:
        p = max(0.0, min(1.0, float(progress)))
        if phase == "portal":
            self.fish_elapsed = p * 0.70
        elif phase == "glide":
            self.fish_elapsed = 0.70 + p * 0.80
        elif phase == "munch":
            self.fish_elapsed = 1.50 + p * 1.40
        elif phase == "bloom":
            self.fish_elapsed = 2.90 + p * 0.90
        else:
            self.fish_phase = "none"
            self.fish_elapsed = 0.0
            self.fish_progress = 0.0
            self.fish_bites = 0
            self.fish_crumbs = []
            return
        self._sync_fish_feast_state(trigger_events=False)

    def _sync_fish_feast_state(self, *, trigger_events: bool) -> None:
        el = self.fish_elapsed
        if el < 0.70:
            self.fish_phase = "portal"
            self.fish_progress = max(0.0, min(1.0, el / 0.70))
            self.fish_bites = 0
        elif el < 1.50:
            self.fish_phase = "glide"
            self.fish_progress = max(0.0, min(1.0, (el - 0.70) / 0.80))
            self.fish_bites = 0
        elif el < 2.90:
            self.fish_phase = "munch"
            self.fish_progress = max(0.0, min(1.0, (el - 1.50) / 1.40))
            self.fish_bites = min(3, int(self.fish_progress * 3.4))
            self.happy_until = max(self.happy_until, self.t + 0.5)
        elif el < 3.80:
            self.fish_phase = "bloom"
            self.fish_progress = max(0.0, min(1.0, (el - 2.90) / 0.90))
            self.fish_bites = 3
            if trigger_events and not self._fish_bloom_triggered:
                self._fish_bloom_triggered = True
                self.tail_wag_boost_until = max(self.tail_wag_boost_until, self.t + 2.2)
                self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1] - 10.0, count=10, speed=54.0)
                self.set_whisper(self._tr("嚼嚼嚼~ 星光小鱼干能量补满，继续冲刺喵 ✨", "Crunch munch~ Starlight fish recharge complete nya ✨"), 2.8, "happy")
        else:
            self.fish_phase = "none"
            self.fish_elapsed = 0.0
            self.fish_progress = 0.0
            self.fish_bites = 0
            self.fish_crumbs = []

    def set_target_gaze(self, nx: float, ny: float) -> None:
        self.target_look_x = max(-1.0, min(1.0, float(nx)))
        self.target_look_y = max(-1.0, min(1.0, float(ny)))

    def spawn_sparkles(self, x: float, y: float, count: int = 5, *, speed: float = 42.0) -> None:
        sx, sy = float(x), float(y)
        mid_x = float(getattr(self, "mid_x", 500.0))
        crown_y = float(getattr(self, "crown_y", 160.0))
        desk_cut_y = float(getattr(self, "desk_cut_y", 724.0))
        in_excl = abs(sx - mid_x) < 145.0 and (crown_y - 16.0) < sy < (desk_cut_y - 10.0)
        for i in range(count):
            ang = -math.pi * 0.5 + (i - (count - 1) * 0.5) * 0.58 + (random.random() - 0.5) * 0.3
            sp = speed * (0.68 + random.random() * 0.6)
            side_dir = -1.0 if (sx < mid_x - 4.0 or (abs(sx - mid_x) <= 4.0 and i % 2 == 0)) else 1.0
            if in_excl:
                if sy <= crown_y + 48.0:
                    px = mid_x + side_dir * (40.0 + random.random() * 120.0)
                    py = crown_y - 24.0 - random.random() * 22.0
                else:
                    px = mid_x + side_dir * (150.0 + random.random() * 32.0)
                    py = _clamp(sy + (random.random() - 0.5) * 42.0, crown_y - 10.0, desk_cut_y - 14.0)
            else:
                px, py = sx, sy
            out_dir = -1.0 if px < mid_x else 1.0
            vx = abs(math.cos(ang) * sp) * out_dir
            vy = math.sin(ang) * sp - 14.0
            if abs(px - mid_x) < 145.0 and py <= crown_y - 16.0 and vy > -4.0:
                vy = -abs(vy) - 10.0
            self.sparkles.append(
                SparkleParticle(
                    x=px,
                    y=py,
                    vx=vx,
                    vy=vy,
                    size=9.5 + random.random() * 8.5,
                    rot=random.random() * math.pi,
                    palette=i % 3,
                    dur=0.65 + random.random() * 0.28,
                )
            )
        if len(self.sparkles) > 36:
            del self.sparkles[: len(self.sparkles) - 36]

    def set_whisper(self, text: str, duration_sec: float = 3.2, kind: str = "normal") -> None:
        self.whisper_text = text
        self.whisper_kind = kind
        self._whisper_started_at = self.t
        self.whisper_until = self.t + max(0.5, float(duration_sec))

    def set_owner_style_profile(self, profile: dict[str, Any] | None) -> None:
        self.owner_style_profile = dict(profile) if isinstance(profile, dict) else None

    def _pick_persona_line(self, scene: str, **vars_map: Any) -> str:
        prof = getattr(self, "owner_style_profile", None)
        if not isinstance(prof, dict) or not prof.get("enabled"):
            return ""
        custom_map = prof.get("customLines")
        if not isinstance(custom_map, dict):
            return ""
        pool = tuple(str(x).strip() for x in (custom_map.get(scene) or ()) if str(x or "").strip())
        if not pool:
            return ""
        chosen = self._pick_next_quote(f"persona:{scene}", pool)
        if vars_map:
            for k, v in vars_map.items():
                chosen = chosen.replace(f"{{{k}}}", str(v))
        return chosen

    def set_mirrored_whisper(self, text: str, duration_sec: float = 3.2, kind: str = "normal") -> None:
        styled = format_owner_mirrored_whisper(
            text,
            getattr(self, "owner_style_profile", None),
            lang=self._resolved_lang(),
            kind=kind,
        )
        self.set_whisper(styled, duration_sec, kind)

    def set_expression(self, mode: str, duration_sec: float = 8.0, whisper: str = "") -> None:
        self.expression_override = mode if mode in VALID_EXPRESSIONS else "auto"
        self.expression_until = self.t + max(1.0, float(duration_sec)) if self.expression_override != "auto" else -10.0
        if self.expression_override in ("happy", "starry"):
            self.happy_until = max(self.happy_until, self.t + float(duration_sec))
            self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1], count=6)
        if whisper:
            self.set_whisper(whisper, min(3.4, duration_sec))

    def start_entrance(self) -> None:
        """Start the 3.65s startup choreography from empty chair -> walk in -> sit bounce -> zoom in -> live."""
        self._entrance_active = True
        self.entrance_elapsed = 0.0
        self.entrance_phase = "empty_chair"
        self.cat_visible = False
        self.entrance_offset_x = 360.0
        self.entrance_hop_y = 0.0
        self._entrance_triggered_walk = False
        self._entrance_triggered_sit = False
        self._entrance_triggered_zoom = False
        self.last_activity_at = self.t
        self.set_camera_preset("full", instant=True)

    def skip_entrance(self) -> None:
        """Jump straight to steady live state."""
        self._entrance_active = False
        self.entrance_elapsed = 3.65
        self.entrance_phase = "live"
        self.cat_visible = True
        self.entrance_offset_x = 0.0
        self.entrance_hop_y = 0.0
        self._entrance_triggered_walk = True
        self._entrance_triggered_sit = True
        self._entrance_triggered_zoom = True

    def set_entrance_snapshot(self, phase: str, progress: float = 0.5) -> None:
        """Jump directly to a deterministic entrance phase & normalized progress [0..1] for QA/tests."""
        p = max(0.0, min(1.0, float(progress)))
        if phase == "empty_chair":
            self._entrance_active = True
            self.entrance_elapsed = p * 0.64
            self._entrance_triggered_walk = False
            self._entrance_triggered_sit = False
            self._entrance_triggered_zoom = False
            self.set_camera_preset("full", instant=True)
            self._sync_entrance_state(trigger_events=False)
        elif phase == "walk_in":
            self._entrance_active = True
            self.entrance_elapsed = 0.65 + p * 1.49
            self._entrance_triggered_walk = False
            self._entrance_triggered_sit = False
            self._entrance_triggered_zoom = False
            self.set_camera_preset("full", instant=True)
            self._sync_entrance_state(trigger_events=True)
        elif phase == "sit_bounce":
            self._entrance_active = True
            self.entrance_elapsed = 2.15 + p * 0.59
            self._entrance_triggered_walk = True
            self._entrance_triggered_sit = False
            self._entrance_triggered_zoom = False
            self.set_camera_preset("full", instant=True)
            self._sync_entrance_state(trigger_events=True)
        elif phase == "zoom_in":
            self._entrance_active = True
            self.entrance_elapsed = 2.75 + p * 0.89
            self._entrance_triggered_walk = True
            self._entrance_triggered_sit = True
            self._entrance_triggered_zoom = False
            full_cam = self.cameras.get("full", {"scale": 1.0, "centerX": 512.0, "centerY": 520.0})
            half_cam = self.cameras.get("half", {"scale": 1.54, "centerX": 470.0, "centerY": 348.0})
            self._sync_entrance_state(trigger_events=True)
            self.cur_scale = float(full_cam["scale"]) + (float(half_cam["scale"]) - float(full_cam["scale"])) * p
            self.cur_cx = float(full_cam["centerX"]) + (float(half_cam["centerX"]) - float(full_cam["centerX"])) * p
            self.cur_cy = float(full_cam["centerY"]) + (float(half_cam["centerY"]) - float(full_cam["centerY"])) * p
        else:
            self.skip_entrance()

    def _sync_entrance_state(self, *, trigger_events: bool) -> None:
        e = self.entrance_elapsed
        if e < 0.65:
            self.entrance_phase = "empty_chair"
            self.cat_visible = False
            self.entrance_offset_x = 360.0
            self.entrance_hop_y = 0.0
            self.walk_stride_phase = 0.0
            self.hip_sway = 0.0
            self.arm_swing = 0.0
        elif e < 2.15:
            self.entrance_phase = "walk_in"
            self.cat_visible = True
            p = max(0.0, min(1.0, (e - 0.65) / 1.50))
            ease = 1.0 - (1.0 - p) ** 3
            self.entrance_offset_x = 360.0 * (1.0 - ease)
            self.entrance_hop_y = -abs(math.sin(p * math.pi * 4.0)) * 26.0
            self.walk_stride_phase = (p * 4.0) % 1.0
            stride_wave = math.sin(p * math.pi * 4.0)
            self.hip_sway = stride_wave * 6.5
            self.arm_swing = stride_wave * 18.0
            if trigger_events and not self._entrance_triggered_walk:
                self._entrance_triggered_walk = True
                self.last_activity_at = self.t
                self.happy_until = max(self.happy_until, self.t + 1.5)
                self.set_whisper("喵呜~ 主人回来啦！本猫先去坐上电竞椅开工喵 ✨", 2.8, "happy")
        elif e < 2.75:
            self.entrance_phase = "sit_bounce"
            self.cat_visible = True
            self.entrance_offset_x = 0.0
            self.entrance_hop_y = 0.0
            self.walk_stride_phase = 0.0
            self.hip_sway = 0.0
            self.arm_swing = 0.0
            if trigger_events and not self._entrance_triggered_sit:
                self._entrance_triggered_sit = True
                self.last_activity_at = self.t
                self.chair_bounce_spring.vel -= 150.0
                self.ahoge_spring.vel -= 95.0
                self.squash_y_spring.vel -= 1.5
                self.squash_x_spring.vel += 1.2
                self.spawn_sparkles(
                    self.anchor_head[0] + 12.0,
                    self.anchor_head[1] + 92.0,
                    count=8,
                    speed=46.0,
                )
        elif e < 3.65:
            self.entrance_phase = "zoom_in"
            self.cat_visible = True
            self.entrance_offset_x = 0.0
            self.entrance_hop_y = 0.0
            self.walk_stride_phase = 0.0
            self.hip_sway = 0.0
            self.arm_swing = 0.0
            if trigger_events and not self._entrance_triggered_sit:
                self._entrance_triggered_sit = True
                self.chair_bounce_spring.vel -= 150.0
            if trigger_events and not self._entrance_triggered_zoom:
                self._entrance_triggered_zoom = True
                self.set_camera_preset("compact_perch" if self.compact_perch else "half")
        else:
            self.entrance_phase = "live"
            self.cat_visible = True
            self.entrance_offset_x = 0.0
            self.entrance_hop_y = 0.0
            self.walk_stride_phase = 0.0
            self.hip_sway = 0.0
            self.arm_swing = 0.0
            self._entrance_active = False
            if trigger_events and not self._entrance_triggered_zoom:
                self._entrance_triggered_zoom = True
                self.set_camera_preset("compact_perch" if self.compact_perch else "half")

    def set_milestone_stage(self, stage_dict: dict[str, Any]) -> None:
        if not isinstance(stage_dict, dict):
            return
        fallback = resolve_milestone_stage(0, override_id=stage_dict.get("id"))
        merged = dict(fallback)
        for key in ("id", "min_tokens", "name", "name_en", "head_scale", "body_scale", "ornament", "quote", "quote_en"):
            if key in stage_dict and stage_dict[key] is not None:
                merged[key] = stage_dict[key]
        self.milestone = merged

    def trigger_evolution_flash(self) -> None:
        self.evolution_flash = 1.0
        self.last_activity_at = self.t
        self.happy_until = max(self.happy_until, self.t + 3.2)
        self.ahoge_spring.vel -= 155.0
        self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1] - 10.0, count=14, speed=64.0)
        is_en = self._resolved_lang() == "en"
        quote = str((self.milestone.get("quote_en") if is_en else None) or self.milestone.get("quote") or self._tr("成长里程碑达成喵 ✨", "Milestone reached nya ✨"))
        self.set_whisper(quote, 3.8, "happy")

    def set_scene_override(self, scene: str) -> None:
        if scene in VALID_SCENES:
            self.scene_override = scene

    def set_active_scene(self, scene: str) -> None:
        if scene in VALID_SCENES and scene != "auto":
            self.active_scene = scene

    def set_squeezed(self, flag: bool, quote: str | None = None) -> None:
        next_flag = bool(flag)
        was_squeezed = self.squeezed
        self.squeezed = next_flag
        if next_flag:
            if quote is not None:
                self.squeeze_quote = str(quote)
                self.set_whisper(self.squeeze_quote, 4.0, "cozy")
                self.last_activity_at = self.t
            elif not was_squeezed or not self.squeeze_quote:
                self.squeeze_quote = SQUEEZE_QUOTES[self._squeeze_quote_idx % len(SQUEEZE_QUOTES)]
                self._squeeze_quote_idx += 1
                self.set_whisper(self.squeeze_quote, 4.0, "cozy")
                self.last_activity_at = self.t
        elif was_squeezed:
            self.chair_bounce_spring.vel -= 110.0
            self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1], count=6, speed=42.0)
            self.set_whisper(
                self._tr(
                    "呼喵~ 终于回到电竞椅上啦！伸个懒腰继续陪主人喵 ✨",
                    "Phew nya~ Back in my gaming chair! Stretching out to keep coding with you ✨",
                ),
                2.8,
                "happy",
            )

    def get_keys_per_5s(self) -> int:
        cutoff = self.t - 5.0
        self._key_press_timestamps = [ts for ts in self._key_press_timestamps if ts >= cutoff]
        return len(self._key_press_timestamps)

    def get_wpm(self) -> int:
        return int(round(self.get_keys_per_5s() * 12.0 / 5.0))

    def notify_mouse_click(self) -> None:
        if not self.mouse_tracking or self.squeezed or self.compact_perch or self.goodnight_phase != "none":
            return
        self.mouse_active_until = max(self.mouse_active_until, self.t + 1.8)
        self.mouse_click_flash = 1.0
        self.last_activity_at = self.t
        _rot, _dy, mx, my = compute_mouse_arm_transform(self.mouse_sweep_x, self.mouse_sweep_y, 1.0)
        self.spawn_sparkles(mx, my, count=5, speed=44.0)

    def _pick_next_quote(self, key: str, quotes: tuple[str, ...]) -> str:
        bag = self._quote_bags.get(key)
        if not bag:
            bag = list(quotes)
            random.shuffle(bag)
            if len(bag) > 1 and bag[-1] == self._last_picked_quote.get(key):
                bag[0], bag[-1] = bag[-1], bag[0]
            self._quote_bags[key] = bag
        chosen = bag.pop()
        self._last_picked_quote[key] = chosen
        return chosen

    def trigger_headpat(self) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.headpat_until = self.t + 2.4
        self.happy_until = max(self.happy_until, self.t + 2.4)
        self.bangs_y_spring.vel += 75.0
        self.bangs_x_spring.vel += 25.0
        self.ahoge_spring.vel -= 60.0
        self.spawn_sparkles(512.0, 130.0, count=7, speed=48.0)
        pool = HEADPAT_QUOTES_EN if self._resolved_lang() == "en" else HEADPAT_QUOTES
        line = self._pick_persona_line("headpat") or self._pick_next_quote("headpat", pool)
        self.set_whisper(line, 2.8, "happy")

    def trigger_belly_pet(self) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.belly_pet_until = self.t + 2.6
        self.belly_spring.vel -= 160.0
        cx, cy = self.belly_center
        self.spawn_sparkles(cx, cy, count=8, speed=46.0)
        pool = BELLY_PET_QUOTES_EN if self._resolved_lang() == "en" else BELLY_PET_QUOTES
        line = self._pick_persona_line("bellyPet") or self._pick_next_quote("belly", pool)
        self.set_whisper(line, 3.0, "happy")

    def trigger_tail_pet(self) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.tail_pet_until = self.t + 2.4
        self.tail_wag_boost_until = max(self.tail_wag_boost_until, self.t + 2.4)
        for idx, sp_a in enumerate(self._tail_angle_springs):
            sp_a.vel += (0.85 + idx * 0.35) * (1.0 if idx % 2 == 0 else -1.0)
        self.spawn_sparkles(self.anchor_tail[0], self.anchor_tail[1], count=7, speed=46.0)
        pool = TAIL_PET_QUOTES_EN if self._resolved_lang() == "en" else TAIL_PET_QUOTES
        line = self._pick_persona_line("tailPet") or self._pick_next_quote("tail", pool)
        self.set_whisper(line, 2.8, "happy")

    def trigger_task_celebration(self, cost_usd: float) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.happy_until = max(self.happy_until, self.t + 2.6)
        self.ahoge_spring.vel -= 115.0
        self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1] - 6.0, count=8, speed=52.0)
        custom_tc = self._pick_persona_line("taskComplete", cost=f"${cost_usd:.2f}" if cost_usd > 0 else "")
        if custom_tc:
            self.set_whisper(custom_tc, 4.5, "happy")

    def trigger_cursor_pounce(self, side: str = "left", *, whisper: bool = True) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.chase_until = max(self.chase_until, self.t + 1.6)
        self.claw_slash_start = self.t
        self.claw_slash_side = "right" if side == "right" else "left"
        self.ahoge_spring.vel -= 110.0
        if self.claw_slash_side == "right":
            self.spawn_sparkles(self.anchor_right_hand[0], self.anchor_right_hand[1], count=5, speed=46.0)
        else:
            self.spawn_sparkles(self.anchor_left_hand[0], self.anchor_left_hand[1], count=5, speed=46.0)
        if whisper:
            self.set_whisper(self._tr("盯——那个发光小箭头别想跑喵！", "Target locked—that glowing cursor won't escape nya!"), 2.8, "happy")

    def trigger_cursor_dizzy(self) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.dizzy_until = self.t + 3.2
        self._cursor_spin_rad = 0.0
        self._cursor_fast_sec = 0.0
        self.ahoge_spring.vel += 140.0
        self.lock_l_spring.vel -= 90.0
        self.lock_r_spring.vel += 90.0
        self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1] - 18.0, count=6, speed=44.0)
        self.set_whisper(self._tr("呜喵…眼睛变成圈圈、头顶星星都在转啦，耳朵也跟着晕乎乎喵 💫", "Whoa nya... spiral eyes, orbiting stars and wobbly ears 💫"), 3.2, "normal")

    def trigger_part_hit(self, part_id: str) -> str:
        """Apply strict localized spring/particle response for one of the 14 fine-grained zones."""
        pid = str(part_id or "outside")
        if pid == "outside":
            return "outside"
        self._cancel_idle_action()
        self.last_activity_at = self.t
        quotes_map = PART_HIT_QUOTES_EN if self._resolved_lang() == "en" else PART_HIT_QUOTES_ZH

        if pid == "ahoge":
            self.ahoge_spring.vel -= 185.0
            self.ahoge_y_spring.vel -= 70.0
            self.happy_until = max(self.happy_until, self.t + 1.6)
            self.spawn_sparkles(506.0, 72.0, count=6, speed=42.0)
        elif pid == "star_hairpin":
            self.hairpin_spring.vel += 140.0
            self.happy_until = max(self.happy_until, self.t + 1.8)
            self.spawn_sparkles(646.0, 212.0, count=7, speed=46.0)
        elif pid == "ear_left":
            self.ear_l_spring.vel -= 160.0
            self.ear_blush_until = max(self.ear_blush_until, self.t + 1.8)
            self.spawn_sparkles(348.0, 66.0, count=5, speed=40.0)
        elif pid == "ear_right":
            self.ear_r_spring.vel += 160.0
            self.ear_blush_until = max(self.ear_blush_until, self.t + 1.8)
            self.spawn_sparkles(672.0, 66.0, count=5, speed=40.0)
        elif pid == "forehead_bangs":
            self.trigger_headpat()
            return pid
        elif pid == "cheek_left":
            self.cheek_l_spring.vel += 150.0
            self.happy_until = max(self.happy_until, self.t + 1.8)
            self.ear_blush_until = max(self.ear_blush_until, self.t + 1.8)
            self.spawn_sparkles(418.0, 360.0, count=6, speed=42.0)
        elif pid == "cheek_right":
            self.cheek_r_spring.vel += 150.0
            self.happy_until = max(self.happy_until, self.t + 1.8)
            self.ear_blush_until = max(self.ear_blush_until, self.t + 1.8)
            self.spawn_sparkles(606.0, 360.0, count=6, speed=42.0)
        elif pid == "hair_lock_left":
            self.lock_l_spring.vel -= 155.0
            self.lock_l_y_spring.vel += 40.0
            self.spawn_sparkles(345.0, 460.0, count=5, speed=38.0)
        elif pid == "hair_lock_right":
            self.lock_r_spring.vel += 155.0
            self.lock_r_y_spring.vel += 40.0
            self.spawn_sparkles(679.0, 460.0, count=5, speed=38.0)
        elif pid == "tail":
            self.trigger_tail_pet()
            return pid
        elif pid == "arm_left":
            self.arm_l_spring.vel += 140.0
            self.spawn_sparkles(356.0, 764.0, count=5, speed=36.0)
        elif pid == "arm_right":
            self.arm_r_spring.vel += 140.0
            self.spawn_sparkles(668.0, 764.0, count=5, speed=36.0)
        elif pid == "belly_torso":
            self.trigger_belly_pet()
            return pid
        elif pid == "keyboard_desk":
            self.kb_tap_spring.vel += 120.0
            self.spawn_sparkles(512.0, 845.0, count=6, speed=38.0)

        pool = quotes_map.get(pid)
        if pool:
            self.set_whisper(self._pick_next_quote(f"part_{pid}", pool), 2.6, "happy" if pid in ("ahoge", "star_hairpin", "cheek_left", "cheek_right") else "normal")
        return pid

    def set_cursor_stage_target(self, bx: float, by: float) -> None:
        self.cursor_target_bx = _clamp(float(bx), -320.0, 1344.0)
        self.cursor_target_by = _clamp(float(by), -240.0, 1264.0)

    def feed_cursor_motion(self, rel_x: float, rel_y: float, dt: float) -> None:
        safe_dt = float(dt)
        if safe_dt <= 0.0 or self.goodnight_phase != "none" or self.squeezed:
            return
        dist = math.hypot(rel_x, rel_y)
        if (
            self.mouse_tracking
            and self.is_hybrid_v6
            and not self.compact_perch
            and (self.t - self._last_right_typing_at) > 0.35
        ):
            self.mouse_active_until = max(self.mouse_active_until, self.t + 1.65)
            self.last_activity_at = self.t
        if (
            not self.is_hybrid_v6
            and self.t >= self.dizzy_until
            and (self.t - self.last_typing_at) >= 1.4
            and 60.0 <= dist <= 230.0
        ):
            self.proximity_chase_until = self.t + 1.8
            if rel_x > 28.0:
                self.claw_slash_side = "right"
            elif rel_x < -28.0:
                self.claw_slash_side = "left"
        elif dist > 250.0 or self.is_hybrid_v6:
            self.proximity_chase_until = min(self.proximity_chase_until, self.t)

        if dist > 340.0:
            self._cursor_prev_pos = (rel_x, rel_y)
            self._cursor_prev_angle = None
            self._cursor_fast_sec = max(0.0, self._cursor_fast_sec - safe_dt * 1.8)
            self._cursor_spin_rad *= max(0.0, 1.0 - safe_dt * 3.0)
            return

        ang = math.atan2(rel_y, rel_x)
        if self._cursor_prev_pos is not None:
            px, py = self._cursor_prev_pos
            speed = math.hypot(rel_x - px, rel_y - py) / max(0.004, safe_dt)
            if dist <= 280.0 and speed >= 520.0:
                self._cursor_fast_sec += safe_dt
            else:
                self._cursor_fast_sec = max(0.0, self._cursor_fast_sec - safe_dt * 1.4)

            if self._cursor_fast_sec >= 0.18:
                self.chase_until = max(self.chase_until, self.t + 1.6)
                self.last_activity_at = self.t
                if (self.t - self.claw_slash_start) >= 0.55 and self.t >= self.dizzy_until:
                    self.trigger_cursor_pounce("right" if rel_x > 25.0 else "left", whisper=True)

            if dist <= 290.0 and self._cursor_prev_angle is not None:
                d_ang = (ang - self._cursor_prev_angle + math.pi) % (2.0 * math.pi) - math.pi
                if speed >= 220.0:
                    self._cursor_spin_rad += d_ang
                else:
                    self._cursor_spin_rad *= max(0.0, 1.0 - safe_dt * 2.5)
                if abs(self._cursor_spin_rad) >= 4.2 * math.pi and self.t >= self.dizzy_until:
                    self.trigger_cursor_dizzy()
            else:
                self._cursor_spin_rad *= max(0.0, 1.0 - safe_dt * 2.5)

        self._cursor_prev_pos = (rel_x, rel_y)
        self._cursor_prev_angle = ang

    def trigger_bug_swat(self, error_hint: str = "") -> None:
        self.last_activity_at = self.t
        self.bug_phase = "spot"
        self.bug_elapsed = 0.0
        self.bug_progress = 0.0
        self.bug_x = self._bug_home[0]
        self.bug_y = self._bug_home[1]
        self.bug_error_hint = str(error_hint or "").strip()
        self._bug_slap_triggered = False
        self._bug_victory_triggered = False
        self.ahoge_spring.vel -= 120.0
        self.set_whisper(self._tr("嗅嗅…有讨厌的红虫子钻进键盘区了喵！站住别跑！", "Sniff sniff... spotted a sneaky red bug on the desk nya!"), 2.2, "normal")

    def set_bug_swat_snapshot(
        self, phase: str, progress: float = 0.5, error_hint: str = ""
    ) -> None:
        p = max(0.0, min(1.0, float(progress)))
        self.bug_error_hint = str(error_hint or "")
        if phase == "spot":
            self.bug_elapsed = p * 1.05
        elif phase == "slap":
            self.bug_elapsed = 1.05 + p * 0.50
        elif phase == "victory":
            self.bug_elapsed = 1.55 + p * 1.85
        else:
            self.bug_phase = "none"
            self.bug_elapsed = 0.0
            self.bug_progress = 0.0
            return
        self._sync_bug_swat_state(trigger_events=False)

    def _sync_bug_swat_state(self, *, trigger_events: bool) -> None:
        el = self.bug_elapsed
        if el < 1.05:
            self.bug_phase = "spot"
            self.bug_progress = max(0.0, min(1.0, el / 1.05))
            self.bug_x = self._bug_home[0] + math.sin(el * 9.5) * 42.0
            self.bug_y = self._bug_home[1] + math.cos(el * 6.8) * 9.0
        elif el < 1.55:
            if trigger_events and not self._bug_slap_triggered:
                self._bug_slap_triggered = True
                self.right_tap_pulse = 1.0
                self.spawn_sparkles(self.bug_x, self.bug_y, count=7, speed=46.0)
            self.bug_phase = "slap"
            self.bug_progress = max(0.0, min(1.0, (el - 1.05) / 0.50))
        elif el < 3.40:
            if trigger_events and not self._bug_victory_triggered:
                self._bug_victory_triggered = True
                self.happy_until = max(self.happy_until, self.t + 2.0)
                self.spawn_sparkles(self.bug_x, self.bug_y - 10.0, count=9, speed=52.0)
                self.set_whisper(
                    "啪叽！抓到一只偷溜出来的 Bug 喵 ✨ 主人别慌，我们一条一条收拾掉喵~",
                    3.2,
                    "happy",
                )
            self.bug_phase = "victory"
            self.bug_progress = max(0.0, min(1.0, (el - 1.55) / 1.85))
        else:
            self.bug_phase = "none"
            self.bug_elapsed = 0.0
            self.bug_progress = 0.0

    def record_work_activity(self, dt: float) -> None:
        idle_sec = self.t - self.last_activity_at
        if idle_sec < 60.0:
            self.active_work_sec += max(0.0, float(dt))
        elif idle_sec >= 300.0:
            self.active_work_sec = 0.0

    def start_goodnight_ritual(self, today_summary: dict[str, Any] | None = None) -> None:
        self.goodnight_summary = dict(
            today_summary
            if isinstance(today_summary, dict)
            else {"task_count": 0, "total_tokens": 0, "total_cost_usd": 0.0}
        )
        self.goodnight_elapsed = 0.0
        self.goodnight_phase = "recap"
        self.goodnight_alpha = 1.0
        self.goodnight_finished = False
        self._goodnight_wave_whispered = False
        n = int(self.goodnight_summary.get("task_count", 0))
        self.set_whisper(
            f"今天主人超厉害的喵！一起拿下了 {n} 次任务喵 ✨ 剩下的明天再战喵~",
            2.4,
            "happy",
        )

    def cancel_goodnight(self) -> None:
        self.goodnight_phase = "none"
        self.goodnight_elapsed = 0.0
        self.goodnight_alpha = 1.0
        self.goodnight_finished = False
        self._goodnight_wave_whispered = False

    def set_goodnight_snapshot(
        self,
        phase: str,
        progress: float = 0.5,
        today_summary: dict[str, Any] | None = None,
    ) -> None:
        if isinstance(today_summary, dict):
            self.goodnight_summary = dict(today_summary)
        p = max(0.0, min(1.0, float(progress)))
        if phase == "recap":
            self.goodnight_elapsed = p * 1.8
        elif phase == "lantern_wave":
            self.goodnight_elapsed = 1.8 + p * 1.5
        elif phase == "fade_out":
            self.goodnight_elapsed = 3.3 + p * 0.9
        elif phase == "done":
            self.goodnight_elapsed = 4.25
        else:
            self.cancel_goodnight()
            return
        self._sync_goodnight_state(trigger_events=False)

    def _sync_goodnight_state(self, *, trigger_events: bool) -> None:
        el = self.goodnight_elapsed
        if el < 1.8:
            self.goodnight_phase = "recap"
            self.goodnight_alpha = 1.0
            self.goodnight_finished = False
        elif el < 3.3:
            if trigger_events and not self._goodnight_wave_whispered:
                self._goodnight_wave_whispered = True
                self.happy_until = max(self.happy_until, self.t + 2.4)
                night_line = self._pick_persona_line("nightCompanion") or self._tr("星光盖章！明天见，晚安好梦喵 🌙✨", "Starlight stamp! Sweet dreams, see you tomorrow nya 🌙✨")
                self.set_whisper(night_line, 3.0, "cozy")
            self.goodnight_phase = "lantern_wave"
            self.goodnight_alpha = 1.0
            self.goodnight_finished = False
        elif el < 4.2:
            self.goodnight_phase = "fade_out"
            p = max(0.0, min(1.0, (el - 3.3) / 0.9))
            self.goodnight_alpha = 1.0 - p
            self.goodnight_finished = False
        else:
            self.goodnight_phase = "done"
            self.goodnight_alpha = 0.0
            self.goodnight_finished = True

    def _apply_key_codes(
        self, codes: set[str] | list[str], *, valid_map: dict[str, dict[str, Any]]
    ) -> list[str]:
        next_set = {c for c in codes if c in valid_map}
        newly_pressed: list[str] = []

        for code in list(self.extended_pressed_codes - next_set):
            self.extended_pressed_codes.discard(code)
            self.pressed_codes.discard(code)
            for tr in reversed(self.trails):
                if tr.code == code and tr.end_t is None:
                    tr.end_t = self.t
                    break

        for code in sorted(next_set - self.extended_pressed_codes):
            self.extended_pressed_codes.add(code)
            if code in KEY_BY_CODE:
                self.pressed_codes.add(code)
            self._cancel_idle_action()
            newly_pressed.append(code)
            meta = valid_map[code]
            side = meta["side"]
            if side == "space":
                self._space_hand_toggle = not self._space_hand_toggle
                self._space_active_side = "right" if self._space_hand_toggle else "left"
                active_side = self._space_active_side
            else:
                active_side = "right" if side == "right" else "left"

            if "u" in meta and "v" in meta and len(self.desk_kb_quad) == 4:
                key_pt = get_keycap_stage_pos(self.desk_kb_quad, code, active_side)
            else:
                home = self.arm_kinematics["R" if active_side == "right" else "L"]["keyboardHome"]
                key_pt = (float(home[0]), float(home[1]))
            self._key_press_start[code] = self.t
            if active_side == "right":
                self._right_key_target = key_pt
                self._right_tap_code = code
                self._right_active_key_code = code
                self._right_tap_start_t = self.t
                self._right_linger_until = max(self._right_linger_until, self.t + 0.55)
                self._last_right_typing_at = self.t
                self.mouse_active_until = min(self.mouse_active_until, self.t)
            else:
                self._left_key_target = key_pt
                self._left_tap_code = code
                self._left_active_key_code = code
                self._left_tap_start_t = self.t
                self._left_linger_until = max(self._left_linger_until, self.t + 0.55)
            self.hit_counts[code] = self.hit_counts.get(code, 0) + 1
            self.total_presses += 1
            self.last_activity_at = self.t
            self.last_typing_at = self.t
            self.last_typed_side = active_side
            self._last_typed_code_by_side[active_side] = code
            self.proximity_chase_until = -10.0
            self._key_press_timestamps.append(self.t)
            self.trails.append(KeyTrailItem(code=code, side=side, start_t=self.t - 0.035))
            if len(self.trails) > 30:
                del self.trails[0]

            if code == "Backspace":
                self.recent_typed_text = self.recent_typed_text[:-1]
            elif code.startswith("Key") or code.startswith("Digit") or code == "Slash":
                self.recent_typed_text = (self.recent_typed_text + meta["label"])[-18:]
            elif code == "Space":
                if self.recent_typed_text and not self.recent_typed_text.endswith(" "):
                    self.recent_typed_text = (self.recent_typed_text + " ")[-18:]

            if active_side == "right":
                self.right_tap_pulse = 1.0
                self.right_tap_hold_until = max(self.right_tap_hold_until, self.t + 0.20)
                self.spawn_sparkles(key_pt[0], key_pt[1], count=3, speed=34.0)
            else:
                self.left_tap_pulse = 1.0
                self.left_tap_hold_until = max(self.left_tap_hold_until, self.t + 0.20)
                self.spawn_sparkles(key_pt[0], key_pt[1], count=3, speed=34.0)

            slot = len(self.key_bubbles) % 3
            self.key_bubbles.append(
                KeyBubblePop(
                    label=meta["label"],
                    side=side,
                    start_t=self.t,
                    x_norm=(0.24 + slot * 0.08) if side != "right" else (0.43 + slot * 0.05),
                    y_norm=0.45,
                )
            )
            if len(self.key_bubbles) > 10:
                del self.key_bubbles[0]

            # Typing streak detection
            if self.t - self._last_key_down_t <= 0.75:
                self._streak_count += 1
            else:
                self._streak_count = 1
            self._last_key_down_t = self.t
            if self._streak_count >= 16:
                self.tail_wag_boost_until = max(self.tail_wag_boost_until, self.t + 2.4)
                if self.t - self._last_streak_whisper_t > 12.0:
                    self._last_streak_whisper_t = self.t
                    self.happy_until = max(self.happy_until, self.t + 1.8)
                    burst_line = self._pick_persona_line("typingBurst") or self._tr("哇喵~ 主人手速起飞啦，本猫摇尾巴给你应援喵 ✨", "Whoa nya~ Typing streak on fire! Wagging my tail to cheer you on ✨")
                    self.set_whisper(burst_line, 2.6, "happy")

        self.desk_active_keys = sorted(self.extended_pressed_codes)
        self.left_down = any(
            (s := (DESK_KEY_BY_CODE.get(c) or KEY_BY_CODE[c])["side"]) == "left"
            or (s == "space" and self._space_active_side == "left")
            for c in self.extended_pressed_codes
        )
        self.right_down = any(
            (s := (DESK_KEY_BY_CODE.get(c) or KEY_BY_CODE[c])["side"]) == "right"
            or (s == "space" and self._space_active_side == "right")
            for c in self.extended_pressed_codes
        )
        return newly_pressed

    def apply_pressed_codes(self, codes: set[str] | list[str]) -> list[str]:
        return self._apply_key_codes(codes, valid_map=KEY_BY_CODE)

    def apply_extended_pressed_codes(self, codes: set[str] | list[str]) -> list[str]:
        return self._apply_key_codes(codes, valid_map=DESK_KEY_BY_CODE)

    def get_camera_projection(self, canvas_w: float, canvas_h: float) -> tuple[float, float, float, float]:
        """Return (scale_px_x, scale_px_y, cx_base, cy_base) matching live2dRig.js aspect logic."""
        safe_w = max(1.0, float(canvas_w))
        safe_h = max(1.0, float(canvas_h))
        aspect = safe_w / safe_h
        zoom_y = self.cur_scale
        zoom_x = zoom_y / max(0.35, aspect)
        return zoom_x, zoom_y, self.cur_cx, self.cur_cy

    def base_to_widget(self, bx: float, by: float, canvas_w: float, canvas_h: float) -> tuple[float, float]:
        zoom_x, zoom_y, cx, cy = self.get_camera_projection(canvas_w, canvas_h)
        ndc_x = ((bx - cx) / 512.0) * zoom_x
        ndc_y = ((by - cy) / 512.0) * zoom_y
        wx = (ndc_x * 0.5 + 0.5) * canvas_w
        wy = (ndc_y * 0.5 + 0.5) * canvas_h
        return wx, wy

    def widget_to_base_norm(self, wx: float, wy: float, canvas_w: float, canvas_h: float) -> tuple[float, float]:
        safe_w = max(1.0, float(canvas_w))
        safe_h = max(1.0, float(canvas_h))
        zoom_x, zoom_y, cx, cy = self.get_camera_projection(safe_w, safe_h)
        ndc_x = (wx / safe_w) * 2.0 - 1.0
        ndc_y = (wy / safe_h) * 2.0 - 1.0
        bx = cx + (ndc_x * 512.0) / max(0.01, zoom_x)
        by = cy + (ndc_y * 512.0) / max(0.01, zoom_y)
        return bx / self.base_w, by / self.base_h

    def hit_test_part(self, wx: float, wy: float, canvas_w: float, canvas_h: float) -> str:
        """Match fine-grained hit zones after inverse milestone scaling & head translation."""
        bnx, bny = self.widget_to_base_norm(wx, wy, canvas_w, canvas_h)
        bx = bnx * self.base_w
        by = bny * self.base_h
        hs = max(0.35, float(self.milestone.get("head_scale", 1.0)))
        bs = max(0.35, float(self.milestone.get("body_scale", 1.0)))
        neck_x, neck_y = self.neck_anchor
        hip_x, hip_y = self.hip_anchor
        neck_shift_y = (neck_y - hip_y) * (bs - 1.0)

        # Invert head transform: (neck + (raw - neck)*hs + head_tx/ty + neck_shift_y) -> raw
        hbx = (neck_x + ((bx - self._last_head_tx) - neck_x) / hs) / self.base_w
        hby = (neck_y + ((by - self._last_head_ty - neck_shift_y) - neck_y) / hs) / self.base_h
        # Invert body transform: (hip + (raw - hip)*bs) -> raw
        ubx = (hip_x + (bx - hip_x) / bs) / self.base_w
        uby = (hip_y + (by - hip_y) / bs) / self.base_h

        has_custom_zones = "partHitZones" in self.manifest
        for part_id, (x0, y0, x1, y1), space in self.part_hit_zones:
            if part_id == "keyboard_desk" and self.compact_perch:
                continue
            if not has_custom_zones:
                if part_id == "tail":
                    x0, y0, x1, y1 = self.tail_region
                elif part_id == "belly_torso":
                    x0, y0, x1, y1 = self.belly_region
            tx, ty = (hbx, hby) if space == "head" else ((ubx, uby) if space == "body" else (bnx, bny))
            if x0 <= tx <= x1 and y0 <= ty <= y1:
                return part_id
        return "outside"

    def hit_test_region(self, wx: float, wy: float, canvas_w: float, canvas_h: float) -> str:
        part = self.hit_test_part(wx, wy, canvas_w, canvas_h)
        region = PART_TO_LEGACY_REGION.get(part, "outside")
        if region == "outside":
            bnx, bny = self.widget_to_base_norm(wx, wy, canvas_w, canvas_h)
            bs = max(0.35, float(self.milestone.get("body_scale", 1.0)))
            hs = max(0.35, float(self.milestone.get("head_scale", 1.0)))
            neck_x, neck_y = self.neck_anchor
            hip_x, hip_y = self.hip_anchor
            neck_shift_y = (neck_y - hip_y) * (bs - 1.0)
            bx, by = bnx * self.base_w, bny * self.base_h
            hbx = (neck_x + ((bx - self._last_head_tx) - neck_x) / hs) / self.base_w
            hby = (neck_y + ((by - self._last_head_ty - neck_shift_y) - neck_y) / hs) / self.base_h
            ubx = (hip_x + (bx - hip_x) / bs) / self.base_w
            uby = (hip_y + (by - hip_y) / bs) / self.base_h
            if self.tail_region[0] <= ubx <= self.tail_region[2] and self.tail_region[1] <= uby <= self.tail_region[3]:
                return "tail"
            if self.head_region[0] <= hbx <= self.head_region[2] and self.head_region[1] <= hby <= self.head_region[3]:
                return "head"
            if self.belly_region[0] <= ubx <= self.belly_region[2] and self.belly_region[1] <= uby <= self.belly_region[3]:
                return "belly"
            if self.chair_region[0] <= bnx <= self.chair_region[2] and self.chair_region[1] <= bny <= self.chair_region[3]:
                return "body"
            if 0.08 <= bnx <= 0.92 and 0.03 <= bny <= 0.98:
                return "body"
        return region

    def _step_blink(
        self,
        *,
        happy_active: bool,
        idle_pose: dict[str, Any],
        idle_prog: float,
    ) -> float:
        """Asymmetric blink (55ms close / 32ms hold / 115ms open) with ~18% double-blink."""
        if self._double_blink_pending_at is not None and self.t >= self._double_blink_pending_at:
            self.blink_start = self.t
            self._double_blink_pending_at = None
        elif self.t >= self.next_blink_at:
            self.blink_start = self.t
            min_gap, span = (4.2, 3.0) if self.typing_focus_mix > 0.5 else (2.8, 2.4)
            self.next_blink_at = self.t + min_gap + random.random() * span
            if random.random() < (0.08 if self.typing_focus_mix > 0.5 else 0.18):
                self._double_blink_pending_at = self.t + 0.24

        blink_el = self.t - self.blink_start
        blink_mix = 0.0
        if 0.0 <= blink_el < 0.055:
            p = blink_el / 0.055
            blink_mix = 1.0 - (1.0 - p) * (1.0 - p)
        elif 0.055 <= blink_el < 0.087:
            blink_mix = 1.0
        elif 0.087 <= blink_el < 0.202:
            p = (blink_el - 0.087) / 0.115
            blink_mix = 0.5 * (1.0 + math.cos(p * math.pi))

        if idle_pose.get("double_blink") and not self._idle_double_blink_done and idle_prog >= 0.45:
            self._idle_double_blink_done = True
            self.blink_start = self.t
            self._double_blink_pending_at = self.t + 0.23
        if idle_pose.get("eye_close"):
            blink_mix = max(blink_mix, float(idle_pose["eye_close"]) * math.sin(idle_prog * math.pi))
        if self.expression_override == "blink":
            blink_mix = 1.0
        return _clamp(blink_mix, 0.0, 1.0)

    def _step_tail_chain(
        self,
        safe_dt: float,
        *,
        body_tx: float,
        body_ty: float,
        tail_boost_active: bool,
        tail_pet_active: bool,
        idle_pose: dict[str, Any],
        drag_vx: float,
        drag_vy: float,
    ) -> list[list[float]]:
        """Update 5-node coupled spring chain along tailSpine with progressive lag (decoupled from generic happy_mix)."""
        wag_amp = 0.085
        wag_freq = 1.65
        if tail_pet_active or idle_pose.get("tail_play"):
            wag_amp = 0.26
            wag_freq = 4.6
        elif tail_boost_active:
            wag_amp = 0.21
            wag_freq = 3.8
        elif self.typing_mix > 0.2:
            wag_amp = 0.12
            wag_freq = 2.4

        base_wave = (
            math.sin(self.t * wag_freq) * wag_amp
            + math.sin(self.t * wag_freq * 0.53 + 1.1) * (wag_amp * 0.35)
            + fbm_noise(self.t * 0.75, seed=29.1) * 0.055
        )
        root_angle_target = base_wave - self.look_x * 0.05 - drag_vx * 0.00018
        root_x_target = body_tx * 0.45 - drag_vx * 0.012
        root_y_target = body_ty * 0.55 - drag_vy * 0.010

        stiff_list = (145.0, 118.0, 94.0, 72.0, 56.0)
        damp_list = (11.5, 9.8, 8.4, 7.2, 6.0)
        out: list[list[float]] = []
        for idx in range(5):
            if idx == 0:
                t_ang = root_angle_target * 0.45
                t_x = root_x_target * 0.4
                t_y = root_y_target * 0.4
            else:
                prev_ang = self._tail_angle_springs[idx - 1].pos
                prev_x = self._tail_x_springs[idx - 1].pos
                prev_y = self._tail_y_springs[idx - 1].pos
                phase_wave = math.sin(self.t * wag_freq - idx * 0.52) * wag_amp * (0.35 + idx * 0.18)
                t_ang = prev_ang * 1.12 + phase_wave
                t_x = prev_x * 1.08 + math.sin(t_ang) * (5.0 + idx * 2.6)
                t_y = prev_y * 1.06 + math.cos(self.t * 1.9 - idx * 0.45) * (1.8 + idx * 0.8)

            ang = self._tail_angle_springs[idx].step(t_ang, stiff_list[idx], damp_list[idx], safe_dt)
            ox = self._tail_x_springs[idx].step(t_x, stiff_list[idx], damp_list[idx], safe_dt)
            oy = self._tail_y_springs[idx].step(t_y, stiff_list[idx], damp_list[idx], safe_dt)
            out.append([round(_clamp(ang, -0.65, 0.65), 5), round(_clamp(ox, -36.0, 36.0), 3), round(_clamp(oy, -28.0, 28.0), 3)])
        self.tail_chain = out
        return out

    def _kb_bounds(self) -> tuple[float, float, float, float]:
        if len(self.desk_kb_quad) == 4:
            xs = [float(p[0]) for p in self.desk_kb_quad]
            ys = [float(p[1]) for p in self.desk_kb_quad]
            return min(xs), max(xs), min(ys), max(ys)
        return 240.0, 760.0, 773.0, 845.0

    def _step_ten_fingers(self, safe_dt: float) -> None:
        kb_min_x, kb_max_x, kb_min_y, kb_max_y = self._kb_bounds()
        _, home_fy = get_keycap_stage_pos(self.desk_kb_quad, "KeyF", "left")
        _, home_jy = get_keycap_stage_pos(self.desk_kb_quad, "KeyJ", "right")
        home_cy = (home_fy + home_jy) * 0.5
        rest_y_off = (16.0, -2.0, -6.0, -1.0, 5.0)
        for side in ("left", "right"):
            active_by_finger: list[str | None] = [None] * 5
            for c in self.extended_pressed_codes:
                km = KEY_FINGER_MAP.get(c)
                if not km:
                    continue
                resolved = self._space_active_side if km[0] == "space" else km[0]
                if resolved == side:
                    active_by_finger[km[1]] = c
            pulse = self.left_tap_pulse if side == "left" else self.right_tap_pulse
            last_code = self._last_typed_code_by_side.get(side)
            if not any(active_by_finger) and pulse > 0.35 and last_code:
                km = KEY_FINGER_MAP.get(last_code)
                if km and (km[0] == side or (km[0] == "space" and self._space_active_side == side)):
                    active_by_finger[km[1]] = last_code
            f_local = (15.0, 7.5, 0.0, -7.5, -14.5) if side == "left" else (-15.0, -7.5, 0.0, 7.5, 14.5)
            side_key = "L" if side == "left" else "R"
            palm_x = float(self.arm_kinematics[side_key]["keyboardHome"][0])
            palm_y = home_cy
            sx, sy, scnt = 0.0, 0.0, 0
            for fi in range(5):
                if active_by_finger[fi] is not None:
                    akx, aky = get_keycap_stage_pos(self.desk_kb_quad, active_by_finger[fi], side)
                    sx += akx - f_local[fi]
                    sy += aky
                    scnt += 1
            if scnt > 0:
                if side == "left":
                    palm_x = _clamp(sx / scnt, kb_min_x - 6.0, self.mid_x + 42.0)
                else:
                    palm_x = _clamp(sx / scnt, self.mid_x - 16.0, kb_max_x + 6.0)
                palm_y = _clamp(sy / scnt, kb_min_y - 4.0, kb_max_y + 12.0)
            any_active = scnt > 0
            flist = self.fingers[side]
            for fi in range(5):
                f = flist[fi]
                act = active_by_finger[fi]
                if act is not None:
                    kx, ky = get_keycap_stage_pos(self.desk_kb_quad, act, side)
                else:
                    dx, dy = get_keycap_stage_pos(self.desk_kb_quad, HOME_FINGER_KEYS[side][fi], side)
                    kx = dx + (palm_x + f_local[fi] - dx) * 0.86
                    ky = dy + (palm_y + rest_y_off[fi] - dy) * 0.86
                is_press = act is not None
                lift_tgt = 1.0 if (not is_press and any_active) else 0.0
                f["x"] = _exp_blend(float(f["x"]), kx, safe_dt, 0.036)
                f["y"] = _exp_blend(float(f["y"]), ky, safe_dt, 0.036)
                f["press"] = _exp_blend(float(f["press"]), 1.0 if is_press else 0.0, safe_dt, 0.024 if is_press else 0.055)
                f["lift"] = _exp_blend(float(f["lift"]), lift_tgt, safe_dt, 0.05)
                f["code"] = act or HOME_FINGER_KEYS[side][fi]
                f["active"] = is_press

    def _step_arms(
        self,
        safe_dt: float,
        *,
        effective_left_down: bool,
        effective_right_down: bool,
        body_tx: float,
        body_ty: float,
        breath: float,
        idle_pose: dict[str, Any],
        idle_prog: float,
        chase_active: bool,
        idle_gesture_env: float = 0.0,
    ) -> tuple[dict[str, float], dict[str, float]]:
        """Compute smooth 3-joint articulated arm poses via 2-link analytical IK + gesture targets."""
        arm_l_meta = self.arm_kinematics["L"]
        arm_r_meta = self.arm_kinematics["R"]
        l_idle = arm_l_meta["idleTarget"]
        r_idle = arm_r_meta["idleTarget"]
        l_home = arm_l_meta["keyboardHome"]
        r_home = arm_r_meta["keyboardHome"]
        kb_min_x, kb_max_x, kb_min_y, kb_max_y = self._kb_bounds()
        mid_x = float(self.mid_x)

        drift_x = fbm_noise(self.t * 0.6, seed=41.2) * 3.2
        drift_y = -breath * 1.8 + body_ty * 0.45
        arm_mode = str(idle_pose.get("arm_mode") or "idle")
        walking_in = self.cat_visible and abs(self.entrance_offset_x) > 1.5

        target_l = [float(l_idle[0]) + drift_x, float(l_idle[1]) + drift_y]
        target_r = [float(r_idle[0]) - drift_x, float(r_idle[1]) + drift_y]
        tilt_l = 0.0
        tilt_r = 0.0

        # Priority 1: Active typing, lingering keyboard posture, or bug swat
        if not walking_in:
            if (self.typing_posture_mix > 0.02 or (self.is_hybrid_v6 and (effective_left_down or effective_right_down))) and not self.compact_perch and self.reach_mix < 0.35 and self.bug_phase != "slap":
                l_pts, r_pts = [], []
                for c in self.extended_pressed_codes:
                    km = DESK_KEY_BY_CODE.get(c)
                    if not km:
                        continue
                    s_name = km.get("side")
                    if s_name == "right" or (s_name == "space" and self._space_active_side == "right"):
                        r_pts.append(get_keycap_stage_pos(self.desk_kb_quad, c, "right"))
                    else:
                        l_pts.append(get_keycap_stage_pos(self.desk_kb_quad, c, "left"))
                if self.is_hybrid_v6:
                    l_x_lo, l_x_hi = kb_min_x - 6.0, mid_x + 42.0
                    r_x_lo, r_x_hi = mid_x - 16.0, kb_max_x + 6.0
                    kb_y_lo, kb_y_hi = kb_min_y - 2.0, kb_max_y + 2.0
                    if l_pts:
                        lx = sum(p[0] for p in l_pts) / len(l_pts)
                        ly = sum(p[1] for p in l_pts) / len(l_pts)
                        l_goal = [_clamp(lx, l_x_lo, l_x_hi), _clamp(ly, kb_y_lo, kb_y_hi)]
                    elif self._left_key_target is not None and (self.t < self.left_tap_hold_until or self.t < self._left_linger_until):
                        l_goal = [_clamp(self._left_key_target[0], l_x_lo, l_x_hi), _clamp(self._left_key_target[1], kb_y_lo, kb_y_hi)]
                    else:
                        l_goal = [_clamp(float(l_home[0]), l_x_lo, l_x_hi), _clamp(float(l_home[1]), kb_y_lo, kb_y_hi)]
                    if r_pts:
                        rx = sum(p[0] for p in r_pts) / len(r_pts)
                        ry = sum(p[1] for p in r_pts) / len(r_pts)
                        r_goal = [_clamp(rx, r_x_lo, r_x_hi), _clamp(ry, kb_y_lo, kb_y_hi)]
                    elif self._right_key_target is not None and (self.t < self.right_tap_hold_until or self.t < self._right_linger_until):
                        r_goal = [_clamp(self._right_key_target[0], r_x_lo, r_x_hi), _clamp(self._right_key_target[1], kb_y_lo, kb_y_hi)]
                    else:
                        r_goal = [_clamp(float(r_home[0]), r_x_lo, r_x_hi), _clamp(float(r_home[1]), kb_y_lo, kb_y_hi)]
                    m_tp = self.typing_posture_mix
                    m_l = 1.0 if effective_left_down else m_tp
                    m_r = 1.0 if effective_right_down else m_tp
                    if effective_left_down:
                        dist_xl = abs(l_goal[0] - self._left_hand_target[0])
                        arc_l = _clamp((dist_xl - 16.0) / 48.0, 0.0, 1.0)
                        arrive_l = 1.0 - _clamp((dist_xl - 12.0) / 28.0, 0.0, 1.0)
                        press_l = max(self.left_tap_pulse, 0.85 if self.left_down else 0.0)
                        l_dip = 11.0 * self.left_tap_pulse + 4.0 * (1.0 - self.left_tap_pulse) * (1.0 if self.left_down else 0.0)
                        l_dy = -5.5 - 6.0 * arc_l + arrive_l * max(l_dip, 8.5 * press_l if self.left_tap_pulse > 0.25 else l_dip)
                        is_ctr_l = bool(self._left_tap_code in CENTER_HIGHLIGHT_CODES)
                        tilt_l = (-6.5 if is_ctr_l else -4.8) * arrive_l * press_l
                        self._left_center_reach = 1.0 if is_ctr_l else 0.0
                    else:
                        l_dy = -5.5
                        self._left_center_reach = 0.0
                    if effective_right_down:
                        dist_xr = abs(r_goal[0] - self._right_hand_target[0])
                        arc_r = _clamp((dist_xr - 16.0) / 48.0, 0.0, 1.0)
                        arrive_r = 1.0 - _clamp((dist_xr - 12.0) / 28.0, 0.0, 1.0)
                        press_r = max(self.right_tap_pulse, 0.85 if self.right_down else 0.0)
                        r_dip = 11.0 * self.right_tap_pulse + 4.0 * (1.0 - self.right_tap_pulse) * (1.0 if self.right_down else 0.0)
                        r_dy = -5.5 - 6.0 * arc_r + arrive_r * max(r_dip, 8.5 * press_r if self.right_tap_pulse > 0.25 else r_dip)
                        is_ctr_r = bool(self._right_tap_code in CENTER_HIGHLIGHT_CODES)
                        tilt_r = (6.5 if is_ctr_r else 4.8) * arrive_r * press_r
                        self._right_center_reach = 1.0 if is_ctr_r else 0.0
                    else:
                        r_dy = -5.5
                        self._right_center_reach = 0.0
                    target_l = [
                        target_l[0] + (l_goal[0] - target_l[0]) * m_l,
                        target_l[1] + (l_goal[1] + l_dy - target_l[1]) * m_l,
                    ]
                    target_r = [
                        target_r[0] + (r_goal[0] - target_r[0]) * m_r,
                        target_r[1] + (r_goal[1] + r_dy - target_r[1]) * m_r,
                    ]
                else:
                    kb_y_lo = kb_min_y - 4.0
                    kb_y_hi = kb_max_y + 10.0
                    kb_y_off = 12.0
                    tap_amp = 5.0
                    if l_pts:
                        lx = sum(p[0] for p in l_pts) / len(l_pts) - 4.0
                        ly = sum(p[1] for p in l_pts) / len(l_pts) + kb_y_off
                        l_goal = [_clamp(lx, kb_min_x - 8.0, mid_x - 18.0), _clamp(ly, kb_y_lo, kb_y_hi)]
                    else:
                        l_goal = [_clamp(float(l_home[0]), kb_min_x - 8.0, mid_x - 18.0), _clamp(float(l_home[1]), kb_y_lo, kb_y_hi)]
                    if r_pts:
                        rx = sum(p[0] for p in r_pts) / len(r_pts) + 4.0
                        ry = sum(p[1] for p in r_pts) / len(r_pts) + kb_y_off
                        r_goal = [_clamp(rx, mid_x + 18.0, kb_max_x + 8.0), _clamp(ry, kb_y_lo, kb_y_hi)]
                    else:
                        r_goal = [_clamp(float(r_home[0]), mid_x + 18.0, kb_max_x + 8.0), _clamp(float(r_home[1]), kb_y_lo, kb_y_hi)]
                    m_tp = self.typing_posture_mix
                    target_l = [
                        target_l[0] + (l_goal[0] - target_l[0]) * m_tp,
                        target_l[1] + (l_goal[1] + self.left_tap_pulse * tap_amp - target_l[1]) * m_tp,
                    ]
                    target_r = [
                        target_r[0] + (r_goal[0] - target_r[0]) * m_tp,
                        target_r[1] + (r_goal[1] + self.right_tap_pulse * tap_amp - target_r[1]) * m_tp,
                    ]
                    if effective_left_down:
                        tilt_l = -4.0 * self.left_tap_pulse
                    if effective_right_down:
                        tilt_r = 4.0 * self.right_tap_pulse
            if effective_left_down and (self.compact_perch or self.typing_posture_mix <= 0.02):
                kt = self._left_key_target or (float(l_home[0]), float(l_home[1]))
                target_l = [kt[0], kt[1] + self.left_tap_pulse * 5.0]
                tilt_l = -4.0 * self.left_tap_pulse
            if effective_right_down:
                if self.bug_phase == "slap":
                    target_r = [_clamp(self.bug_x, 490.0, 760.0), _clamp(self.bug_y, 540.0, 850.0)]
                    tilt_r = 14.0
                elif self.compact_perch or self.typing_posture_mix <= 0.02:
                    kt = self._right_key_target or (float(r_home[0]), float(r_home[1]))
                    target_r = [kt[0], kt[1] + self.right_tap_pulse * 5.0]
                    tilt_r = 4.0 * self.right_tap_pulse

            if not effective_left_down and not effective_right_down and self.typing_posture_mix <= 0.02:
                if (not self.is_hybrid_v6) and (chase_active or self.reach_mix > 0.25):
                    reach_s = "R" if self.claw_slash_side == "right" else "L"
                    r_meta = arm_r_meta if reach_s == "R" else arm_l_meta
                    sh_r = r_meta.get("shoulder") or ([604.0, 468.0] if reach_s == "R" else [396.0, 468.0])
                    cx_tgt = max(mid_x - 36.0, self.cursor_target_bx) if reach_s == "R" else min(mid_x + 36.0, self.cursor_target_bx)
                    cy_tgt = _clamp(self.cursor_target_by, 120.0, max(kb_max_y + 20.0, 880.0))
                    dx_r, dy_r = cx_tgt - float(sh_r[0]), cy_tgt - float(sh_r[1])
                    d_r = math.hypot(dx_r, dy_r) or 1.0
                    max_env = 315.0
                    if d_r > max_env:
                        cx_tgt = float(sh_r[0]) + (dx_r / d_r) * max_env
                        cy_tgt = float(sh_r[1]) + (dy_r / d_r) * max_env
                    lunge_back = (1.0 - self.reach_grab_curl) * 18.0
                    cx_tgt -= (dx_r / d_r) * min(lunge_back, d_r * 0.18)
                    cy_tgt -= (dy_r / d_r) * min(lunge_back, d_r * 0.18)
                    rm = _clamp(max(self.reach_mix, 0.35 if chase_active else 0.0), 0.0, 1.0)
                    if reach_s == "R":
                        target_r = [
                            target_r[0] + (cx_tgt - target_r[0]) * rm,
                            target_r[1] + (cy_tgt - target_r[1]) * rm,
                        ]
                        tilt_r = 16.0 * rm
                    else:
                        target_l = [
                            target_l[0] + (cx_tgt - target_l[0]) * rm,
                            target_l[1] + (cy_tgt - target_l[1]) * rm,
                        ]
                        tilt_l = -16.0 * rm
                elif self.goodnight_phase == "lantern_wave":
                    wave = math.sin(self.t * 7.0) * 18.0
                    target_r = [680.0 + wave, 585.0 - abs(wave) * 0.4]
                    tilt_r = -18.0 + wave * 0.6
                elif self.idle_action != "none":
                    bell = math.sin(idle_prog * math.pi)
                    if arm_mode == "stretch":
                        if self.is_hybrid_v6:
                            target_l = [float(l_idle[0]) - 16.0 * bell, float(l_idle[1]) - 36.0 * bell]
                            target_r = [float(r_idle[0]) + 16.0 * bell, float(r_idle[1]) - 36.0 * bell]
                            tilt_l = -10.0 * bell
                            tilt_r = 10.0 * bell
                        else:
                            target_l = [330.0 - 38.0 * bell, 790.0 - 150.0 * bell]
                            target_r = [694.0 + 38.0 * bell, 790.0 - 150.0 * bell]
                            tilt_l = -22.0 * bell
                            tilt_r = 22.0 * bell
                    elif arm_mode == "sip_tea":
                        sip_lift = min(1.0, bell * 1.45)
                        sip_bob_x = math.sin(self.t * 4.5) * 4.0 * sip_lift
                        sip_bob_y = math.sin(self.t * 3.2) * 5.0 * sip_lift
                        if self.is_hybrid_v6:
                            # Gentle seated lift so v6 sleeve never flips upward over the chair wing
                            target_r = [
                                float(r_idle[0]) - 18.0 * sip_lift + sip_bob_x,
                                float(r_idle[1]) - 54.0 * sip_lift + sip_bob_y,
                            ]
                            tilt_r = 8.0 * sip_lift
                        else:
                            target_r = [
                                float(r_idle[0]) + (586.0 - float(r_idle[0])) * sip_lift + sip_bob_x,
                                float(r_idle[1]) + (455.0 - float(r_idle[1])) * sip_lift + sip_bob_y,
                            ]
                            tilt_r = 18.0 * sip_lift
                    elif arm_mode == "groom":
                        rub = math.sin(self.t * 6.5) * (6.0 if self.is_hybrid_v6 else 12.0) * bell
                        if self.is_hybrid_v6:
                            target_r = [float(r_idle[0]) - 14.0 * bell, float(r_idle[1]) - 42.0 * bell + rub]
                            tilt_r = 9.0 * bell
                        else:
                            target_r = [648.0 - 42.0 * bell, 770.0 - 185.0 * bell + rub]
                            tilt_r = 20.0 * bell
                    elif arm_mode == "play_tail":
                        sw = math.sin(self.t * 5.5) * (8.0 if self.is_hybrid_v6 else 16.0) * bell
                        if self.is_hybrid_v6:
                            target_r = [float(r_idle[0]) + 18.0 * bell + sw, float(r_idle[1]) - 28.0 * bell]
                            tilt_r = 8.0 * bell
                        else:
                            target_r = [726.0 + 42.0 * bell + sw, 780.0 - 95.0 * bell]
                            tilt_r = 15.0 * bell
                    elif arm_mode == "catch_star":
                        if self.is_hybrid_v6:
                            target_l = [float(l_idle[0]) - 18.0 * bell, float(l_idle[1]) - 44.0 * bell]
                            tilt_l = -10.0 * bell
                        else:
                            target_l = [312.0, 770.0 - 160.0 * bell]
                            tilt_l = -18.0 * bell
                    elif arm_mode == "chin_rest":
                        if self.is_hybrid_v6:
                            target_r = [float(r_idle[0]) - 12.0 * bell, float(r_idle[1]) - 36.0 * bell]
                            tilt_r = 7.0 * bell
                        else:
                            target_r = [609.0, 790.0 - 155.0 * bell]
                            tilt_r = 14.0 * bell
                    elif arm_mode == "count_stars":
                        if self.is_hybrid_v6:
                            target_r = [
                                float(r_idle[0]) + 12.0 * bell + math.sin(self.t * 2.2) * 3.0 * bell,
                                float(r_idle[1]) - 42.0 * bell + math.cos(self.t * 2.6) * 4.0 * bell,
                            ]
                            tilt_r = -7.0 * bell
                        else:
                            target_r = [
                                float(r_idle[0]) + 24.0 * bell + math.sin(self.t * 2.2) * 4.0 * bell,
                                float(r_idle[1]) - 190.0 * bell + math.cos(self.t * 2.6) * 5.0 * bell,
                            ]
                            tilt_r = -14.0 * bell
                    elif arm_mode == "desk_doze":
                        if not self.compact_perch:
                            doze_y = kb_min_y + 18.0 + math.sin(self.t * 2.2) * 2.5 * bell
                            target_l = [
                                float(l_idle[0]) + ((mid_x - 58.0) - float(l_idle[0])) * bell,
                                float(l_idle[1]) + (doze_y - float(l_idle[1])) * bell,
                            ]
                            target_r = [
                                float(r_idle[0]) + ((mid_x + 58.0) - float(r_idle[0])) * bell,
                                float(r_idle[1]) + (doze_y - float(r_idle[1])) * bell,
                            ]
                            tilt_l = 12.0 * bell
                            tilt_r = -12.0 * bell
                    elif arm_mode == "wipe_kb":
                        sweep = math.sin(self.idle_action_progress * math.pi * 2.5) * 78.0 * bell
                        wy = _clamp(kb_min_y + 24.0, kb_min_y - 4.0, kb_max_y + 10.0)
                        target_l = [_clamp((mid_x - 115.0) + sweep, kb_min_x - 8.0, mid_x - 18.0), wy]
                        target_r = [_clamp((mid_x + 115.0) - sweep, mid_x + 18.0, kb_max_x + 8.0), wy]
                    elif arm_mode == "warm_paws":
                        target_l = [mid_x - 56.0, 765.0 - 25.0 * bell]
                        target_r = [mid_x + 56.0, 765.0 - 25.0 * bell]
                    elif arm_mode == "peek":
                        target_l = [342.0, 745.0 - 80.0 * bell]
                        target_r = [682.0, 745.0 - 80.0 * bell]
                    elif arm_mode == "music_bob":
                        bop_l = max(0.0, math.sin(self.t * 7.2)) * 20.0 * bell
                        bop_r = max(0.0, -math.sin(self.t * 7.2)) * 20.0 * bell
                        target_l = [362.0, (700.0 if self.compact_perch else 802.0) - bop_l]
                        target_r = [662.0, (700.0 if self.compact_perch else 802.0) - bop_r]

        if self.cute_fists_mix > 0.01:
            cf = _clamp(self.cute_fists_mix, 0.0, 1.0)
            target_l = [
                target_l[0] + (424.0 - target_l[0]) * cf,
                target_l[1] + (438.0 - target_l[1]) * cf,
            ]
            target_r = [
                target_r[0] + (600.0 - target_r[0]) * cf,
                target_r[1] + (438.0 - target_r[1]) * cf,
            ]
            tilt_l += -16.0 * cf
            tilt_r += 16.0 * cf

        if self.is_hybrid_v6:
            tau_l = 0.022 if effective_left_down else 0.11
            tau_r = 0.022 if effective_right_down else 0.11
        else:
            tau_l = 0.055 if effective_left_down else 0.13
            tau_r = 0.055 if effective_right_down else 0.13
        self._left_hand_target[0] = _exp_blend(self._left_hand_target[0], target_l[0], safe_dt, tau_l)
        self._left_hand_target[1] = _exp_blend(self._left_hand_target[1], target_l[1], safe_dt, tau_l)
        self._right_hand_target[0] = _exp_blend(self._right_hand_target[0], target_r[0], safe_dt, tau_r)
        self._right_hand_target[1] = _exp_blend(self._right_hand_target[1], target_r[1], safe_dt, tau_r)

        self._tap_depth_l = _exp_blend(
            self._tap_depth_l, 1.0 if effective_left_down else 0.0, safe_dt, 0.045
        )
        self._tap_depth_r = _exp_blend(
            self._tap_depth_r, 1.0 if effective_right_down else 0.0, safe_dt, 0.045
        )

        reach_blend = _clamp(max(self.typing_posture_mix, self.reach_mix, idle_gesture_env), 0.0, 1.0)
        is_chibi = self.manifest.get("skin") == "small-chibi"
        lean_y = (24.0 if is_chibi else 20.0) * self.typing_posture_mix
        sh_off_l = (
            body_tx + (self._left_hand_target[0] - mid_x) * 0.07 * self.typing_posture_mix,
            body_ty + lean_y,
        )
        sh_off_r = (
            body_tx + (self._right_hand_target[0] - mid_x) * 0.07 * self.typing_posture_mix,
            body_ty + lean_y,
        )
        ik_l, j_l = _solve_arm_ik_joints(
            arm_l_meta,
            "L",
            self._left_hand_target[0],
            self._left_hand_target[1],
            hand_tilt_deg=tilt_l,
            reach_blend=reach_blend,
            shoulder_offset=sh_off_l,
        )
        ik_r, j_r = _solve_arm_ik_joints(
            arm_r_meta,
            "R",
            self._right_hand_target[0],
            self._right_hand_target[1],
            hand_tilt_deg=tilt_r,
            reach_blend=reach_blend,
            shoulder_offset=sh_off_r,
        )

        if walking_in:
            ik_l["shoulder_deg"] = _clamp(ik_l["shoulder_deg"] + self.arm_swing * 0.75, -45.0, 45.0)
            ik_r["shoulder_deg"] = _clamp(ik_r["shoulder_deg"] + self.arm_swing * 0.75, -45.0, 45.0)

        cute_on = self.cute_fists_mix > 0.005
        if self.is_hybrid_v6:
            alpha_l = 0.0 if cute_on else 1.0
            alpha_r = 0.0 if cute_on else 1.0
        else:
            idle_gl, idle_gr = _get_idle_gesture_arm_mask(self.idle_action, idle_gesture_env, self.compact_perch)
            reach_s_code = "R" if self.claw_slash_side == "right" else "L"
            alpha_l = 0.0 if (idle_gl > 0.005 or (self.reach_mix > 0.005 and reach_s_code == "L") or cute_on) else 1.0
            alpha_r = 0.0 if (idle_gr > 0.005 or (self.reach_mix > 0.005 and reach_s_code == "R") or cute_on) else 1.0

        self.arm_joints = {
            "L": {**j_l, "alpha": alpha_l},
            "R": {**j_r, "alpha": alpha_r},
        }

        self.left_arm_pose = {
            **ik_l,
            "tap_depth": round(self._tap_depth_l, 4),
            "target_x": round(self._left_hand_target[0], 2),
            "target_y": round(self._left_hand_target[1], 2),
        }
        self.right_arm_pose = {
            **ik_r,
            "tap_depth": round(self._tap_depth_r, 4),
            "target_x": round(self._right_hand_target[0], 2),
            "target_y": round(self._right_hand_target[1], 2),
        }
        return self.left_arm_pose, self.right_arm_pose

    def _step_lip_sync(
        self,
        safe_dt: float,
        *,
        whisper_active: bool,
        happy_mix: float,
        dizzy_active: bool,
        idle_pose: dict[str, Any],
        idle_prog: float,
    ) -> tuple[str, float, float]:
        """Compute bubble-text lip-sync mouth viseme ('closed'|'a'|'i'|'u'|'o'), open_y, and form."""
        viseme = "closed"
        target_open = 0.0
        target_form = 0.25 + happy_mix * 0.65 - (0.55 if dizzy_active else 0.0)

        if idle_pose.get("yawn") and 0.16 < idle_prog < 0.84:
            bell = math.sin(idle_prog * math.pi)
            viseme = "o" if bell < 0.72 else "a"
            target_open = 0.82 * bell
            target_form = -0.35
        elif whisper_active and self.whisper_text:
            clean = self.whisper_text.strip()
            el = max(0.0, self.t - self._whisper_started_at)
            step_sec = 0.11
            speech_dur = min(2.6, max(0.75, len(clean) * step_sec))
            if clean and el < speech_dur:
                idx = min(len(clean) - 1, int(el / step_sec))
                ch = clean[idx]
                local_phase = (el % step_sec) / step_sec
                if ch in _SPEECH_PAUSE_CHARS or ord(ch) > 0x1F000:
                    viseme = "closed"
                    target_open = 0.05
                else:
                    viseme = _char_to_viseme(ch)
                    target_open = 0.35 + 0.58 * math.sin(local_phase * math.pi)
                    target_form = 0.45 if viseme in ("a", "i") else -0.15

        idle_env_m = math.sin(idle_prog * math.pi) if idle_pose else 0.0
        if viseme == "closed" and idle_env_m > 0.15:
            am = str(idle_pose.get("arm_mode") or "")
            if am == "sip_tea":
                sip = 0.32 + 0.34 * math.sin(self.t * 6.5)
                viseme = "u" if sip > 0.42 else "o"
                target_open = sip * idle_env_m
                target_form = -0.35
            elif am == "groom":
                lick = 0.5 + 0.5 * math.sin(self.t * 8.2)
                viseme = "a" if lick > 0.55 else "u"
                target_open = 0.42 * lick * idle_env_m
                target_form = 0.35
            elif am == "warm_paws":
                viseme = "u"
                target_open = 0.46 * idle_env_m
                target_form = -0.45

        if viseme == "closed" and happy_mix > 0.65 and not whisper_active:
            viseme = "i"
            target_open = 0.12

        self.mouth_open_y = _exp_blend(self.mouth_open_y, _clamp(target_open, 0.0, 1.0), safe_dt, 0.042)
        self.mouth_form = _exp_blend(self.mouth_form, _clamp(target_form, -1.0, 1.0), safe_dt, 0.065)
        self.mouth_viseme = viseme if (self.mouth_open_y > 0.04 or viseme == "i") else "closed"
        return self.mouth_viseme, self.mouth_open_y, self.mouth_form

    def step(self, dt: float) -> dict[str, Any]:
        safe_dt = max(0.001, min(0.05, float(dt)))
        self.t += safe_dt

        # Advance startup entrance choreography if active
        if self._entrance_active:
            self.entrance_elapsed += safe_dt
            self._sync_entrance_state(trigger_events=True)

        # Advance #2 Bug Swat, #10 Goodnight Ritual & Fish Feast timelines
        if self.bug_phase != "none":
            self.bug_elapsed += safe_dt
            self._sync_bug_swat_state(trigger_events=True)
        if self.goodnight_phase not in ("none", "done"):
            self.goodnight_elapsed += safe_dt
            self._sync_goodnight_state(trigger_events=True)
        if self.fish_phase != "none":
            self.fish_elapsed += safe_dt
            self._sync_fish_feast_state(trigger_events=True)

        # Advance active idle micro-action
        if self.idle_action != "none":
            el_idle = self.t - self._idle_action_start
            if el_idle >= self._idle_action_dur:
                self._cancel_idle_action()
            else:
                self.idle_action_progress = _clamp(el_idle / max(0.1, self._idle_action_dur), 0.0, 1.0)
        idle_meta = IDLE_MICRO_ACTION_BY_ID.get(self.idle_action) or {}
        idle_pose = idle_meta.get("pose") or {}

        # Smooth squeezed transition & evolution flash decay
        squeeze_target = 1.0 if self.squeezed else 0.0
        self.squeeze_progress += (squeeze_target - self.squeeze_progress) * min(1.0, safe_dt * 10.0)
        if abs(squeeze_target - self.squeeze_progress) < 0.002:
            self.squeeze_progress = squeeze_target
        self.evolution_flash = max(0.0, self.evolution_flash - safe_dt * 1.15)

        # Smooth camera interpolation
        cam_blend = min(1.0, safe_dt * 7.5)
        self.cur_scale += (self.target_cam["scale"] - self.cur_scale) * cam_blend
        self.cur_cx += (self.target_cam["centerX"] - self.cur_cx) * cam_blend
        self.cur_cy += (self.target_cam["centerY"] - self.cur_cy) * cam_blend

        # Smooth gaze tracking (#2 spot locks eye focus onto scurrying bug!)
        dizzy_active = self.t < self.dizzy_until
        prox_chase = (
            (not self.is_hybrid_v6)
            and not dizzy_active
            and (self.t < self.proximity_chase_until)
            and ((self.t - self.last_typing_at) >= 1.4)
            and not self.squeezed
            and self.goodnight_phase == "none"
        )
        chase_active = (self.t < self.chase_until) and not dizzy_active
        reach_target_active = (not self.is_hybrid_v6) and (chase_active or prox_chase) and not dizzy_active and not self.compact_perch
        if self.is_hybrid_v6:
            self.reach_mix = 0.0
        else:
            self.reach_mix = _exp_blend(self.reach_mix, 1.0 if reach_target_active else 0.0, safe_dt, 0.068 if reach_target_active else 0.09)
        if self.reach_mix > 0.01:
            self.reach_grab_phase += safe_dt * 3.2
            g_phase = self.qa_grab_phase if self.qa_grab_phase is not None else (self.reach_grab_phase % 1.0)
            self.reach_grab_curl = 0.5 - 0.5 * math.cos(g_phase * math.pi * 2.0)
        else:
            self.reach_grab_curl = _exp_blend(self.reach_grab_curl, 0.0, safe_dt, 0.08)

        posture_on = (
            (not self.compact_perch)
            and (not reach_target_active)
            and (not dizzy_active)
            and (self.idle_action == "none")
            and ((self.t - self.last_typing_at) < 3.0)
            and not (
                self.mouse_tracking
                and (self.t < self.mouse_active_until)
                and not (self.right_down or self.t < self.right_tap_hold_until)
                and not (self.left_down or self.t < self.left_tap_hold_until)
            )
        )
        tp_tau_up = 0.025 if self.is_hybrid_v6 else 0.055
        self.typing_posture_mix = _exp_blend(self.typing_posture_mix, 1.0 if posture_on else 0.0, safe_dt, tp_tau_up if posture_on else 0.28)
        self.typing_focus_mix = _exp_blend(self.typing_focus_mix, 1.0 if posture_on else 0.0, safe_dt, 0.18 if posture_on else 0.35)
        raw_side_bias = (
            (0.08 if self.last_typed_side == "right" else -0.08)
            if (posture_on and (self.left_down or self.right_down or (self.t - self._last_key_down_t) < 0.55))
            else 0.0
        )
        self.typing_gaze_smooth_x = _exp_blend(self.typing_gaze_smooth_x, raw_side_bias, safe_dt, 0.45)
        self._step_ten_fingers(safe_dt)

        if self.bug_phase == "spot":
            gaze_x = max(-1.0, min(1.0, (self.bug_x - 360.0) / 140.0))
            gaze_y = max(-1.0, min(1.0, (self.bug_y - 240.0) / 160.0))
        elif self.idle_action == "catch_star":
            p_cs = self.idle_action_progress
            sx_cs = 344.0 + math.cos(p_cs * math.pi * 1.35) * 64.0
            sy_cs = 232.0 - math.sin(p_cs * math.pi) * 56.0
            gaze_x = _clamp((sx_cs - 512.0) / 260.0, -1.0, 1.0)
            gaze_y = _clamp((sy_cs - 330.0) / 220.0, -1.0, 1.0)
        elif self.idle_action == "count_stars":
            gaze_x = 0.15 + (0.58 - 0.15) * self.idle_action_progress
            gaze_y = -0.82
        elif idle_pose.get("look_scan"):
            gaze_x = math.sin(self.idle_action_progress * math.pi * 2.5) * 0.88
            gaze_y = math.cos(self.idle_action_progress * math.pi * 2.0) * 0.22
        elif "gaze" in idle_pose:
            gx_i, gy_i = idle_pose["gaze"]
            gaze_x, gaze_y = float(gx_i), float(gy_i)
        else:
            # Subtle organic micro-drift when idle
            gaze_x = _clamp(self.target_look_x + fbm_noise(self.t * 0.35, seed=5.1) * 0.06, -1.0, 1.0)
            gaze_y = _clamp(self.target_look_y + fbm_noise(self.t * 0.30, seed=9.7) * 0.04, -1.0, 1.0)
        if self.typing_focus_mix > 0.005 and not dizzy_active and self.idle_action == "none":
            tfm = self.typing_focus_mix
            # Calm focused-down gaze onto the keyboard (zero side-snap twitch or sine wobble)
            gaze_x = gaze_x + (self.typing_gaze_smooth_x - gaze_x) * tfm
            gaze_y = gaze_y + (0.72 - gaze_y) * tfm
        if self.reach_mix > 0.02:
            rx_gaze = _clamp((self.cursor_target_bx - 512.0) / 340.0, -1.0, 1.0)
            ry_gaze = _clamp((self.cursor_target_by - 310.0) / 260.0, -1.0, 1.0)
            gaze_x = gaze_x + (rx_gaze - gaze_x) * self.reach_mix
            gaze_y = gaze_y + (ry_gaze - gaze_y) * self.reach_mix
        look_blend = min(1.0, safe_dt * (16.0 if (chase_active or reach_target_active) else 10.5))
        self.prev_look_x = self.look_x
        self.look_x += (gaze_x - self.look_x) * look_blend
        self.look_y += (gaze_y - self.look_y) * look_blend

        # Decay tap pulses & drag inertia
        self.left_tap_pulse = max(0.0, self.left_tap_pulse - safe_dt * 6.5)
        self.right_tap_pulse = max(0.0, self.right_tap_pulse - safe_dt * 6.5)
        if self.t >= self._drag_active_until:
            self._drag_vel_x = _exp_blend(self._drag_vel_x, 0.0, safe_dt, 0.09)
            self._drag_vel_y = _exp_blend(self._drag_vel_y, 0.0, safe_dt, 0.09)

        # Idle 28s cozy lounge transition & automatic micro-action scheduler
        idle_sec = self.t - self.last_activity_at
        cozy_idle = idle_sec >= self.IDLE_LOUNGE_SEC
        if cozy_idle and not self._was_cozy_idle and self.t >= self.whisper_until:
            self.set_whisper("呼噜呼噜~ 好安静喵，本猫靠在椅背打个盹喵 🌙", 3.4, "cozy")
        self._was_cozy_idle = cozy_idle
        if self.expression_override != "auto" and self.t > self.expression_until:
            self.expression_override = "auto"

        if (
            self.idle_action == "none"
            and idle_sec >= 6.5
            and not self._entrance_active
            and not self.squeezed
            and self.bug_phase == "none"
            and self.goodnight_phase == "none"
            and not dizzy_active
            and not chase_active
            and self.t >= self._next_idle_action_at
        ):
            self.trigger_idle_action(None, whisper=(idle_sec < 24.5))

        cozy_active = (
            self.expression_override == "cozy"
            or cozy_idle
            or bool(idle_pose.get("cozy"))
        )
        headpat_active = self.t < self.headpat_until
        belly_pet_active = self.t < self.belly_pet_until
        tail_pet_active = self.t < self.tail_pet_until
        happy_active = (
            headpat_active
            or belly_pet_active
            or tail_pet_active
            or self.t < self.happy_until
            or self.expression_override in ("happy", "starry")
            or self.bug_phase == "victory"
            or self.goodnight_phase in ("recap", "lantern_wave")
            or bool(idle_pose.get("happy"))
        )

        # Smooth crossfade state machine (~220ms settle)
        target_happy = 1.0 if (happy_active and not dizzy_active) else 0.0
        self.happy_mix = _exp_blend(self.happy_mix, target_happy, safe_dt, 0.075)
        self.cozy_mix = _exp_blend(self.cozy_mix, 1.0 if cozy_active else 0.0, safe_dt, 0.095)
        cute_fists_active = (self.t < self.cute_fists_until) and not dizzy_active
        self.cute_fists_mix = _exp_blend(self.cute_fists_mix, 1.0 if cute_fists_active else 0.0, safe_dt, 0.075)

        target_blush = 0.35
        if headpat_active or belly_pet_active or tail_pet_active or (self.t < self.ear_blush_until):
            target_blush = 0.95
        elif "blush" in idle_pose:
            target_blush = float(idle_pose["blush"])
        elif happy_active:
            target_blush = 0.78
        elif cozy_active:
            target_blush = 0.62
        self.blush_mix = _exp_blend(self.blush_mix, target_blush, safe_dt, 0.085)

        target_squint = 0.0
        if "squint" in idle_pose:
            target_squint = float(idle_pose["squint"])
        elif cozy_active:
            target_squint = 0.80
        elif happy_active:
            target_squint = 0.45
        elif self.typing_focus_mix > 0.02 and not dizzy_active:
            target_squint = 0.18 * self.typing_focus_mix
        self.squint_mix = _exp_blend(self.squint_mix, target_squint, safe_dt, 0.095 if target_squint <= 0.2 else 0.075)

        target_brow = 0.0
        if self.bug_phase == "spot" or dizzy_active:
            target_brow = -0.45
        elif happy_active or chase_active:
            target_brow = 0.45
        elif cozy_active:
            target_brow = -0.20
        self.brow_y = _exp_blend(self.brow_y, target_brow, safe_dt, 0.075)

        typing_now = bool(self.left_down or self.right_down or (self.t - self._last_key_down_t) < 0.55)
        self.typing_mix = _exp_blend(
            self.typing_mix,
            1.0 if typing_now else 0.0,
            safe_dt,
            0.055 if typing_now else 0.11,
        )

        # Asymmetric blink + 18% double-blink
        blink_mix = self._step_blink(
            happy_active=happy_active,
            idle_pose=idle_pose,
            idle_prog=self.idle_action_progress,
        )

        # Auto ear twitch + harmonic/noise drift
        if self.t >= self.next_twitch_at:
            self.twitch_start = self.t
            self.twitch_side = "left" if random.random() < 0.5 else "right"
            self.next_twitch_at = self.t + 3.4 + random.random() * 3.0
        twitch_el = self.t - self.twitch_start
        ear_drift = fbm_noise(self.t * 0.85, seed=13.7) * 1.4
        ear_l_deg = ear_drift
        ear_r_deg = -ear_drift * 0.85
        if 0.0 <= twitch_el < 0.28:
            tw = math.sin((twitch_el / 0.28) * math.pi) * 6.2
            if self.twitch_side == "left":
                ear_l_deg -= tw
            else:
                ear_r_deg += tw
        if self.cute_fists_mix > 0.05:
            ear_l_deg -= 2.2 * self.cute_fists_mix * math.sin(self.t * 8.0)
            ear_r_deg += 2.2 * self.cute_fists_mix * math.sin(self.t * 8.0)
        ia_env_cur = math.sin(self.idle_action_progress * math.pi) if self.idle_action != "none" else 0.0
        if idle_pose.get("yawn"):
            ear_l_deg -= 10.5 * ia_env_cur
            ear_r_deg += 10.5 * ia_env_cur
        if chase_active or self.bug_phase == "spot" or idle_pose.get("ear_radar"):
            radar = math.sin(self.t * 9.5) * 8.5 * ia_env_cur if idle_pose.get("ear_radar") else 0.0
            ear_l_deg += 5.5 + radar
            ear_r_deg -= 5.5 - radar

        # Clean expired sparkles, trails, bubbles & 5s keypress window
        for i in range(len(self.sparkles) - 1, -1, -1):
            self.sparkles[i].age += safe_dt
            if self.sparkles[i].age >= self.sparkles[i].dur:
                self.sparkles.pop(i)
        self.trails = [
            tr
            for tr in self.trails
            if tr.end_t is None or (self.t - tr.end_t) < 1.4
        ]
        self.key_bubbles = [
            b for b in self.key_bubbles if (self.t - b.start_t) < b.dur
        ]
        cutoff_5s = self.t - 5.0
        self._key_press_timestamps = [ts for ts in self._key_press_timestamps if ts >= cutoff_5s]

        # Multi-frequency harmonic + fBm breathing & organic posture
        b_freq = 2.15
        breath = (
            0.72 * math.sin(self.t * b_freq)
            + 0.18 * math.sin(self.t * b_freq * 2.0 + 0.55)
            + 0.14 * fbm_noise(self.t * 0.45, seed=1.3)
        )
        chair_y = self.chair_bounce_spring.pos * 0.18 + breath * 1.4
        body_y = breath * 2.2 + self.chair_bounce_spring.pos * 0.22
        if self.idle_action == "stretch_yawn":
            body_y -= 9.5 * ia_env_cur
        body_x = self.look_x * 3.2 + self.hip_sway * 0.85
        if idle_pose.get("posture_shift"):
            body_x += math.sin(self.idle_action_progress * math.pi * 2.0) * 10.0

        head_sway = (
            math.sin(self.t * 1.35) * (1.2 if cozy_active else 0.45)
            + fbm_noise(self.t * 0.55, seed=7.1) * 0.85
        ) * (1.0 - 0.65 * self.typing_focus_mix)
        typing_head_tilt = _clamp(self.typing_gaze_smooth_x * 11.25, -0.9, 0.9)
        head_rot_deg = (
            self.look_x * 2.5 * (1.0 - self.typing_focus_mix)
            + typing_head_tilt * self.typing_focus_mix
            + head_sway
        )
        if "head_tilt_deg" in idle_pose:
            head_rot_deg += float(idle_pose["head_tilt_deg"]) * math.sin(self.idle_action_progress * math.pi) * 0.7
        if idle_pose.get("music_bob"):
            head_rot_deg += math.sin(self.t * 7.2) * 4.5
            body_y += abs(math.sin(self.t * 7.2)) * 2.4
        if idle_pose.get("head_nod"):
            nod_env = math.sin(self.idle_action_progress * math.pi)
            jolt = -4.0 * math.sin(((self.idle_action_progress - 0.82) / 0.18) * math.pi) if self.idle_action_progress > 0.82 else 0.0
            head_tx_extra = 0.0
            head_ty_extra = _clamp(10.0 * nod_env + math.sin(self.t * 2.4) * 2.2 * nod_env + jolt, -4.0, 10.0)
        else:
            head_tx_extra = 5.0 * ia_env_cur if self.idle_action == "chin_rest" else (-4.0 * ia_env_cur if self.idle_action == "peek_master" else 0.0)
            head_ty_extra = 3.0 * ia_env_cur if self.idle_action == "chin_rest" else (3.5 * ia_env_cur if self.idle_action == "peek_master" else 0.0)
            head_ty_extra += 3.0 * self.typing_focus_mix
        if dizzy_active:
            head_rot_deg += math.sin(self.t * 16.0) * 4.5
        head_rot_deg = _clamp(head_rot_deg, -9.5, 9.5)

        head_tx = body_x * 0.65 + _clamp(self.look_x * 4.8 + self.hip_sway * 0.25 + head_tx_extra, -7.5, 7.5)
        head_ty = body_y * 0.70 + _clamp(self.look_y * 3.2 + head_ty_extra, -5.0, 7.0)
        self._last_head_tx = head_tx
        self._last_head_ty = head_ty

        # 2D head velocity & acceleration driving 2D hair physics
        head_vx = (head_tx - self._prev_head_tx) / safe_dt
        head_vy = (head_ty - self._prev_head_ty) / safe_dt
        head_ax = _clamp((head_vx - self._prev_head_vx) / safe_dt, -2500.0, 2500.0)
        head_ay = _clamp((head_vy - self._prev_head_vy) / safe_dt, -2500.0, 2500.0)
        self._prev_head_tx, self._prev_head_ty = head_tx, head_ty
        self._prev_head_vx, self._prev_head_vy = head_vx, head_vy

        drag_fx = -self._drag_vel_x * 0.011
        drag_fy = -self._drag_vel_y * 0.009
        back_x = self.hair_back_spring.step(
            -self.look_x * 6.0 - head_ax * 0.0035 + drag_fx, 95.0, 9.5, safe_dt
        )
        back_y = self.hair_back_y_spring.step(
            -head_ay * 0.003 + breath * 0.8 + drag_fy, 105.0, 9.8, safe_dt
        )
        bangs_x = self.bangs_x_spring.step(
            -self.look_x * 2.2 - head_ax * 0.0018 + drag_fx * 0.45, 175.0, 11.2, safe_dt
        )
        bangs_y = self.bangs_y_spring.step(
            -head_ay * 0.0018 + drag_fy * 0.45, 175.0, 11.2, safe_dt
        )
        lock_lx = self.lock_l_spring.step(
            -self.look_x * 4.5 - head_ax * 0.0025 + drag_fx * 0.7, 130.0, 10.0, safe_dt
        )
        lock_ly = self.lock_l_y_spring.step(
            -head_ay * 0.002 + drag_fy * 0.6, 135.0, 10.2, safe_dt
        )
        lock_rx = self.lock_r_spring.step(
            -self.look_x * 4.5 - head_ax * 0.0025 + drag_fx * 0.7, 130.0, 10.0, safe_dt
        )
        lock_ry = self.lock_r_y_spring.step(
            -head_ay * 0.002 + drag_fy * 0.6, 135.0, 10.2, safe_dt
        )
        ahoge_x = self.ahoge_spring.step(
            -self.look_x * 5.0 - head_ax * 0.004 + drag_fx * 0.9, 165.0, 9.0, safe_dt
        )
        ahoge_y = self.ahoge_y_spring.step(
            -head_ay * 0.003 + drag_fy * 0.8, 165.0, 9.0, safe_dt
        )
        # 27-node coupled 2D spring-pendulum hair solver (2x sub-stepped, calm during typing)
        head_rot_vel = _clamp((head_rot_deg - self._prev_head_rot_deg) / safe_dt, -260.0, 260.0)
        self._prev_head_rot_deg = head_rot_deg
        typing_calm = 1.0 - 0.68 * self.typing_focus_mix
        pat_wave = math.sin(self.t * 14.0) * 4.5 if headpat_active else 0.0
        breeze_x = (
            math.sin(self.t * 1.15) * 1.8
            + math.sin(self.t * 2.35 + 1.1) * 0.75
            + fbm_noise(self.t * 0.52, seed=23.4) * 1.15
        ) * typing_calm
        breeze_y = (math.cos(self.t * 1.6 + 0.4) * 0.65 + breath * 0.55) * typing_calm
        sub_dt = min(0.025, safe_dt) * 0.5
        hair_chains_out: dict[str, list[list[float]]] = {}
        for cname, (cnt, base_k, zeta, drag_f) in self._hair_chain_specs.items():
            nodes = self._hair_chains[cname]
            side_sign = -1.0 if cname.endswith("L") else (1.0 if cname.endswith("R") else 0.0)
            rot_drive = head_rot_vel * 0.022 * typing_calm
            ext_x = (
                -self.look_x * (4.0 if "flow" in cname else 2.4) * typing_calm
                - head_ax * 0.0024 * drag_f * 4.0 * typing_calm
                + drag_fx * (drag_f * 4.2)
                + breeze_x * (1.15 if "flow" in cname else (0.95 if "lock" in cname else 0.65))
                + rot_drive * (1.0 if cname == "ahoge" else (0.55 if "flow" in cname else 0.35))
                + (pat_wave * (0.9 if "bangs" in cname or "bun" in cname else 0.45))
                + side_sign * math.sin(self.t * 0.88 + (0.0 if side_sign < 0 else 1.7)) * 0.55 * typing_calm
            )
            ext_y = (
                -head_ay * 0.0020 * drag_f * 4.0 * typing_calm
                + drag_fy * (drag_f * 3.8)
                + breeze_y * (0.9 if "flow" in cname else 0.5)
                + abs(pat_wave) * 0.18
            )
            for _sub in range(2):
                px_prev, py_prev = 0.0, 0.0
                for ni in range(cnt):
                    frac = (ni + 1) / max(1, cnt)
                    k_n = base_k * (1.12 - 0.36 * frac)
                    c_n = 2.0 * zeta * math.sqrt(k_n)
                    tx_n = px_prev * 0.82 + ext_x * (0.28 + 0.72 * frac)
                    ty_n = py_prev * 0.82 + ext_y * (0.28 + 0.72 * frac)
                    nx, ny, nvx, nvy = nodes[ni]
                    ax_n = (tx_n - nx) * k_n - nvx * c_n
                    ay_n = (ty_n - ny) * k_n - nvy * c_n
                    nvx = _clamp(nvx + ax_n * sub_dt, -180.0, 180.0)
                    nvy = _clamp(nvy + ay_n * sub_dt, -180.0, 180.0)
                    nx = _clamp(nx + nvx * sub_dt, -11.0, 11.0)
                    ny = _clamp(ny + nvy * sub_dt, -6.5, 6.5)
                    nodes[ni] = [nx, ny, nvx, nvy]
                    px_prev, py_prev = nx, ny
            hair_chains_out[cname] = [[round(n[0], 3), round(n[1], 3)] for n in nodes]

        # Squash & stretch spring (volume-preserving bounce)
        drag_lean = _clamp(self._drag_vel_y * 0.00004, -0.06, 0.06)
        self.squash_x_spring.step(-drag_lean * 0.75, 190.0, 11.5, safe_dt)
        self.squash_y_spring.step(drag_lean, 190.0, 11.5, safe_dt)
        squash_x = round(_clamp(1.0 + self.squash_x_spring.pos, 0.82, 1.18), 4)
        squash_y = round(_clamp(1.0 + self.squash_y_spring.pos, 0.82, 1.18), 4)

        self.chair_bounce_spring.step(0.0, 115.0, 8.2, safe_dt)
        self.belly_spring.step(0.0, 145.0, 9.5, safe_dt)
        ear_l_bump = self.ear_l_spring.step(0.0, 185.0, 9.5, safe_dt)
        ear_r_bump = self.ear_r_spring.step(0.0, 185.0, 9.5, safe_dt)
        hairpin_bump = self.hairpin_spring.step(0.0, 195.0, 10.0, safe_dt)
        cheek_l_indent = self.cheek_l_spring.step(0.0, 190.0, 10.5, safe_dt)
        cheek_r_indent = self.cheek_r_spring.step(0.0, 190.0, 10.5, safe_dt)
        arm_l_wiggle = self.arm_l_spring.step(0.0, 195.0, 11.0, safe_dt)
        arm_r_wiggle = self.arm_r_spring.step(0.0, 195.0, 11.0, safe_dt)
        kb_tap_bump = self.kb_tap_spring.step(0.0, 210.0, 12.0, safe_dt)
        ear_l_deg += ear_l_bump * 0.25
        ear_r_deg += ear_r_bump * 0.25

        claw_elapsed = self.t - self.claw_slash_start
        claw_slash_progress = claw_elapsed / 0.42 if 0.0 <= claw_elapsed <= 0.42 else -1.0

        scene_mode = (
            self.scene_override
            if self.scene_override != "auto"
            else self.active_scene
        )

        effective_left_down = (
            self.left_down
            or (self.t < self.left_tap_hold_until)
        )
        effective_right_down = (
            self.right_down
            or (self.t < self.right_tap_hold_until)
            or (self.bug_phase == "slap")
        )
        effective_right_pulse = max(self.right_tap_pulse, 0.9 if self.bug_phase == "slap" else 0.0)
        whisper_active = bool(self.whisper_text and self.t < self.whisper_until)
        whisper_text = self.whisper_text if whisper_active else ""

        tail_boost_active = (self.t < self.tail_wag_boost_until) or tail_pet_active
        tail_chain = self._step_tail_chain(
            safe_dt,
            body_tx=body_x,
            body_ty=body_y,
            tail_boost_active=tail_boost_active,
            tail_pet_active=tail_pet_active,
            idle_pose=idle_pose,
            drag_vx=self._drag_vel_x,
            drag_vy=self._drag_vel_y,
        )
        gesture_env = 0.0 if (reach_target_active or dizzy_active or typing_now or self.typing_posture_mix > 0.25 or self.cute_fists_mix > 0.05) else ia_env_cur
        left_arm_pose, right_arm_pose = self._step_arms(
            safe_dt,
            effective_left_down=effective_left_down,
            effective_right_down=effective_right_down,
            body_tx=body_x,
            body_ty=body_y,
            breath=breath,
            idle_pose=idle_pose,
            idle_prog=self.idle_action_progress,
            chase_active=chase_active,
            idle_gesture_env=gesture_env,
        )
        if abs(arm_l_wiggle) > 1e-4:
            left_arm_pose["elbow_deg"] = _clamp(left_arm_pose["elbow_deg"] + arm_l_wiggle * 0.35, -68.0, 68.0)
            left_arm_pose["wrist_deg"] = _clamp(left_arm_pose["wrist_deg"] + arm_l_wiggle * 0.55, -40.0, 40.0)
        if abs(arm_r_wiggle) > 1e-4:
            right_arm_pose["elbow_deg"] = _clamp(right_arm_pose["elbow_deg"] + arm_r_wiggle * 0.35, -68.0, 68.0)
            right_arm_pose["wrist_deg"] = _clamp(right_arm_pose["wrist_deg"] + arm_r_wiggle * 0.55, -40.0, 40.0)
        for k in EXTENDED_KEYS:
            c = k["code"]
            held = c in self.extended_pressed_codes
            side_k = k["side"]
            active_side_k = self._space_active_side if side_k == "space" else ("right" if side_k == "right" else "left")
            tap_hold_ok = (
                (c == self._right_tap_code and self.t < self.right_tap_hold_until)
                if active_side_k == "right"
                else (c == self._left_tap_code and self.t < self.left_tap_hold_until)
            )
            is_active = held or (self.is_hybrid_v6 and tap_hold_ok)
            prev_a = self.key_press_anim.get(c, 0.0)
            if not is_active and prev_a < 0.005:
                self.key_press_anim.pop(c, None)
                self._key_press_start.pop(c, None)
                continue
            if is_active:
                if self.is_hybrid_v6 and not self.compact_perch:
                    kx, ky = get_keycap_stage_pos(self.desk_kb_quad, c, active_side_k)
                    hx, hy = self._right_hand_target if active_side_k == "right" else self._left_hand_target
                    d_key = math.hypot(hx - kx, hy - ky)
                    contact = 1.0 if d_key <= 14.0 else _clamp((34.0 - d_key) / 20.0, 0.0, 1.0)
                    if held and (self.t - self._key_press_start.get(c, self.t)) >= 0.14:
                        contact = max(contact, 0.75)
                    tgt_a = contact
                else:
                    tgt_a = 1.0
            else:
                tgt_a = 0.0
            nxt_a = _exp_blend(prev_a, tgt_a, safe_dt, 0.018 if tgt_a > prev_a else 0.065)
            if nxt_a < 0.005 and not is_active:
                self.key_press_anim.pop(c, None)
                self._key_press_start.pop(c, None)
            else:
                self.key_press_anim[c] = nxt_a
        mouth_viseme, mouth_open_y, mouth_form = self._step_lip_sync(
            safe_dt,
            whisper_active=whisper_active,
            happy_mix=self.happy_mix,
            dizzy_active=dizzy_active,
            idle_pose=idle_pose,
            idle_prog=self.idle_action_progress,
        )

        hair_physics = {
            "back_x": round(back_x, 3),
            "back_y": round(back_y, 3),
            "bangs_x": round(bangs_x, 3),
            "bangs_y": round(bangs_y, 3),
            "lock_l_x": round(lock_lx, 3),
            "lock_l_y": round(lock_ly, 3),
            "lock_r_x": round(lock_rx, 3),
            "lock_r_y": round(lock_ry, 3),
            "ahoge_x": round(ahoge_x, 3),
            "ahoge_y": round(ahoge_y, 3),
            "chains": hair_chains_out,
        }

        idle_gesture_l, idle_gesture_r = _get_idle_gesture_arm_mask(self.idle_action, gesture_env, self.compact_perch)
        wink_r = 0.90 * ia_env_cur if idle_pose.get("wink_r") else 0.0

        w_blink = _clamp(max(blink_mix, wink_r), 0.0, 1.0)
        w_happy = _clamp(self.happy_mix if not dizzy_active else 0.0, 0.0, 1.0)
        w_sleepy = _clamp(
            max(
                self.cozy_mix,
                ia_env_cur if self.idle_action == "desk_doze" else 0.0,
                0.75 if (scene_mode == "night" and self.typing_mix < 0.2) else 0.0,
            ),
            0.0,
            1.0,
        )
        w_comfort = _clamp(
            max(
                0.85 if scene_mode == "comfort" else 0.0,
                ia_env_cur if self.idle_action in ("sip_milk_tea", "warm_paws") else 0.0,
            ),
            0.0,
            1.0,
        )
        w_curious = _clamp(
            max(
                ia_env_cur
                if self.idle_action in ("ear_radar", "look_around", "count_stars", "peek_master", "play_tail", "catch_star")
                else 0.0,
                0.85 if (chase_active or self.bug_phase == "spot") else 0.0,
            ),
            0.0,
            1.0,
        )
        w_focus = _clamp(
            max(
                self.typing_mix if self.typing_mix > 0.35 else 0.0,
                0.85 if scene_mode == "academic" else 0.0,
            ),
            0.0,
            1.0,
        )
        expr_weights: dict[str, float] = {
            "expr_blink": round(w_blink, 4),
            "expr_happy_purr": round(w_happy, 4),
            "expr_focus": round(w_focus, 4),
            "expr_curious": round(w_curious, 4),
            "expr_comfort": round(w_comfort, 4),
            "expr_sleepy": round(w_sleepy, 4),
        }

        walking_in = self.cat_visible and abs(self.entrance_offset_x) > 1.5
        # Mouse tracking grab & pad sweep state (viewer-RIGHT hand + white mouse live in pose_left_tap)
        mouse_want = (
            self.is_hybrid_v6
            and self.mouse_tracking
            and not self.squeezed
            and not self.compact_perch
            and not walking_in
            and not effective_right_down
            and not dizzy_active
            and self.goodnight_phase == "none"
            and self.idle_action == "none"
            and self.cute_fists_mix < 0.05
            and (self.t - self._last_right_typing_at) > 0.35
            and (self.t < self.mouse_active_until)
        )
        self.mouse_grab_mix = _exp_blend(
            self.mouse_grab_mix,
            1.0 if mouse_want else 0.0,
            safe_dt,
            0.09 if mouse_want else 0.14,
        )
        tgt_sw_x = _clamp(self.look_x * 22.0, -22.0, 22.0) if self.mouse_tracking else 0.0
        tgt_sw_y = _clamp(self.look_y * 9.5, -9.5, 9.5) if self.mouse_tracking else 0.0
        self._mouse_prev_sweep_x = self.mouse_sweep_x
        self._mouse_prev_sweep_y = self.mouse_sweep_y
        self.mouse_sweep_x = _exp_blend(self.mouse_sweep_x, tgt_sw_x, safe_dt, 0.075)
        self.mouse_sweep_y = _exp_blend(self.mouse_sweep_y, tgt_sw_y, safe_dt, 0.075)
        sw_vx = (self.mouse_sweep_x - self._mouse_prev_sweep_x) / safe_dt
        tgt_tilt = _clamp(sw_vx * 0.065 + self.mouse_sweep_x * 0.16, -10.5, 10.5)
        self.mouse_tilt_deg = _exp_blend(self.mouse_tilt_deg, tgt_tilt, safe_dt, 0.08)
        self.mouse_click_flash = max(0.0, self.mouse_click_flash - safe_dt * 3.8)

        w_both_tap = 0.0
        w_left_tap = 0.0
        w_right_tap = 0.0
        if not self.is_hybrid_v6 and not self.compact_perch and not walking_in:
            if effective_left_down and effective_right_down:
                w_both_tap = _clamp(
                    max(self.left_tap_pulse, effective_right_pulse, 1.0 if (self.left_down and self.right_down) else 0.0),
                    0.0,
                    1.0,
                )
            elif effective_left_down:
                w_left_tap = _clamp(max(self.left_tap_pulse, 1.0 if self.left_down else 0.0), 0.0, 1.0)
            elif effective_right_down:
                w_right_tap = _clamp(max(effective_right_pulse, 1.0 if self.right_down else 0.0), 0.0, 1.0)
        elif self.is_hybrid_v6 and not self.compact_perch and not walking_in and self.mouse_grab_mix > 0.01:
            # Verified inverted name in build_v6_rig.py / atlas: pose_left_tap = viewer-RIGHT arm + white wireless mouse
            w_left_tap = _clamp(self.mouse_grab_mix, 0.0, 1.0)
        w_knead_kb = (
            _clamp(ia_env_cur, 0.0, 1.0)
            if (self.idle_action == "wipe_keyboard" and not self.compact_perch and not walking_in)
            else 0.0
        )
        w_cute_fists = _clamp(self.cute_fists_mix, 0.0, 1.0) if (self.cute_fists_mix > 0.01 and not walking_in) else 0.0
        pose_weights: dict[str, float] = {
            "pose_left_tap": round(w_left_tap, 4),
            "pose_right_tap": round(w_right_tap, 4),
            "pose_both_tap": round(w_both_tap, 4),
            "pose_knead_kb": round(w_knead_kb, 4),
            "pose_cute_fists": round(w_cute_fists, 4),
        }
        active_pose = max(pose_weights.items(), key=lambda kv: kv[1])[0] if any(v > 0.01 for v in pose_weights.values()) else None

        cubism_params: dict[str, float] = {
            "ParamAngleX": round(self.look_x * 26.0, 3),
            "ParamAngleY": round(-self.look_y * 22.0, 3),
            "ParamAngleZ": round(_clamp(head_rot_deg, -30.0, 30.0), 3),
            "ParamEyeLOpen": round(1.0 - blink_mix, 4),
            "ParamEyeROpen": round(max(0.0, 1.0 - max(blink_mix, wink_r)), 4),
            "ParamEyeBallX": round(self.look_x, 4),
            "ParamEyeBallY": round(-self.look_y, 4),
            "ParamBrowLY": round(self.brow_y, 4),
            "ParamBrowRY": round(self.brow_y, 4),
            "ParamMouthOpenY": round(mouth_open_y, 4),
            "ParamMouthForm": round(mouth_form, 4),
            "ParamCheek": round(self.blush_mix, 4),
            "ParamSmile": round(self.happy_mix, 4),
            "ParamBreath": round(_clamp(0.5 + 0.5 * breath, 0.0, 1.0), 4),
            "ParamBodyAngleX": round(self.look_x * 8.0 + self.hip_sway * 0.5, 3),
            "ParamBodyAngleY": round(body_y * 1.6, 3),
            "ParamBodyAngleZ": round(self.hip_sway * 0.6, 3),
            "ParamSquashX": squash_x,
            "ParamSquashY": squash_y,
            "ParamHairFront": round(_clamp(bangs_x / 10.0, -1.0, 1.0), 4),
            "ParamHairSide": round(_clamp((lock_lx + lock_rx) / 14.0, -1.0, 1.0), 4),
            "ParamHairBack": round(_clamp(back_x / 12.0, -1.0, 1.0), 4),
            "ParamTailWag": round(_clamp(tail_chain[2][0] / 0.35, -1.0, 1.0), 4),
            "ParamArmLShoulder": left_arm_pose["shoulder_deg"],
            "ParamArmLElbow": left_arm_pose["elbow_deg"],
            "ParamArmLHand": left_arm_pose["wrist_deg"],
            "ParamArmRShoulder": right_arm_pose["shoulder_deg"],
            "ParamArmRElbow": right_arm_pose["elbow_deg"],
            "ParamArmRHand": right_arm_pose["wrist_deg"],
        }

        return {
            "t": self.t,
            "breath": breath,
            "look_x": self.look_x,
            "look_y": self.look_y,
            "chair_tx": self.look_x * 1.5,
            "chair_ty": chair_y,
            "body_tx": body_x,
            "body_ty": body_y,
            "head_tx": head_tx,
            "head_ty": head_ty,
            "head_rot_deg": head_rot_deg,
            "iris_dx": self.look_x * float(self.iris_travel.get("maxX", 2.9)),
            "iris_dy": self.look_y * float(self.iris_travel.get("maxY", 2.1)),
            "hair_back_dx": back_x,
            "lock_l_deg": lock_lx * 0.32 + math.sin(self.t * 1.8) * 1.4,
            "lock_r_deg": lock_rx * 0.32 - math.sin(self.t * 1.8 + 0.5) * 1.4,
            "ahoge_deg": ahoge_x * 0.45 + math.sin(self.t * 2.6) * 2.2,
            "ear_l_deg": ear_l_deg,
            "ear_r_deg": ear_r_deg,
            "blink_mix": blink_mix,
            "happy_mix": round(self.happy_mix, 4),
            "cozy_mix": round(self.cozy_mix, 4),
            "blush_mix": round(self.blush_mix, 4),
            "squint_mix": round(self.squint_mix, 4),
            "brow_y": round(self.brow_y, 4),
            "typing_mix": round(self.typing_mix, 4),
            "headpat_active": headpat_active,
            "belly_pet_active": belly_pet_active,
            "belly_squish": self.belly_spring.pos,
            "tail_pet_active": tail_pet_active,
            "cozy_active": cozy_active,
            "left_down": effective_left_down,
            "right_down": effective_right_down,
            "left_tap_pulse": self.left_tap_pulse,
            "right_tap_pulse": effective_right_pulse,
            "whisper_active": whisper_active,
            "whisper_text": whisper_text,
            "whisper_kind": self.whisper_kind,
            "scene_mode": scene_mode,
            "milestone": dict(self.milestone),
            "entrance_phase": self.entrance_phase,
            "cat_visible": self.cat_visible,
            "entrance_offset_x": self.entrance_offset_x,
            "entrance_hop_y": self.entrance_hop_y,
            "squeezed": self.squeezed,
            "squeeze_progress": self.squeeze_progress,
            "squeeze_quote": self.squeeze_quote,
            "desk_active_keys": list(self.desk_active_keys),
            "recent_typed_text": self.recent_typed_text,
            "evolution_flash": self.evolution_flash,
            "chase_active": chase_active,
            "claw_slash_progress": claw_slash_progress,
            "claw_slash_side": self.claw_slash_side,
            "dizzy_active": dizzy_active,
            "bug_phase": self.bug_phase,
            "bug_x": self.bug_x,
            "bug_y": self.bug_y,
            "bug_progress": self.bug_progress,
            "goodnight_phase": self.goodnight_phase,
            "goodnight_alpha": self.goodnight_alpha,
            "goodnight_summary": dict(self.goodnight_summary),
            "goodnight_finished": self.goodnight_finished,
            # v5 ArtMesh & Cubism extensions
            "params": cubism_params,
            "mouth_viseme": mouth_viseme,
            "mouth_open_y": round(mouth_open_y, 4),
            "mouth_form": round(mouth_form, 4),
            "tail_chain": tail_chain,
            "left_arm_pose": dict(left_arm_pose),
            "right_arm_pose": dict(right_arm_pose),
            "arm_joints": {k: dict(v) for k, v in self.arm_joints.items()},
            "idle_action": self.idle_action,
            "idle_action_progress": round(self.idle_action_progress, 4),
            "idle_gesture_l": round(idle_gesture_l, 4),
            "idle_gesture_r": round(idle_gesture_r, 4),
            "wink_r": round(wink_r, 4),
            "squash_x": squash_x,
            "squash_y": squash_y,
            "compact_perch": self.compact_perch,
            "hair_physics": hair_physics,
            "walk_stride_phase": round(self.walk_stride_phase, 4),
            "hip_sway": round(self.hip_sway, 3),
            "arm_swing": round(self.arm_swing, 3),
            "typing_posture_mix": round(self.typing_posture_mix, 4),
            "typing_focus_mix": round(self.typing_focus_mix, 4),
            "key_press_anim": dict(self.key_press_anim),
            "fingers": {
                side: [dict(f) for f in self.fingers[side]] for side in ("left", "right")
            },
            "reach_mix": round(self.reach_mix, 4),
            "reach_grab_curl": round(self.reach_grab_curl, 4),
            "reach_side": self.claw_slash_side,
            "cursor_target_bx": round(self.cursor_target_bx, 2),
            "cursor_target_by": round(self.cursor_target_by, 2),
            "use_articulated_hands": bool(not self.is_hybrid_v6 and not self.squeezed and not self.compact_perch and self.cute_fists_mix < 0.35),
            "is_hybrid_v6": self.is_hybrid_v6,
            "rig_model": self.rig_model,
            "expr_weights": expr_weights,
            "pose_weights": pose_weights,
            "active_pose": active_pose,
            "skin": str(self.manifest.get("skin") or ("grown-adult" if self.is_hybrid_v6 else "starry-modest")),
            "hairpin_bump": round(hairpin_bump, 4),
            "cheek_l_indent": round(cheek_l_indent, 4),
            "cheek_r_indent": round(cheek_r_indent, 4),
            "kb_tap_offset": round(kb_tap_bump * 0.08, 4),
            "cute_fists_mix": round(self.cute_fists_mix, 4),
            "fish_phase": self.fish_phase,
            "fish_progress": round(self.fish_progress, 4),
            "fish_bites": int(self.fish_bites),
            "tail_wag_boost": tail_boost_active,
            "language": self._resolved_lang(),
            "mouse_grab_mix": round(self.mouse_grab_mix, 4),
            "mouse_sweep_x": round(self.mouse_sweep_x, 3),
            "mouse_sweep_y": round(self.mouse_sweep_y, 3),
            "mouse_tilt_deg": round(self.mouse_tilt_deg, 3),
            "mouse_click_flash": round(self.mouse_click_flash, 4),
            "wpm": self.get_wpm(),
            "keys_per_5s": self.get_keys_per_5s(),
            "center_reach_left": round(self._left_center_reach, 3),
            "center_reach_right": round(self._right_center_reach, 3),
            "left_active_key": self._left_active_key_code if effective_left_down else None,
            "right_active_key": self._right_active_key_code if effective_right_down else None,
            "active_key_x_left": round(float(self._left_hand_target[0]), 2),
            "active_key_x_right": round(float(self._right_hand_target[0]), 2),
        }


def read_agent_state(data_dir: str | Path | None = None) -> dict[str, Any]:
    """Read shared agent-state.json written by sidecar telemetry (returns safe idle default)."""
    base = Path(data_dir) if data_dir is not None else default_plugin_data_dir()
    path = base / "agent-state.json"
    default_state: dict[str, Any] = {
        "state": "idle",
        "conversationId": None,
        "toolName": None,
        "detail": "",
        "workflowState": None,
        "updatedAtMs": 0,
    }
    try:
        if not path.exists():
            return default_state
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return default_state
        valid = set(SHARED_RULES.get("agentStates") or ("idle", "thinking", "running_tool", "waiting_approval", "error", "done"))
        st = str(data.get("state") or "idle")
        return {
            "state": st if st in valid else "idle",
            "conversationId": str(data.get("conversationId")) if data.get("conversationId") else None,
            "toolName": str(data.get("toolName")) if data.get("toolName") else None,
            "detail": str(data.get("detail") or "")[:160],
            "workflowState": str(data.get("workflowState")) if data.get("workflowState") else None,
            "updatedAtMs": int(data.get("updatedAtMs") or 0),
        }
    except Exception as exc:
        _LOG.debug("Failed to read agent-state.json: %s", exc)
        return default_state


def read_quota_snapshot(samples_path: str | Path | None = None) -> dict[str, dict[str, Any]]:
    """Parse latest active Gemini/3p quota pools from agy-powertools quota-samples.json."""
    if samples_path is not None:
        path = Path(samples_path)
    else:
        env_app = os.environ.get("ANTIGRAVITY_APP_DATA_DIR", "").strip()
        root = Path(env_app) if env_app else (Path.home() / ".gemini" / "antigravity")
        path = root / "plugin_data" / "agy-powertools" / "quota-samples.json"
    out: dict[str, dict[str, Any]] = {}
    try:
        if not path.exists():
            return out
        rows = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(rows, list):
            return out
        best: dict[str, tuple[int, dict[str, Any]]] = {}
        for row in rows:
            if not isinstance(row, dict) or not row.get("active", True):
                continue
            rid = str(row.get("id") or "").lower()
            cps = row.get("checkpoints") or []
            if not isinstance(cps, list) or not cps:
                continue
            last_cp = cps[-1] if isinstance(cps[-1], dict) else {}
            frac = last_cp.get("fraction")
            if not isinstance(frac, (int, float)):
                continue
            last_at = int(row.get("lastAt") or last_cp.get("atMs") or 0)
            family = "gemini" if "gemini" in rid else ("3p" if "3p" in rid or "claude" in rid else "")
            window = "5h" if "5h" in rid else ("weekly" if "weekly" in rid else "")
            if not family or not window:
                continue
            key = f"{family}:{window}"
            prev = best.get(key)
            if prev is None or last_at >= prev[0]:
                best[key] = (
                    last_at,
                    {
                        "fraction": max(0.0, min(1.0, float(frac))),
                        "resetTimeMs": int(row.get("resetTimeMs") or 0),
                        "lastAt": last_at,
                    },
                )
        for key, (_, info) in best.items():
            fam, win = key.split(":", 1)
            out.setdefault(fam, {})[win] = info
        return out
    except Exception as exc:
        _LOG.debug("Failed to read quota-samples.json: %s", exc)
        return out


def request_jump_to_conversation(
    data_dir: str | Path | None, conversation_id: str | None
) -> bool:
    """Write jump-request.json for sidecar CDP focus and bring Antigravity window to front on Windows."""
    cid = str(conversation_id or "").strip()
    if not cid or not re.match(r"^[a-zA-Z0-9_-]{6,128}$", cid):
        return False
    base = Path(data_dir) if data_dir is not None else default_plugin_data_dir()
    try:
        base.mkdir(parents=True, exist_ok=True)
        target = base / "jump-request.json"
        tmp = base / f"jump-request.{os.getpid()}.tmp"
        payload = {"conversationId": cid, "requestedAtMs": int(time.time() * 1000)}
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, target)
    except Exception as exc:
        _LOG.debug("Failed to write jump-request.json: %s", exc)
        return False
    if os.name == "nt":
        try:
            import ctypes

            user32 = ctypes.windll.user32
            found_hwnd: list[int] = []

            def _enum_cb(hwnd: int, _lp: int) -> bool:
                if not user32.IsWindowVisible(hwnd):
                    return True
                length = user32.GetWindowTextLengthW(hwnd)
                if length <= 0:
                    return True
                buf = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buf, length + 1)
                if "antigravity" in buf.value.lower():
                    found_hwnd.append(hwnd)
                    return False
                return True

            WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
            user32.EnumWindows(WNDENUMPROC(_enum_cb), 0)
            if found_hwnd:
                hwnd = found_hwnd[0]
                user32.ShowWindow(hwnd, 9)
                user32.SetForegroundWindow(hwnd)
        except Exception as exc:
            _LOG.debug("Foreground Antigravity window lookup failed: %s", exc)
    return True


PERSONA_MD_FILENAME = "catgirl-persona.md"
PERSONA_SCENES: tuple[str, ...] = (
    "headpat",
    "bellyPet",
    "tailPet",
    "typingBurst",
    "taskComplete",
    "errorComfort",
    "nightCompanion",
    "welcome",
)

_DEFAULT_PERSONA_RULES_BODY = "\n".join([
    "- 称呼：可亲昵称呼用户「主人」，但不要生硬复读用户原文关键词（禁止「刚才聊『xxx』的时候…」）。",
    "- 风格：自然、灵动、带一点俏皮猫娘尾音（喵~ / nya~），回复简洁不过分甜腻。",
    "- 禁区：你可以在下方自由补充禁止提及的话题、禁忌口癖或专属设定；你的手写行永不被自动覆盖。",
])


def build_default_persona_markdown() -> str:
    scene_blocks = "\n\n".join(f"### {scene}" for scene in PERSONA_SCENES)
    return (
        "# Gemini 娘专属人设档案 (Catgirl Persona)\n\n"
        "> 说明：开启「对话习惯记录与专属人设定制」后生效；关闭开关即立刻停止扫描并完全退回猫娘原生台词。\n"
        "> 带有 `[AI]` 前缀的条目由 AI 自动/手动提炼更新；你手写或去掉 `[AI]` 的条目会始终保留，并可随时直接在 Antigravity 对话中让助手帮你修改此文件。\n\n"
        "## 用户画像与说话习惯\n"
        "- 常用语气特征：开启记录并聊天后将自动/AI 归纳于此\n\n"
        "## 专属猫娘互动人设与禁区\n"
        f"{_DEFAULT_PERSONA_RULES_BODY}\n\n"
        "## 分场景专属台词池\n"
        "> 每个场景下写 `- 台词内容` 即可（支持 `{tokens}`、`{dur}`、`{name}` 等占位符）；留空则使用该场景原生台词。\n\n"
        f"{scene_blocks}\n"
    )


def parse_persona_markdown(md_text: str) -> dict[str, Any]:
    custom_lines: dict[str, list[str]] = {s: [] for s in PERSONA_SCENES}
    manual_lines: dict[str, list[str]] = {s: [] for s in PERSONA_SCENES}
    ai_lines: dict[str, list[str]] = {s: [] for s in PERSONA_SCENES}
    rules_lines: list[str] = []
    section = ""
    cur_scene = ""
    for raw_line in str(md_text or "").replace("\r\n", "\n").split("\n"):
        trimmed = raw_line.strip()
        if not trimmed or trimmed.startswith(">") or trimmed.startswith("<!--"):
            continue
        if trimmed.startswith("## "):
            title = trimmed[3:].strip()
            if "专属猫娘" in title or "人设" in title or "禁区" in title or "Persona" in title:
                section = "rules"
            elif "台词" in title or "Scene" in title or "Lines" in title:
                section = "scenes"
            else:
                section = "other"
            cur_scene = ""
            continue
        if trimmed.startswith("### "):
            heading = trimmed[4:].strip()
            cur_scene = heading if heading in custom_lines else ""
            section = "scenes"
            continue
        if trimmed.startswith("- "):
            item = trimmed[2:].strip()
            if not item or item.startswith("<!--"):
                continue
            is_ai = bool(re.match(r"^\[AI\](?:\s+|$)", item, flags=re.IGNORECASE) or re.search(r"\s*\[AI\]$", item, flags=re.IGNORECASE))
            clean_item = re.sub(r"^\[AI\]\s*|\s*\[AI\]$", "", item, flags=re.IGNORECASE).strip()
            if not clean_item:
                continue
            if section == "rules" and not is_ai:
                rules_lines.append(clean_item)
            elif section == "scenes" and cur_scene:
                if clean_item not in custom_lines[cur_scene] and len(custom_lines[cur_scene]) < 24:
                    custom_lines[cur_scene].append(clean_item)
                target_bucket = ai_lines if is_ai else manual_lines
                if clean_item not in target_bucket[cur_scene]:
                    target_bucket[cur_scene].append(clean_item)
    total_lines = sum(len(v) for v in custom_lines.values())
    rules_summary = " / ".join(r[:48] for r in rules_lines[:3])
    return {
        "customLines": custom_lines,
        "manualLines": manual_lines,
        "aiLines": ai_lines,
        "personaTotalLines": total_lines,
        "personaRulesSummary": rules_summary,
    }


def _write_text_atomic(path: Path, text: str) -> bool:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.parent / f".{path.name}.{os.getpid()}.{time.monotonic_ns()}.tmp"
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)
        return True
    except Exception:
        return False


def _strip_ai_lines_from_persona_md(md_text: str) -> str:
    kept: list[str] = []
    for line in str(md_text or "").replace("\r\n", "\n").split("\n"):
        if re.match(r"^\s*-\s*(?:\[AI\](?:\s+|$)|.+\[AI\]\s*$)", line, flags=re.IGNORECASE):
            continue
        kept.append(line)
    return "\n".join(kept).rstrip() + "\n"


def _empty_owner_style_profile() -> dict[str, Any]:
    os_rules = SHARED_RULES.get("ownerStyle") or {}
    enabled = bool(os_rules.get("enabled", False))
    return {
        "version": 1,
        "enabled": enabled,
        "optInDefaultMigrated": True,
        "noticeDismissed": bool(os_rules.get("noticeSeen", False)),
        "totalTraces": 0,
        "lastUpdatedAt": 0,
        "recentTraces": [],
        "recentTopics": [],
        "topPhrases": [],
        "fillers": [],
        "punctuationProfile": {
            "tildeRate": 0.0,
            "exclaimRate": 0.0,
            "ellipsisRate": 0.0,
            "questionRate": 0.0,
            "periodRate": 0.0,
        },
        "avgLen": 0.0,
        "activeHours": {},
        "stylePromptHint": "",
        "tokenMode": "local_zero_token" if enabled else "off",
        "aiDistillEnabled": bool(os_rules.get("aiDistillEnabled", False)),
        "aiModel": str(os_rules.get("aiModel") or "gemini-2.5-flash"),
        "aiDailyCount": 0,
        "aiDailyCap": int(os_rules.get("dailyAiCap", 5)),
        "aiDayKey": datetime.now().strftime("%Y-%m-%d"),
        "aiEstimatedTokensPerRun": int(os_rules.get("aiEstimatedTokensPerRun", 1800)),
        "lastAiTokensUsed": 0,
        "lastAiDistilledAt": 0,
        "aiProfileSummary": None,
        "customLines": {s: [] for s in PERSONA_SCENES},
        "personaPath": "",
        "personaExists": False,
        "personaUpdatedAt": 0,
        "personaRulesSummary": "",
        "personaTotalLines": 0,
    }


def format_owner_mirrored_whisper(
    text: str,
    profile: dict[str, Any] | None,
    *,
    lang: str = "zh",
    kind: str = "normal",
) -> str:
    """Blend subtle learned owner punctuation/topic phrasing into a pet whisper."""
    base = str(text or "").strip()
    if not base or not isinstance(profile, dict) or not profile.get("enabled", False):
        return base
    if int(profile.get("totalTraces") or 0) <= 0:
        return base
    out = base
    punct = profile.get("punctuationProfile") or {}
    if kind in ("normal", "happy", "cozy") and len(out) <= 42 and out[-1:] not in ("~", "！", "!", "…", "?", "？", "✨", "♡", "♪", "🌙"):
        if float(punct.get("tildeRate") or 0.0) >= 0.28:
            out += "~"
        elif float(punct.get("exclaimRate") or 0.0) >= 0.35:
            out += "!" if lang == "en" else "！"
    return out


class OwnerStyleStore:
    """Syncs Owner Style / Chat Memory via Sidecar HTTP API with atomic offline file fallback."""

    def __init__(self, data_dir: Path | None = None, sidecar_url: str | None = None) -> None:
        self.data_dir = Path(data_dir) if data_dir is not None else default_plugin_data_dir()
        self._explicit_url = sidecar_url.rstrip("/") if sidecar_url else None
        self._last_payload: dict[str, Any] | None = None
        self._persona_cache: tuple[tuple[int, int], dict[str, Any]] | None = None

    def _profile_path(self) -> Path:
        return self.data_dir / "owner-style.json"

    def _secret_path(self) -> Path:
        return self.data_dir / "owner-style-secret.json"

    def persona_path(self) -> Path:
        return self.data_dir / PERSONA_MD_FILENAME

    def ensure_persona_file(self) -> Path:
        p = self.persona_path()
        if not p.exists():
            _write_text_atomic(p, build_default_persona_markdown())
            self._persona_cache = None
        return p

    def load_persona_info(self) -> dict[str, Any]:
        p = self.persona_path()
        if not p.exists():
            return {
                "personaPath": str(p),
                "personaExists": False,
                "personaUpdatedAt": 0,
                "personaRulesSummary": "",
                "personaTotalLines": 0,
                "customLines": {s: [] for s in PERSONA_SCENES},
            }
        try:
            st = p.stat()
            sig = (int(st.st_mtime_ns), int(st.st_size))
            if self._persona_cache is not None and self._persona_cache[0] == sig:
                return dict(self._persona_cache[1])
            parsed = parse_persona_markdown(p.read_text(encoding="utf-8"))
            info = {
                "personaPath": str(p),
                "personaExists": True,
                "personaUpdatedAt": round(st.st_mtime * 1000),
                "personaRulesSummary": parsed["personaRulesSummary"],
                "personaTotalLines": parsed["personaTotalLines"],
                "customLines": parsed["customLines"],
            }
            self._persona_cache = (sig, info)
            return dict(info)
        except Exception:
            return {
                "personaPath": str(p),
                "personaExists": False,
                "personaUpdatedAt": 0,
                "personaRulesSummary": "",
                "personaTotalLines": 0,
                "customLines": {s: [] for s in PERSONA_SCENES},
            }

    def open_persona_md(self) -> dict[str, Any]:
        code, payload = self._http_json("POST", "/api/owner-style/open-md", body={}, timeout=1.0)
        if 200 <= code < 300 and isinstance(payload, dict):
            return payload
        p = self.ensure_persona_file()
        try:
            if sys.platform == "win32" and hasattr(os, "startfile"):
                os.startfile(str(p))  # type: ignore[attr-defined]
            elif sys.platform == "darwin":
                subprocess.Popen(["open", str(p)])
            else:
                subprocess.Popen(["xdg-open", str(p)])
            return {"ok": True, "path": str(p)}
        except Exception as exc:
            return {"ok": False, "path": str(p), "error": str(exc)}

    def _discover_api_base(self) -> str:
        if self._explicit_url:
            return self._explicit_url
        env_port = os.environ.get("ANTIGRAVITY_SIDECAR_WEB_PORT", "").strip()
        if env_port.isdigit():
            return f"http://127.0.0.1:{env_port}"
        try:
            st_p = self.data_dir / "overlay-status.json"
            if st_p.exists():
                st = json.loads(st_p.read_text(encoding="utf-8"))
                base = str(st.get("apiBase") or "").strip().rstrip("/")
                if base.startswith("http://127.0.0.1:"):
                    return base
                sp = st.get("sidecarPort")
                if isinstance(sp, int) and 1 <= sp <= 65535:
                    return f"http://127.0.0.1:{sp}"
        except Exception:
            pass
        return "http://127.0.0.1:47121"

    def _auth_headers(self) -> dict[str, str]:
        hdrs = {"Content-Type": "application/json"}
        tok = os.environ.get("ANTIGRAVITY_SIDECAR_UI_TOKEN", "").strip()
        if tok:
            hdrs["X-Sidecar-Token"] = tok
        return hdrs

    def _wrap_profile(self, profile: dict[str, Any], *, has_key: bool | None = None, has_ep: bool | None = None) -> dict[str, Any]:
        merged = _empty_owner_style_profile()
        for k, v in profile.items():
            if v is not None or k == "aiProfileSummary":
                merged[k] = v
        today = datetime.now().strftime("%Y-%m-%d")
        if str(merged.get("aiDayKey") or "") != today:
            merged["aiDayKey"] = today
            merged["aiDailyCount"] = 0
        if has_key is None or has_ep is None:
            secret_ok, ep_ok = False, False
            try:
                if self._secret_path().exists():
                    sec = json.loads(self._secret_path().read_text(encoding="utf-8"))
                    secret_ok = bool(str(sec.get("aiApiKey") or sec.get("apiKey") or "").strip())
                    ep_ok = bool(str(sec.get("aiEndpoint") or sec.get("endpoint") or "").strip())
            except Exception:
                pass
            has_key = secret_ok if has_key is None else has_key
            has_ep = ep_ok if has_ep is None else has_ep
        enabled = bool(merged.get("enabled", False))
        ai_on = bool(merged.get("aiDistillEnabled", False))
        token_mode = "off" if not enabled else ("ai_manual" if ai_on else "local_zero_token")
        merged["tokenMode"] = token_mode
        p_info = self.load_persona_info()
        merged["personaPath"] = p_info["personaPath"]
        merged["personaExists"] = p_info["personaExists"]
        merged["personaUpdatedAt"] = p_info["personaUpdatedAt"]
        merged["personaRulesSummary"] = p_info["personaRulesSummary"]
        merged["personaTotalLines"] = p_info["personaTotalLines"]
        merged["customLines"] = p_info["customLines"] if enabled else {s: [] for s in PERSONA_SCENES}
        cfg = {
            "enabled": enabled,
            "noticeDismissed": bool(merged.get("noticeDismissed", False)),
            "aiDistillEnabled": ai_on,
            "aiModel": str(merged.get("aiModel") or "gemini-2.5-flash"),
            "aiDailyCap": max(0, min(50, int(merged.get("aiDailyCap") if merged.get("aiDailyCap") is not None else 5))),
            "aiDailyCount": max(0, int(merged.get("aiDailyCount") or 0)),
            "aiDayKey": str(merged.get("aiDayKey") or today),
            "aiEstimatedTokensPerRun": int(merged.get("aiEstimatedTokensPerRun") or 1800),
            "hasApiKey": bool(has_key),
            "hasCustomEndpoint": bool(has_ep),
            "maxTraces": int((SHARED_RULES.get("ownerStyle") or {}).get("maxTraces") or 200),
        }
        return {
            "ok": True,
            "config": cfg,
            "profile": merged,
            "noticeRequired": bool(enabled and not bool(cfg["noticeDismissed"])),
            "tokenMode": token_mode,
            "estimatedTokensPerRun": cfg["aiEstimatedTokensPerRun"],
            "personaPath": p_info["personaPath"],
            "personaExists": p_info["personaExists"],
            "personaTotalLines": p_info["personaTotalLines"],
        }

    def _http_json(self, method: str, path: str, body: dict[str, Any] | None = None, timeout: float = 0.6) -> tuple[int, dict[str, Any] | None]:
        url = f"{self._discover_api_base()}{path}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(url, data=data, headers=self._auth_headers(), method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                parsed = json.loads(resp.read().decode("utf-8"))
                return int(resp.status), parsed if isinstance(parsed, dict) else None
        except urllib.error.HTTPError as exc:
            try:
                parsed = json.loads(exc.read().decode("utf-8"))
            except Exception:
                parsed = None
            return int(exc.code), parsed if isinstance(parsed, dict) else None
        except Exception:
            return 0, None

    def _read_disk_payload(self) -> dict[str, Any]:
        try:
            if self._profile_path().exists():
                raw = json.loads(self._profile_path().read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    return self._wrap_profile(raw)
        except Exception:
            pass
        return self._wrap_profile(_empty_owner_style_profile())

    def fetch(self) -> dict[str, Any]:
        code, payload = self._http_json("GET", "/api/owner-style", timeout=0.35)
        if 200 <= code < 300 and isinstance(payload, dict) and isinstance(payload.get("profile"), dict):
            self._last_payload = payload
            return payload
        payload = self._read_disk_payload()
        self._last_payload = payload
        return payload

    def cached_payload(self) -> dict[str, Any]:
        return self._last_payload if self._last_payload is not None else self._read_disk_payload()

    def update_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        code, payload = self._http_json("POST", "/api/owner-style/config", body=patch, timeout=0.6)
        if 200 <= code < 300 and isinstance(payload, dict) and isinstance(payload.get("profile"), dict):
            self._last_payload = payload
            return payload
        # Offline fallback: atomically persist non-secret fields to owner-style.json and key only to owner-style-secret.json
        cur = self._read_disk_payload()["profile"]
        cur["optInDefaultMigrated"] = True
        for k in ("enabled", "noticeDismissed", "aiDistillEnabled"):
            if k in patch:
                cur[k] = bool(patch[k])
        if cur.get("enabled"):
            self.ensure_persona_file()
        if "aiDailyCap" in patch and patch["aiDailyCap"] is not None:
            try:
                cur["aiDailyCap"] = max(0, min(50, int(patch["aiDailyCap"])))
            except (TypeError, ValueError):
                pass
        if "aiModel" in patch and str(patch["aiModel"] or "").strip():
            cur["aiModel"] = str(patch["aiModel"]).strip()[:80]
        if "aiApiKey" in patch:
            try:
                sec: dict[str, Any] = {}
                if self._secret_path().exists():
                    sec = json.loads(self._secret_path().read_text(encoding="utf-8"))
                sec["aiApiKey"] = str(patch["aiApiKey"] or "").strip()
                write_json_atomic(self._secret_path(), sec)
            except Exception:
                pass
        try:
            write_json_atomic(self._profile_path(), cur)
        except Exception as exc:
            _LOG.debug("Offline owner-style write failed: %s", exc)
        out = self._wrap_profile(cur)
        self._last_payload = out
        return out

    def clear_traces(self, *, reset_enabled: bool = False, reset_notice: bool = False) -> dict[str, Any]:
        code, payload = self._http_json(
            "POST",
            "/api/owner-style/clear",
            body={"resetEnabled": bool(reset_enabled), "resetNotice": bool(reset_notice)},
            timeout=0.6,
        )
        if 200 <= code < 300 and isinstance(payload, dict) and isinstance(payload.get("profile"), dict):
            self._last_payload = payload
            return payload
        cur = self._read_disk_payload()["profile"]
        fresh = _empty_owner_style_profile()
        fresh["enabled"] = bool(fresh["enabled"] if reset_enabled else cur.get("enabled", False))
        fresh["noticeDismissed"] = bool(False if reset_notice else cur.get("noticeDismissed", False))
        fresh["aiDistillEnabled"] = bool(cur.get("aiDistillEnabled", False))
        fresh["aiModel"] = str(cur.get("aiModel") or fresh["aiModel"])
        fresh["aiDailyCap"] = int(cur.get("aiDailyCap") if cur.get("aiDailyCap") is not None else 5)
        fresh["aiDailyCount"] = int(cur.get("aiDailyCount") or 0)
        fresh["aiDayKey"] = str(cur.get("aiDayKey") or fresh["aiDayKey"])
        try:
            p = self.persona_path()
            if p.exists():
                _write_text_atomic(p, _strip_ai_lines_from_persona_md(p.read_text(encoding="utf-8")))
                self._persona_cache = None
        except Exception:
            pass
        try:
            write_json_atomic(self._profile_path(), fresh)
        except Exception as exc:
            _LOG.debug("Offline owner-style clear failed: %s", exc)
        out = self._wrap_profile(fresh)
        self._last_payload = out
        return out

    def run_ai_distill(self, *, confirm_token_cost: bool = False, api_key: str = "", model: str = "") -> dict[str, Any]:
        if confirm_token_cost is not True:
            return {"ok": False, "error": "confirmation_required", "estimatedTokens": 1800}
        body: dict[str, Any] = {"confirmTokenCost": True}
        if api_key.strip():
            body["apiKey"] = api_key.strip()
        if model.strip():
            body["model"] = model.strip()
        code, payload = self._http_json("POST", "/api/owner-style/distill", body=body, timeout=25.0)
        if 200 <= code < 300 and isinstance(payload, dict):
            if isinstance(payload.get("profile"), dict):
                self._last_payload = payload
            return payload
        if isinstance(payload, dict) and payload.get("error"):
            return {"ok": False, **payload}
        return {"ok": False, "error": "sidecar_offline", "estimatedTokens": 1800}

