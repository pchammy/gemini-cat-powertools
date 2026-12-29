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
from typing import TYPE_CHECKING, Any


if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes
else:
    ctypes = None  # type: ignore[assignment]
    wintypes = None  # type: ignore[assignment]

_LOG = logging.getLogger("gemini_cat")
_RATE_LIMIT_LOCK = threading.Lock()
_RATE_LIMIT_LAST: dict[str, float] = {}


def log_rate_limited(
    logger: logging.Logger,
    key: str,
    level: int,
    msg: str,
    *args: Any,
    interval_sec: float = 30.0,
) -> None:
    """Emit a log message at most once per interval_sec per key to avoid spamming loops."""
    now = time.monotonic()
    with _RATE_LIMIT_LOCK:
        last = _RATE_LIMIT_LAST.get(key, -1e9)
        if (now - last) < interval_sec:
            return
        if len(_RATE_LIMIT_LAST) > 256:
            cutoff = now - max(interval_sec, 60.0)
            for k in [kk for kk, ts in _RATE_LIMIT_LAST.items() if ts < cutoff]:
                _RATE_LIMIT_LAST.pop(k, None)
        _RATE_LIMIT_LAST[key] = now
    logger.log(level, msg, *args)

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

def load_action_transitions(plugin_root: Path | str | None = None) -> dict[str, Any]:
    root = Path(plugin_root) if plugin_root is not None else _PLUGIN_ROOT_DIR
    p = root / "media" / "actionTransitions.json"
    try:
        if p.exists():
            parsed = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(parsed, dict) and isinstance(parsed.get("poseProfiles"), dict):
                return parsed
    except Exception as exc:
        _LOG.warning("Failed to load actionTransitions.json: %s", exc)
    return {
        "version": 1,
        "swapContract": {
            "swapMode": "binary_peak",
            "forbidAlphaCrossfade": True,
            "alphaForbiddenRange": [0.05, 0.95],
            "beatOrder": ["anticipation", "peak_swap", "overshoot", "settle"],
        },
        "roamActions": [],
        "actionFrameForIdle": {},
        "actionFrameForEvent": {},
        "rigPoses": [],
        "poseProfiles": {},
        "transitionClasses": {
            "rig_to_rig": {"swapMode": "binary_peak", "anticipationMs": 90, "overshootMs": 190, "squashIn": [1.05, 0.93], "squashPeak": [0.96, 1.05], "vfx": "sparkle"},
            "desk_to_pose": {"swapMode": "binary_peak", "anticipationMs": 110, "overshootMs": 195, "exitAnticipationMs": 85, "exitSettleMs": 165, "vfx": "sparkle"},
            "pose_to_pose": {"swapMode": "binary_peak", "anticipationMs": 90, "overshootMs": 160, "bypassDeskRig": True, "squashIn": [1.05, 0.93], "squashPeak": [0.96, 1.04], "vfx": "sparkle"},
            "desk_to_roam": {"swapMode": "binary_peak", "anticipationMs": 110, "hopArcMs": 160, "landingOvershootMs": 180, "squashIn": [1.08, 0.9], "squashLand": [1.1, 0.9], "vfx": "dust"},
            "roam_to_action": {"swapMode": "binary_peak", "anticipationMs": 90, "overshootMs": 165, "squashIn": [1.06, 0.92], "squashPeak": [0.96, 1.05], "vfx": "sparkle"},
            "roam_to_desk": {"swapMode": "binary_peak", "anticipationMs": 95, "hopArcMs": 150, "landingOvershootMs": 190, "squashIn": [1.08, 0.91], "squashLand": [1.1, 0.9], "forceUnsqueezedPose": False, "vfx": "dust"},
            "expression_blink": {"swapMode": "binary_peak", "closeMs": 50, "openMs": 90, "singleWinnerLayer": True, "blinkMask": True},
            "outfit_switch": {"swapMode": "binary_peak", "anticipationMs": 115, "overshootMs": 165, "totalMs": 280, "squashIn": [1.09, 0.89], "squashPeak": [0.94, 1.07], "blinkMask": True, "vfx": "sparkle"},
        },
    }


ACTION_TRANSITIONS: dict[str, Any] = load_action_transitions()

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
            getattr(sim, "extended_pressed_codes", None)
            or getattr(sim, "pressed_codes", None)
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
        getattr(sim, "extended_pressed_codes", None)
        or getattr(sim, "pressed_codes", None)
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

# Exact ANSI 104-key full-size normalized layout (22.70u wide x 6 rows).
# Preserves EXTENDED_KEYS[0..44] ordering matching sidecar/keyMonitor.mjs (103 unique VKs + NumpadEnter visual key).
_FULL104_TOTAL_U = 22.70
_FULL104_KEY_GAP = 0.08
# 180-degree flipped ANSI 104-key deck matching Gemini-chan's viewpoint behind the desk:
# Row 5 (Space/Arrows/LCtrl) is closest to Gemini-chan (v near 0); Row 0 (Esc/F-keys) closest to viewer (v near 1).
_FULL104_ROW_SPECS: tuple[tuple[float, float], ...] = (
    (0.855, 0.130),  # Row 0: Esc, F1-F12, PrtSc/ScrLk/Pause (bottom edge closest to viewer)
    (0.670, 0.145),  # Row 1: `, 1-0, -, =, Bksp | Ins/Home/PgUp | NumLock, /, *, -
    (0.510, 0.145),  # Row 2: Tab, Q-P, [, ], \ | Del/End/PgDn | 7-9, +(tall)
    (0.350, 0.145),  # Row 3: Caps, A-L, ;, ', Enter | 4-6
    (0.190, 0.145),  # Row 4: LShift, Z-M, ,, ., /, RShift | Up | 1-3, NumpadEnter(tall)
    (0.030, 0.145),  # Row 5: LCtrl, LWin, LAlt, Space, RAlt, RWin, Menu, RCtrl | L/D/R | 0, . (top near cat)
)

# Exact index order matching sidecar/keyMonitor.mjs EXTENDED_KEYS (103 unique VKs).
_SIDE_KEYMONITOR_ORDER: tuple[str, ...] = (
    *(k["code"] for k in MONITORED_KEYS),
    "KeyT", "KeyY", "KeyU", "KeyI", "KeyO", "KeyP",
    "KeyG", "KeyH", "KeyJ", "KeyK", "KeyL",
    "KeyB", "KeyN", "KeyM",
    "Digit1", "Digit2", "Digit3", "Digit4", "Digit5",
    "Digit6", "Digit7", "Digit8", "Digit9", "Digit0",
    "Backquote", "Minus", "Equal", "BracketLeft", "BracketRight", "Backslash",
    "Semicolon", "Quote", "Comma", "Period",
    "CapsLock", "ShiftRight", "ControlRight", "AltRight", "MetaLeft", "MetaRight", "ContextMenu",
    *(f"F{i}" for i in range(1, 13)),
    "PrintScreen", "ScrollLock", "Pause",
    "Insert", "Home", "PageUp", "Delete", "End", "PageDown",
    "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
    "NumLock", "NumpadDivide", "NumpadMultiply", "NumpadSubtract", "NumpadAdd", "NumpadDecimal",
    *(f"Numpad{i}" for i in range(10)),
)


def _build_full104_keys() -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    """Build canonical ANSI 104-key full-size deck with non-overlapping normalized [0..1] coords."""
    by_code: dict[str, dict[str, Any]] = {}
    ordered_visual: list[dict[str, Any]] = []

    def add_key(
        code: str,
        vk: int,
        label: str,
        side: str,
        group: str,
        row: int,
        x_u: float,
        w_u: float,
        row_span: int = 1,
    ) -> None:
        v, vh = _FULL104_ROW_SPECS[row]
        if row_span > 1:
            end_v, end_vh = _FULL104_ROW_SPECS[row + row_span - 1]
            v_lo = min(v, end_v)
            v_hi = max(v + vh, end_v + end_vh)
            v, vh = v_lo, v_hi - v_lo
        u_raw = (x_u + _FULL104_KEY_GAP * 0.5) / _FULL104_TOTAL_U
        uw = max(0.01, (w_u - _FULL104_KEY_GAP) / _FULL104_TOTAL_U)
        # Mirror horizontal axis (180° rotation) & swap screen-space arm side ('left' <-> 'right')
        u = 1.0 - (u_raw + uw)
        flipped_side = "right" if side == "left" else ("left" if side == "right" else side)
        entry: dict[str, Any] = {
            "code": code,
            "vk": int(vk),
            "label": label,
            "side": flipped_side,
            "group": group,
            "row": row,
            "u": round(u, 4),
            "v": round(v, 4),
            "uw": round(uw, 4),
            "vh": round(vh, 4),
        }
        ordered_visual.append(entry)
        by_code[code] = entry

    def add_strip(row: int, x_start: float, specs: tuple[tuple[str, int, str, str, str, float], ...]) -> float:
        cur = x_start
        for code, vk, label, side, group, w_u in specs:
            add_key(code, vk, label, side, group, row, cur, w_u)
            cur += w_u
        return cur

    # Row 0: Function row + System keys
    add_key("Escape", 0x1B, "Esc", "left", "fn", 0, 0.0, 1.0)
    add_strip(0, 1.75, tuple((f"F{i}", 0x6F + i, f"F{i}", "left", "fn", 1.0) for i in range(1, 5)))
    add_strip(0, 6.375, tuple((f"F{i}", 0x6F + i, f"F{i}", "left" if i <= 6 else "right", "fn", 1.0) for i in range(5, 9)))
    add_strip(0, 11.0, tuple((f"F{i}", 0x6F + i, f"F{i}", "right", "fn", 1.0) for i in range(9, 13)))
    add_strip(0, 15.35, (
        ("PrintScreen", 0x2C, "Prt", "right", "sys", 1.0),
        ("ScrollLock", 0x91, "Scr", "right", "sys", 1.0),
        ("Pause", 0x13, "Pau", "right", "sys", 1.0),
    ))

    # Row 1: Number row + Nav top + Numpad top
    add_strip(1, 0.0, (
        ("Backquote", 0xC0, "`", "left", "main", 1.0),
        *((f"Digit{ch}", ord(ch), ch, "left" if ch in _LEFT_HAND_DIGITS else "right", "main", 1.0) for ch in "1234567890"),
        ("Minus", 0xBD, "-", "right", "main", 1.0),
        ("Equal", 0xBB, "=", "right", "main", 1.0),
        ("Backspace", 0x08, "⌫", "right", "mod", 2.0),
    ))
    add_strip(1, 15.35, (
        ("Insert", 0x2D, "Ins", "right", "nav", 1.0),
        ("Home", 0x24, "Hm", "right", "nav", 1.0),
        ("PageUp", 0x21, "PU", "right", "nav", 1.0),
    ))
    add_strip(1, 18.70, (
        ("NumLock", 0x90, "NL", "right", "num", 1.0),
        ("NumpadDivide", 0x6F, "/", "right", "num", 1.0),
        ("NumpadMultiply", 0x6A, "*", "right", "num", 1.0),
        ("NumpadSubtract", 0x6D, "-", "right", "num", 1.0),
    ))

    # Row 2: QWERTY + Nav bottom + Numpad 7-9 / +
    add_strip(2, 0.0, (
        ("Tab", 0x09, "Tab", "left", "mod", 1.5),
        *((f"Key{ch}", ord(ch), ch, "left" if ch in _LEFT_HAND_LETTERS else "right", "main", 1.0) for ch in "QWERTYUIOP"),
        ("BracketLeft", 0xDB, "[", "right", "main", 1.0),
        ("BracketRight", 0xDD, "]", "right", "main", 1.0),
        ("Backslash", 0xDC, "\\", "right", "main", 1.5),
    ))
    add_strip(2, 15.35, (
        ("Delete", 0x2E, "Del", "right", "nav", 1.0),
        ("End", 0x23, "End", "right", "nav", 1.0),
        ("PageDown", 0x22, "PD", "right", "nav", 1.0),
    ))
    add_strip(2, 18.70, (
        ("Numpad7", 0x67, "7", "right", "num", 1.0),
        ("Numpad8", 0x68, "8", "right", "num", 1.0),
        ("Numpad9", 0x69, "9", "right", "num", 1.0),
    ))
    add_key("NumpadAdd", 0x6B, "+", "right", "num", 2, 21.70, 1.0, row_span=2)

    # Row 3: ASDF + Numpad 4-6
    add_strip(3, 0.0, (
        ("CapsLock", 0x14, "Caps", "left", "mod", 1.75),
        *((f"Key{ch}", ord(ch), ch, "left" if ch in _LEFT_HAND_LETTERS else "right", "main", 1.0) for ch in "ASDFGHJKL"),
        ("Semicolon", 0xBA, ";", "right", "main", 1.0),
        ("Quote", 0xDE, "'", "right", "main", 1.0),
        ("Enter", 0x0D, "↵", "right", "mod", 2.25),
    ))
    add_strip(3, 18.70, (
        ("Numpad4", 0x64, "4", "right", "num", 1.0),
        ("Numpad5", 0x65, "5", "right", "num", 1.0),
        ("Numpad6", 0x66, "6", "right", "num", 1.0),
    ))

    # Row 4: ZXCV + ArrowUp + Numpad 1-3 / NumpadEnter
    add_strip(4, 0.0, (
        ("ShiftLeft", 0xA0, "Shift", "left", "mod", 2.25),
        *((f"Key{ch}", ord(ch), ch, "left" if ch in _LEFT_HAND_LETTERS else "right", "main", 1.0) for ch in "ZXCVBNM"),
        ("Comma", 0xBC, ",", "right", "main", 1.0),
        ("Period", 0xBE, ".", "right", "main", 1.0),
        ("Slash", 0xBF, "/", "right", "main", 1.0),
        ("ShiftRight", 0xA1, "RSh", "right", "mod", 2.75),
    ))
    add_key("ArrowUp", 0x26, "↑", "right", "arrow", 4, 16.35, 1.0)
    add_strip(4, 18.70, (
        ("Numpad1", 0x61, "1", "right", "num", 1.0),
        ("Numpad2", 0x62, "2", "right", "num", 1.0),
        ("Numpad3", 0x63, "3", "right", "num", 1.0),
    ))
    add_key("NumpadEnter", 0x0D, "↵", "right", "num", 4, 21.70, 1.0, row_span=2)

    # Row 5: Bottom modifiers + Space + Arrows + Numpad 0 / .
    add_strip(5, 0.0, (
        ("ControlLeft", 0xA2, "Ctrl", "left", "mod", 1.25),
        ("MetaLeft", 0x5B, "Win", "left", "mod", 1.25),
        ("AltLeft", 0xA4, "Alt", "left", "mod", 1.25),
        ("Space", 0x20, "Space", "space", "main", 6.25),
        ("AltRight", 0xA5, "RAlt", "right", "mod", 1.25),
        ("MetaRight", 0x5C, "RWin", "right", "mod", 1.25),
        ("ContextMenu", 0x5D, "Menu", "right", "mod", 1.25),
        ("ControlRight", 0xA3, "RCtrl", "right", "mod", 1.25),
    ))
    add_strip(5, 15.35, (
        ("ArrowLeft", 0x25, "←", "right", "arrow", 1.0),
        ("ArrowDown", 0x28, "↓", "right", "arrow", 1.0),
        ("ArrowRight", 0x27, "→", "right", "arrow", 1.0),
    ))
    add_strip(5, 18.70, (
        ("Numpad0", 0x60, "0", "right", "num", 2.0),
        ("NumpadDecimal", 0x6E, ".", "right", "num", 1.0),
    ))

    return ordered_visual, by_code


_ALL_VISUAL_KEYS_104, _ALL_KEY_BY_CODE_104 = _build_full104_keys()
DESK_KEYS_104: tuple[dict[str, Any], ...] = tuple(_ALL_VISUAL_KEYS_104)
DESK_KEY_BY_CODE_104: dict[str, dict[str, Any]] = dict(_ALL_KEY_BY_CODE_104)

# 103 unique Win32 VKs matching sidecar/keyMonitor.mjs EXTENDED_KEYS order identically.
# (NumpadEnter is the 104th visual key in DESK_KEYS_104; it shares VK_RETURN 0x0D with Enter.)
EXTENDED_KEYS: list[dict[str, Any]] = [_ALL_KEY_BY_CODE_104[c] for c in _SIDE_KEYMONITOR_ORDER]

DESK_KEY_BY_CODE: dict[str, dict[str, Any]] = {k["code"]: k for k in EXTENDED_KEYS}

# Distinct left/right Win32 modifier VKs so pressing right Shift/Ctrl/Alt does not light left caps.
DISTINCT_MODIFIER_VKS: dict[str, int] = {
    "ShiftLeft": 0xA0,      # VK_LSHIFT
    "ShiftRight": 0xA1,     # VK_RSHIFT
    "ControlLeft": 0xA2,    # VK_LCONTROL
    "ControlRight": 0xA3,   # VK_RCONTROL
    "AltLeft": 0xA4,        # VK_LMENU
    "AltRight": 0xA5,       # VK_RMENU
}

# Backward-compatible export (all keys are now promoted directly into EXTENDED_KEYS).
EXTRA_POLL_KEYS: tuple[dict[str, Any], ...] = ()
EXTRA_KEY_BY_CODE: dict[str, dict[str, Any]] = {}


def _normalize_desk_side(raw_side: Any, fallback: str = "right") -> str:
    s = str(raw_side or "").strip().lower()
    if s in ("l", "left"):
        return "left"
    if s in ("r", "right"):
        return "right"
    if s in ("s", "space"):
        return "space"
    return fallback


def resolve_desk_keys(manifest: dict[str, Any] | None) -> tuple[dict[str, Any], ...]:
    """Return canonical 104-key definitions, preferring manifest.geometry.deskKeys104 when present."""
    raw = ((manifest or {}).get("geometry") or {}).get("deskKeys104")
    if not isinstance(raw, (list, tuple)) or len(raw) < 45:
        return DESK_KEYS_104
    parsed: list[dict[str, Any]] = []
    for idx, item in enumerate(raw):
        if isinstance(item, dict) and item.get("code"):
            code = str(item["code"])
            base = DESK_KEY_BY_CODE_104.get(code) or {}
            fb_side = str(base.get("side", "right"))
            norm_side = "space" if code == "Space" else _normalize_desk_side(item.get("side"), fb_side)
            raw_lbl = str(item.get("label", base.get("label", code)))
            norm_lbl = "Space" if (code == "Space" and not raw_lbl.strip()) else ("Num↵" if code == "NumpadEnter" and raw_lbl.strip().upper() in ("EN", "↵", "") else raw_lbl)
            parsed.append({
                "code": code,
                "vk": int(item.get("vk", base.get("vk", 0))),
                "label": norm_lbl,
                "side": norm_side,
                "group": str(item.get("group", base.get("group", "main"))),
                "row": int(item.get("row", base.get("row", idx))),
                "u": float(item["u"]),
                "v": float(item["v"]),
                "uw": float(item["uw"]),
                "vh": float(item["vh"]),
            })
        elif isinstance(item, (list, tuple)) and len(item) >= 7:
            code = str(item[4])
            base = DESK_KEY_BY_CODE_104.get(code) or {}
            fb_side = str(base.get("side", "right"))
            norm_side = "space" if code == "Space" else _normalize_desk_side(item[6], fb_side)
            raw_lbl = str(item[5])
            norm_lbl = "Space" if (code == "Space" and not raw_lbl.strip()) else ("Num↵" if code == "NumpadEnter" and raw_lbl.strip().upper() in ("EN", "↵", "") else raw_lbl)
            parsed.append({
                "code": code,
                "vk": int(base.get("vk", 0)),
                "label": norm_lbl,
                "side": norm_side,
                "group": str(item[7]) if len(item) >= 8 else str(base.get("group", "main")),
                "row": int(base.get("row", 0)),
                "u": float(item[0]),
                "v": float(item[1]),
                "uw": float(item[2]),
                "vh": float(item[3]),
            })
    return tuple(parsed) if len(parsed) >= 45 else DESK_KEYS_104


def get_key_poll_vk(code: str, fallback_vk: int) -> int:
    """Return left/right-specific Win32 VK for modifier keys, else fallback_vk."""
    return DISTINCT_MODIFIER_VKS.get(code, int(fallback_vk))

KEY_FINGER_MAP: dict[str, tuple[str, int]] = {
    "Space": ("space", 0),
    "AltLeft": ("left", 0), "MetaLeft": ("left", 0),
    "AltRight": ("right", 0), "MetaRight": ("right", 0), "ContextMenu": ("right", 0),
    "Digit4": ("left", 1), "Digit5": ("left", 1), "KeyR": ("left", 1), "KeyT": ("left", 1),
    "KeyF": ("left", 1), "KeyG": ("left", 1), "KeyV": ("left", 1), "KeyB": ("left", 1),
    "F4": ("left", 1), "F5": ("left", 1), "F6": ("left", 1),
    "Digit3": ("left", 2), "KeyE": ("left", 2), "KeyD": ("left", 2), "KeyC": ("left", 2), "F3": ("left", 2),
    "Digit2": ("left", 3), "KeyW": ("left", 3), "KeyS": ("left", 3), "KeyX": ("left", 3), "F2": ("left", 3),
    "Escape": ("left", 4), "Backquote": ("left", 4), "Digit1": ("left", 4), "Tab": ("left", 4),
    "KeyQ": ("left", 4), "CapsLock": ("left", 4), "KeyA": ("left", 4), "ShiftLeft": ("left", 4),
    "KeyZ": ("left", 4), "ControlLeft": ("left", 4), "F1": ("left", 4),
    "Digit6": ("right", 1), "Digit7": ("right", 1), "KeyY": ("right", 1), "KeyU": ("right", 1),
    "KeyH": ("right", 1), "KeyJ": ("right", 1), "KeyN": ("right", 1), "KeyM": ("right", 1),
    "F7": ("right", 1), "Numpad4": ("right", 1), "Numpad7": ("right", 1), "Numpad1": ("right", 1),
    "Numpad0": ("right", 0),
    "Digit8": ("right", 2), "KeyI": ("right", 2), "KeyK": ("right", 2), "Comma": ("right", 2),
    "F8": ("right", 2), "Numpad8": ("right", 2), "Numpad5": ("right", 2), "Numpad2": ("right", 2),
    "Digit9": ("right", 3), "KeyO": ("right", 3), "KeyL": ("right", 3), "Period": ("right", 3),
    "F9": ("right", 3), "Numpad9": ("right", 3), "Numpad6": ("right", 3), "Numpad3": ("right", 3),
    "NumpadDecimal": ("right", 3),
    "Digit0": ("right", 4), "Minus": ("right", 4), "Equal": ("right", 4), "Backspace": ("right", 4),
    "KeyP": ("right", 4), "BracketLeft": ("right", 4), "BracketRight": ("right", 4), "Backslash": ("right", 4),
    "Semicolon": ("right", 4), "Quote": ("right", 4), "Enter": ("right", 4),
    "Slash": ("right", 4), "ShiftRight": ("right", 4), "ControlRight": ("right", 4),
    "F10": ("right", 4), "F11": ("right", 4), "F12": ("right", 4),
    "PrintScreen": ("right", 4), "ScrollLock": ("right", 4), "Pause": ("right", 4),
    "Insert": ("right", 2), "Home": ("right", 3), "PageUp": ("right", 4),
    "Delete": ("right", 2), "End": ("right", 3), "PageDown": ("right", 4),
    "ArrowLeft": ("right", 1), "ArrowUp": ("right", 2), "ArrowDown": ("right", 2), "ArrowRight": ("right", 3),
    "NumLock": ("right", 1), "NumpadDivide": ("right", 2), "NumpadMultiply": ("right", 3),
    "NumpadSubtract": ("right", 4), "NumpadAdd": ("right", 4), "NumpadEnter": ("right", 4),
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

MOUSE_ARM_REST_CENTER: tuple[float, float] = (878.0, 804.0)

def compute_mouse_arm_transform(
    sweep_x: float,
    sweep_y: float,
    click_flash: float = 0.0,
) -> tuple[float, float, float, float]:
    """Return (rot_deg, dy_shift, world_mouse_x, world_mouse_y) keeping full arm & shoulder seamless at (0,0)."""
    rot_deg = max(-4.8, min(4.8, -float(sweep_x) * 0.165))
    rad = math.radians(rot_deg)
    c, s = math.cos(rad), math.sin(rad)
    dx0 = MOUSE_ARM_REST_CENTER[0] - MOUSE_ARM_PIVOT[0]
    dy0 = MOUSE_ARM_REST_CENTER[1] - MOUSE_ARM_PIVOT[1]
    # Counter-compensate vertical pivot arc so sweeping ±28px glides smoothly across the desk pad
    dy_shift = max(-14.0, min(14.0, float(sweep_y) * 1.0)) - dx0 * s * 0.72 + float(click_flash) * 2.5
    wx = MOUSE_ARM_PIVOT[0] + dx0 * c - dy0 * s
    wy = MOUSE_ARM_PIVOT[1] + dx0 * s + dy0 * c + dy_shift
    return rot_deg, dy_shift, wx, wy


def _invert_bilerp_quad(
    quad: list[list[float]] | tuple[tuple[float, float], ...],
    px: float,
    py: float,
) -> tuple[float, float] | None:
    """Invert bilinear interpolation inside a convex desk quad using 6 damped Newton steps."""
    if len(quad) < 4:
        return None
    tl, tr, br, bl = quad[0], quad[1], quad[2], quad[3]
    x0, y0 = float(tl[0]), float(tl[1])
    x1, y1 = float(tr[0]), float(tr[1])
    x2, y2 = float(br[0]), float(br[1])
    x3, y3 = float(bl[0]), float(bl[1])
    u, v = 0.5, 0.5
    for _ in range(7):
        om_u, om_v = 1.0 - u, 1.0 - v
        fx = om_u * om_v * x0 + u * om_v * x1 + u * v * x2 + om_u * v * x3 - px
        fy = om_u * om_v * y0 + u * om_v * y1 + u * v * y2 + om_u * v * y3 - py
        if abs(fx) + abs(fy) < 1e-3:
            break
        dx_du = om_v * (x1 - x0) + v * (x2 - x3)
        dx_dv = om_u * (x3 - x0) + u * (x2 - x1)
        dy_du = om_v * (y1 - y0) + v * (y2 - y3)
        dy_dv = om_u * (y3 - y0) + u * (y2 - y1)
        det = dx_du * dy_dv - dx_dv * dy_du
        if abs(det) < 1e-6:
            return None
        u -= (dy_dv * fx - dx_dv * fy) / det
        v -= (-dy_du * fx + dx_du * fy) / det
    if u < -0.02 or u > 1.02 or v < -0.02 or v > 1.02:
        return None
    return (u, v)


def hit_test_desk_key(
    quad: list[list[float]] | tuple[tuple[float, float], ...],
    bx: float,
    by: float,
    desk_keys: tuple[dict[str, Any], ...] | list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """Return the desk key definition under stage coordinate (bx, by), or None."""
    uv = _invert_bilerp_quad(quad, float(bx), float(by))
    if uv is None:
        return None
    u, v = uv
    keys = desk_keys if desk_keys is not None else DESK_KEYS_104
    for k in keys:
        u0, v0 = float(k["u"]), float(k["v"])
        if u0 <= u <= (u0 + float(k["uw"])) and v0 <= v <= (v0 + float(k["vh"])):
            return k
    return None


def get_keycap_stage_pos(
    quad: list[list[float]] | tuple[tuple[float, float], ...],
    code: str,
    side_hint: str = "left",
    desk_keys: tuple[dict[str, Any], ...] | list[dict[str, Any]] | None = None,
) -> tuple[float, float]:
    meta = None
    if desk_keys:
        for k in desk_keys:
            if k.get("code") == code:
                meta = k
                break
    if meta is None:
        meta = DESK_KEY_BY_CODE_104.get(code) or DESK_KEY_BY_CODE.get(code) or DESK_KEY_BY_CODE["KeyJ" if side_hint == "right" else "KeyF"]
    if len(quad) < 4:
        return (512.0, 845.0)
    uw, vh = float(meta["uw"]), float(meta["vh"])
    u = float(meta["u"]) + (uw * (0.68 if side_hint == "right" else 0.32) if code == "Space" else uw * 0.5)
    v = float(meta["v"]) + vh * 0.5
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

VALID_OUTFITS = ("starry-dress", "starry-jk")

DEFAULT_OUTFIT = "starry-dress"

_FALLBACK_ACTION_FRAME_FOR_IDLE: dict[str, str] = {
    "stretch_yawn": "pose_stretch_yawn",
    "ear_radar": "pose_chin_rest",
    "desk_doze": "pose_desk_doze",
    "sip_milk_tea": "pose_sip_tea",
    "groom_paw": "pose_groom_paw",
    "play_tail": "pose_tail_play",
    "catch_star": "pose_wave_hi",
    "chin_rest": "pose_chin_rest",
    "look_around": "pose_chin_rest",
    "shift_posture": "pose_stretch_yawn",
    "count_stars": "pose_chin_rest",
    "peek_master": "pose_wave_hi",
    "warm_paws": "pose_warm_paws",
    "double_blink_daze": "pose_groom_paw",
}

_FALLBACK_ACTION_FRAME_FOR_EVENT: dict[str, str] = {
    "headpat": "pose_groom_paw",
    "belly_pet": "pose_warm_paws",
    "tail_pet": "pose_tail_play",
    "welcome": "pose_wave_hi",
    "entrance_wave": "pose_wave_hi",
    "unsqueezed": "pose_stretch_yawn",
    "error_comfort": "pose_warm_paws",
    "goodnight_wave": "pose_wave_hi",
    "goodnight_sleep": "pose_desk_doze",
    "goodnight_wake": "pose_stretch_yawn",
    "idle_lounge": "pose_desk_doze",
    "dizzy": "pose_groom_paw",
    "bug_spot": "pose_chin_rest",
    "fish_welcome": "pose_wave_hi",
    "focus_on": "pose_desk_doze",
    "focus_off": "pose_wave_hi",
    "outfit_switch": "pose_wave_hi",
    "locked": "pose_chin_rest",
    "unlocked": "pose_wave_hi",
    "exp3": "pose_groom_paw",
    "exp4": "pose_desk_doze",
    "rank_up": "pose_wave_hi",
    "task_complete": "pose_sip_tea",
    "reset_pos": "pose_wave_hi",
    "no_task_record": "pose_chin_rest",
    "scale_preset": "pose_chin_rest",
    "quota_alert": "pose_wave_hi",
    "part_ahoge": "pose_groom_paw",
    "part_star_hairpin": "pose_wave_hi",
    "part_ear_left": "pose_chin_rest",
    "part_ear_right": "pose_chin_rest",
    "part_cheek_left": "pose_groom_paw",
    "part_cheek_right": "pose_groom_paw",
    "part_hair_lock_left": "pose_groom_paw",
    "part_hair_lock_right": "pose_groom_paw",
}

_FALLBACK_ROAM_ACTION_SPECS: tuple[dict[str, Any], ...] = (
    {
        "id": "roam_stretch",
        "hold_sec": 3.4,
        "zh": "离开椅子出来伸个大懒腰喵~ 主人也活动下肩膀吧 ☀️",
        "en": "Stepped away from the desk for a big stretch nya~ Roll your shoulders too ☀️",
    },
    {
        "id": "roam_wave",
        "hold_sec": 3.2,
        "zh": "哒哒哒~ 溜达到屏幕这边跟主人挥挥手喵 ✨",
        "en": "Tip-tap~ Strolled over to wave hi nya ✨",
    },
    {
        "id": "roam_sip_tea",
        "hold_sec": 3.8,
        "zh": "离开电竞桌摸鱼喝口星光奶茶，好幸福喵 🧋",
        "en": "Taking a tiny starry milk-tea break away from the desk nya 🧋",
    },
    {
        "id": "roam_sit_edge",
        "hold_sec": 4.2,
        "zh": "坐在任务栏边边晃腿陪主人写代码喵~ ♡",
        "en": "Perching right on the taskbar edge to keep you company nya~ ♡",
    },
    {
        "id": "roam_inspect",
        "hold_sec": 3.2,
        "zh": "出来巡视一下桌面~ 这边风平浪静没有 Bug 喵 ✨",
        "en": "Patrolling the desktop~ Calm skies and zero bugs over here nya ✨",
    },
)

ACTION_FRAME_FOR_IDLE_ACTION: dict[str, str] = (
    {str(k): str(v) for k, v in (ACTION_TRANSITIONS.get("actionFrameForIdle") or {}).items()}
    or dict(_FALLBACK_ACTION_FRAME_FOR_IDLE)
)

ACTION_FRAME_FOR_EVENT: dict[str, str] = (
    {str(k): str(v) for k, v in (ACTION_TRANSITIONS.get("actionFrameForEvent") or {}).items()}
    or dict(_FALLBACK_ACTION_FRAME_FOR_EVENT)
)


def _normalize_roam_spec(raw: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": str(raw.get("id") or ""),
        "hold_sec": float(raw.get("holdSec") if raw.get("holdSec") is not None else (raw.get("hold_sec") or 3.2)),
        "category": str(raw.get("category") or "stroll"),
        "stroll_pool": bool(raw.get("strollPool", True)),
        "label_zh": str(raw.get("labelZh") or raw.get("id") or ""),
        "label_en": str(raw.get("labelEn") or raw.get("id") or ""),
        "zh": str(raw.get("zh") or ""),
        "en": str(raw.get("en") or ""),
    }


_RAW_ROAM_ACTIONS = [
    _normalize_roam_spec(item)
    for item in (ACTION_TRANSITIONS.get("roamActions") or [])
    if isinstance(item, dict) and str(item.get("id") or "").strip()
]

ALL_ROAM_ACTION_SPECS: tuple[dict[str, Any], ...] = (
    tuple(_RAW_ROAM_ACTIONS) if _RAW_ROAM_ACTIONS else tuple(_FALLBACK_ROAM_ACTION_SPECS)
)

ROAM_ACTION_SPECS: tuple[dict[str, Any], ...] = (
    tuple(item for item in _RAW_ROAM_ACTIONS if item.get("stroll_pool"))
    if _RAW_ROAM_ACTIONS
    else _FALLBACK_ROAM_ACTION_SPECS
)

VALID_LANGUAGES = ("auto", "zh", "en")

VALID_SPEED_UNITS = ("wpm", "cpm")

DEFAULT_SPEED_UNIT = "wpm"

def normalize_speed_unit(unit: Any) -> str:
    val = str(unit or DEFAULT_SPEED_UNIT).strip().lower()
    return val if val in VALID_SPEED_UNITS else DEFAULT_SPEED_UNIT

def normalize_outfit_id(outfit: Any) -> str:
    val = str(outfit or DEFAULT_OUTFIT).strip().lower()
    return val if val in VALID_OUTFITS else DEFAULT_OUTFIT

def load_outfit_manifest(plugin_root: Path | str | None = None) -> dict[str, Any]:
    root = Path(plugin_root) if plugin_root is not None else Path(__file__).resolve().parent.parent
    manifest_path = root / "media" / "outfitManifest.json"
    if manifest_path.exists():
        try:
            data = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("outfits"), list):
                return data
        except Exception as exc:
            _LOG.debug("Failed to load outfitManifest.json: %s", exc)
    return {
        "version": 1,
        "defaultOutfit": DEFAULT_OUTFIT,
        "outfits": [
            {
                "id": "starry-dress",
                "labelZh": "星穹礼服",
                "labelEn": "Starry Dress",
                "descZh": "经典深藏青星空礼服（默认）",
                "descEn": "Signature starry navy dress (default)",
                "isDefault": True,
                "atlasUrl": "gemini-cat-atlas.webp",
                "manifestUrl": "catRigManifest.js",
                "portraitUrl": "outfit-starry-dress.webp",
                "seatedActions": {},
                "roamFrames": {},
            },
            {
                "id": "starry-jk",
                "labelZh": "星穹 JK",
                "labelEn": "Starry JK",
                "descZh": "深蓝针织开衫、白衬衫、金色星形领带与藏青百褶裙（预览版）",
                "descEn": "Dark navy knit cardigan, white shirt, golden star tie & pleated skirt (Preview)",
                "isDefault": False,
                "atlasUrl": "gemini-cat-atlas-jk.webp",
                "manifestUrl": "catRigManifestJk.js",
                "portraitUrl": "outfit-starry-jk.webp",
                "seatedActions": {},
                "roamFrames": {},
            },
        ],
    }

def resolve_outfit_assets(
    plugin_root: Path | str, outfit: str = DEFAULT_OUTFIT
) -> tuple[Path, Path]:
    media = Path(plugin_root) / "media"
    oid = normalize_outfit_id(outfit)
    if oid == "starry-jk":
        jk_atlas = media / "gemini-cat-atlas-jk.webp"
        jk_manifest = media / "catRigManifestJk.js"
        if jk_atlas.exists() and jk_manifest.exists():
            return jk_atlas, jk_manifest
    mod_w = media / "gemini-cat-atlas.webp"
    mod_p = media / "gemini-cat-atlas.png"
    return (mod_w if mod_w.exists() else mod_p), media / "catRigManifest.js"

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
    plugin_root: Path | str, skin: str = "auto", milestone_id: int | None = None, outfit: str = DEFAULT_OUTFIT
) -> tuple[Path, Path]:
    return resolve_outfit_assets(plugin_root, outfit)

IDLE_MICRO_ACTIONS: tuple[dict[str, Any], ...] = (
    {
        "id": "stretch_yawn",
        "label_zh": "伸懒腰打哈欠",
        "label_en": "Stretch & Yawn",
        "duration_sec": 3.8,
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
        "duration_sec": 3.2,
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
        "duration_sec": 4.6,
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
        "duration_sec": 4.0,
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
        "duration_sec": 3.4,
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
        "duration_sec": 3.8,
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
        "duration_sec": 3.8,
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
        "duration_sec": 3.6,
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
        "duration_sec": 2.8,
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
        "duration_sec": 3.8,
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
        "duration_sec": 3.6,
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
        "duration_sec": 3.6,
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
        "duration_sec": 3.6,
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
        "duration_sec": 3.8,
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
        "duration_sec": 2.8,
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


def pick_squeeze_quote(lang: str = "auto", index: int = 0) -> str:
    """Return localized squeeze-edge whisper reusing SQUEEZE_QUOTES_EN when lang resolves to 'en'."""
    pool = SQUEEZE_QUOTES_EN if resolve_language(lang) == "en" else SQUEEZE_QUOTES
    return pool[int(index) % len(pool)]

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


# Lazy PEP 562 re-exports prevent circular ImportError when sibling modules are imported directly.
_LAZY_EXPORTS: dict[str, tuple[str, str]] = {
    name: ("pet_platform", name)
    for name in (
        "ALLOWED_KEY_POLL_PROCESSES", "COMPANION_RANKS", "PetConfigStore", "TypingStatsTracker",
        "_WNDENUMPROC", "_empty_typing_stats", "_get_win_long", "_is_meaningful_event",
        "_kernel32", "_set_win_long", "_setup_win32_apis", "_user32",
        "acquire_single_instance_lock", "build_sidecar_auth_headers",
        "clamp_position", "clamp_position_screens", "compute_event_total_tokens",
        "compute_input_poll_interval_ms", "default_plugin_data_dir", "detect_scene_persona",
        "discover_sidecar_api_base", "ensure_single_instance_pet", "extract_balanced_json_object",
        "format_combo_label", "format_compact_tokens", "format_companion_rank_whisper",
        "format_duration_ms", "format_usd", "get_battery_power_saver_active",
        "get_foreground_window_info", "get_monitor_rect_for_window", "get_process_name_for_pid",
        "get_ui_font_family", "get_window_class_name", "get_window_dpi_scale", "get_window_title",
        "is_allowed_key_poll_foreground", "is_antigravity_process_window", "is_error_task_event",
        "is_fullscreen_app_active", "is_safe_loopback_http_url", "is_vk_down", "load_rig_manifest",
        "physical_rect_to_logical", "pick_cost_mood", "pick_latest_task_event",
        "query_user_notification_state", "release_single_instance_lock",
        "resolve_companion_rank", "resolve_milestone_stage", "should_auto_squeeze",
        "summarize_today_tasks", "sync_lifetime_tokens", "write_json_atomic",
    )
}
_LAZY_EXPORTS.update({
    name: ("pet_simulation", name)
    for name in ("KeyBubblePop", "KeyTrailItem", "RigSimulation", "SparkleParticle", "SpringValue")
})
_LAZY_EXPORTS.update({
    name: ("pet_owner_style", name)
    for name in (
        "OwnerStyleStore", "PERSONA_MD_FILENAME", "PERSONA_SCENES", "PowerToolsUsageStore", "_DEFAULT_PERSONA_RULES_BODY",
        "_empty_owner_style_profile", "_strip_ai_lines_from_persona_md", "_write_text_atomic",
        "build_default_persona_markdown", "format_owner_mirrored_whisper", "parse_persona_markdown",
        "read_agent_state", "read_powertools_usage_snapshot", "read_quota_snapshot",
        "read_quota_snapshots_summary", "request_jump_to_conversation",
    )
})


def __getattr__(name: str) -> Any:
    target = _LAZY_EXPORTS.get(name)
    if target is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    mod_name, attr_name = target
    mod = __import__(mod_name, fromlist=[attr_name])
    val = getattr(mod, attr_name)
    globals()[name] = val
    return val


def file_stat_sig(path: Path) -> tuple[int, int]:
    """Return lightweight (mtime_ns, size) signature for polling caches."""
    try:
        st = path.stat()
        return (int(st.st_mtime_ns), int(st.st_size))
    except OSError:
        return (-1, -1)


def setup_desktop_file_logging(data_dir: Path) -> None:
    """Attach rotating desktop-pet.log handler so pythonw crashes/warnings are observable."""
    from logging.handlers import RotatingFileHandler

    log_dir = Path(data_dir) / "logs"
    try:
        log_dir.mkdir(parents=True, exist_ok=True)
        root = logging.getLogger("gemini_cat")
        if any(isinstance(h, RotatingFileHandler) for h in root.handlers):
            return
        handler = RotatingFileHandler(log_dir / "desktop-pet.log", maxBytes=1_000_000, backupCount=2, encoding="utf-8")
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
        root.setLevel(logging.INFO)
        root.addHandler(handler)
    except OSError:
        pass


def step_drag_throw(
    x: int, y: int, vx: float, vy: float, w: int, h: int, avail: tuple[int, int, int, int], dt: float
) -> tuple[int, int, float, float, bool]:
    """Advance momentum slide with friction and screen-edge rebound; returns (cx, cy, vx, vy, done)."""
    ax, ay, aw, ah = avail
    nx, ny = x + vx * dt, y + vy * dt
    max_x, max_y = max(ax, ax + aw - w), max(ay, ay + ah - h)
    cx, cy = max(ax, min(round(nx), max_x)), max(ay, min(round(ny), max_y))
    if cx != round(nx):
        vx = -vx * 0.35
    if cy != round(ny):
        vy = -vy * 0.35
    damp = max(0.0, 1.0 - dt * 6.5)
    vx, vy = vx * damp, vy * damp
    if (abs(vx) + abs(vy)) <= 12.0:
        return cx, cy, 0.0, 0.0, True
    return cx, cy, vx, vy, False


def snap_to_screen_edges(
    cx: int, cy: int, w: int, h: int, avail: tuple[int, int, int, int], margin: int = 24
) -> tuple[int, int]:
    """Gently magnetize released window to left/right/bottom work-area edges."""
    ax, ay, aw, ah = avail
    if abs(cx - ax) <= margin:
        cx = ax
    elif abs((ax + aw - w) - cx) <= margin:
        cx = ax + aw - w
    if abs((ay + ah - h) - cy) <= margin:
        cy = ay + ah - h
    return cx, cy


def resolve_hotkey_label_tables(lang: str) -> tuple[dict[str, str], dict[str, str], dict[str, str]]:
    """Return localized framing/hud/scene label dictionaries from I18N_BUNDLE."""
    lk = "en" if resolve_language(lang) == "en" else "zh"
    fl = (I18N_BUNDLE.get("framingLabels") or {}).get(lk) or {}
    hl = (I18N_BUNDLE.get("hudLabels") or {}).get(lk) or {}
    sl = (I18N_BUNDLE.get("sceneLabels") or {}).get(lk) or {}
    return dict(fl), dict(hl), dict(sl)


if TYPE_CHECKING:
    from pet_owner_style import (
        OwnerStyleStore, PERSONA_MD_FILENAME, PERSONA_SCENES, PowerToolsUsageStore, _DEFAULT_PERSONA_RULES_BODY,
        _empty_owner_style_profile, _strip_ai_lines_from_persona_md, _write_text_atomic,
        build_default_persona_markdown, format_owner_mirrored_whisper, parse_persona_markdown,
        read_agent_state, read_powertools_usage_snapshot, read_quota_snapshot,
        read_quota_snapshots_summary, request_jump_to_conversation,
    )
    from pet_platform import (
        ALLOWED_KEY_POLL_PROCESSES, COMPANION_RANKS, PetConfigStore, TypingStatsTracker,
        _WNDENUMPROC, _empty_typing_stats, _get_win_long, _is_meaningful_event,
        _kernel32, _set_win_long, _setup_win32_apis, _user32,
        acquire_single_instance_lock, build_sidecar_auth_headers,
        clamp_position, clamp_position_screens, compute_event_total_tokens,
        compute_input_poll_interval_ms, default_plugin_data_dir, detect_scene_persona,
        discover_sidecar_api_base, ensure_single_instance_pet, extract_balanced_json_object,
        format_combo_label, format_compact_tokens, format_companion_rank_whisper,
        format_duration_ms, format_usd, get_battery_power_saver_active,
        get_foreground_window_info, get_monitor_rect_for_window, get_process_name_for_pid,
        get_ui_font_family, get_window_class_name, get_window_dpi_scale, get_window_title,
        is_allowed_key_poll_foreground, is_antigravity_process_window, is_error_task_event,
        is_fullscreen_app_active, is_safe_loopback_http_url, is_vk_down, load_rig_manifest,
        physical_rect_to_logical, pick_cost_mood, pick_latest_task_event,
        query_user_notification_state, release_single_instance_lock,
        resolve_companion_rank, resolve_milestone_stage, should_auto_squeeze,
        summarize_today_tasks, sync_lifetime_tokens, write_json_atomic,
    )
    from pet_simulation import KeyBubblePop, KeyTrailItem, RigSimulation, SparkleParticle, SpringValue
