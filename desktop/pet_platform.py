"""Win32 helpers, single-instance guard, persistence, task stats, and config store extracted from pet_core.py."""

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
from typing import Any, Sequence

from pet_core import (COMBO_PRIORITY, DESK_KEY_BY_CODE, KEY_BY_CODE, MILESTONE_STAGES, VALID_FRAMINGS, VALID_KEY_HUD_MODES, VALID_LANGUAGES, VALID_SCENES, _ACADEMIC_MODEL_RE, _ERROR_REASON_RE, _TURBO_MODEL_RE, ctypes, normalize_skin_id, wintypes)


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

_FULLSCREEN_IGNORE_CLASSES: frozenset[str] = frozenset({
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "Windows.UI.Core.CoreWindow",
    "DV2ControlHost",
    "MultitaskingViewFrame",
})


def _setup_extra_win32_apis() -> tuple[Any, Any, Any]:
    if sys.platform != "win32" or ctypes is None or wintypes is None or _user32 is None:
        return None, None, None
    try:
        class _MONITORINFO(ctypes.Structure):
            _fields_ = [
                ("cbSize", wintypes.DWORD),
                ("rcMonitor", wintypes.RECT),
                ("rcWork", wintypes.RECT),
                ("dwFlags", wintypes.DWORD),
            ]

        _user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        _user32.GetClassNameW.restype = ctypes.c_int
        _user32.MonitorFromWindow.argtypes = [wintypes.HWND, wintypes.DWORD]
        _user32.MonitorFromWindow.restype = wintypes.HMONITOR
        _user32.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.POINTER(_MONITORINFO)]
        _user32.GetMonitorInfoW.restype = wintypes.BOOL
        get_dpi_fn = getattr(_user32, "GetDpiForWindow", None)
        if get_dpi_fn is not None:
            get_dpi_fn.argtypes = [wintypes.HWND]
            get_dpi_fn.restype = wintypes.UINT
        shell32 = getattr(ctypes.windll, "shell32", None)
        if shell32 is not None and hasattr(shell32, "SHQueryUserNotificationState"):
            shell32.SHQueryUserNotificationState.argtypes = [ctypes.POINTER(ctypes.c_int)]
            shell32.SHQueryUserNotificationState.restype = ctypes.c_long
        return shell32, _MONITORINFO, get_dpi_fn
    except Exception:
        return None, None, None


_shell32, _MONITORINFO_CLS, _get_dpi_for_window = _setup_extra_win32_apis()


def query_user_notification_state() -> int:
    """Return Win32 SHQueryUserNotificationState value (2=BUSY, 3=D3D_FULLSCREEN, 4=PRESENTATION, 5=ACCEPTS)."""
    if _shell32 is None or ctypes is None or not hasattr(_shell32, "SHQueryUserNotificationState"):
        return 0
    try:
        state = ctypes.c_int(0)
        hr = int(_shell32.SHQueryUserNotificationState(ctypes.byref(state)))
        return int(state.value) if hr == 0 else 0
    except Exception:
        return 0


def get_window_class_name(hwnd: int) -> str:
    if _user32 is None or not hwnd or ctypes is None:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(128)
        n = int(_user32.GetClassNameW(hwnd, buf, 128))
        return buf.value if n > 0 else ""
    except Exception:
        return ""


def get_monitor_rect_for_window(hwnd: int) -> tuple[int, int, int, int] | None:
    """Return physical (x, y, w, h) of the monitor hosting hwnd via MonitorFromWindow + GetMonitorInfoW."""
    if _user32 is None or _MONITORINFO_CLS is None or not hwnd or ctypes is None:
        return None
    try:
        hmon = _user32.MonitorFromWindow(hwnd, 2)  # MONITOR_DEFAULTTONEAREST
        if not hmon:
            return None
        mi = _MONITORINFO_CLS()
        mi.cbSize = ctypes.sizeof(_MONITORINFO_CLS)
        if not _user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
            return None
        r = mi.rcMonitor
        w, h = int(r.right - r.left), int(r.bottom - r.top)
        return (int(r.left), int(r.top), w, h) if (w > 0 and h > 0) else None
    except Exception:
        return None


def get_window_dpi_scale(hwnd: int, fallback_dpr: float = 1.0) -> float:
    """Return DPI scale factor for hwnd (e.g. 1.0, 1.25, 1.5, 2.0) for mixed-DPI multi-monitor math."""
    fb = max(1.0, min(4.0, float(fallback_dpr or 1.0)))
    if _get_dpi_for_window is None or not hwnd:
        return fb
    try:
        dpi = int(_get_dpi_for_window(hwnd))
        if dpi >= 96:
            return max(1.0, min(4.0, dpi / 96.0))
    except Exception:
        pass
    return fb


def is_fullscreen_app_active(
    fg_hwnd: int,
    fg_rect: tuple[int, int, int, int] | None,
    *,
    own_hwnd: int = 0,
    own_pid: int = 0,
    fg_pid: int = 0,
    notification_state: int | None = None,
    monitor_rect: tuple[int, int, int, int] | None = None,
    class_name: str | None = None,
) -> bool:
    """Detect fullscreen games, videos, or presentation mode while ignoring desktop shell & own windows."""
    if not fg_hwnd:
        return False
    if own_hwnd and int(fg_hwnd) == int(own_hwnd):
        return False
    if own_pid and fg_pid and int(fg_pid) == int(own_pid):
        return False
    qstate = query_user_notification_state() if notification_state is None else int(notification_state)
    if qstate in (2, 3, 4):
        return True
    if fg_rect is not None and len(fg_rect) == 4:
        cls = get_window_class_name(fg_hwnd) if class_name is None else str(class_name)
        if cls in _FULLSCREEN_IGNORE_CLASSES:
            return False
        mrect = get_monitor_rect_for_window(fg_hwnd) if monitor_rect is None else monitor_rect
        if mrect is not None and len(mrect) == 4:
            fx, fy, fw, fh = (int(v) for v in fg_rect)
            mx, my, mw, mh = (int(v) for v in mrect)
            if mw >= 640 and mh >= 480 and fw > 0 and fh > 0:
                if fx <= mx + 2 and fy <= my + 2 and (fx + fw) >= (mx + mw - 2) and (fy + fh) >= (my + mh - 2):
                    return True
    return False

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

ALLOWED_KEY_POLL_PROCESSES: tuple[str, ...] = (
    "antigravity",
    "code",
    "code - insiders",
    "cursor",
    "electron",
)

def get_process_name_for_pid(pid: int) -> str:
    """Return lowercase executable stem for pid on Windows (empty string on failure)."""
    if sys.platform != "win32" or not pid or pid <= 0 or _kernel32 is None or ctypes is None or wintypes is None:
        return ""
    handle = _kernel32.OpenProcess(0x1000, False, int(pid))
    if not handle:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(512)
        size = wintypes.DWORD(512)
        if _kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
            return Path(buf.value).stem.lower()
        return ""
    finally:
        _kernel32.CloseHandle(handle)

def is_allowed_key_poll_foreground(
    fg_hwnd: int,
    fg_title: str,
    fg_pid: int,
    *,
    own_pid: int | None = None,
    proc_name: str | None = None,
) -> bool:
    """Allow key polling strictly inside allowlisted IDE processes (fail-closed)."""
    if own_pid is not None and fg_pid and int(fg_pid) == int(own_pid):
        return True
    if not fg_hwnd or not fg_pid:
        return False
    pname = (
        proc_name.strip().lower().removesuffix(".exe")
        if proc_name is not None
        else get_process_name_for_pid(int(fg_pid))
    )
    if pname not in ALLOWED_KEY_POLL_PROCESSES:
        return False
    if pname == "electron":
        return "antigravity" in str(fg_title or "").lower()
    return True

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


def clamp_position_screens(
    x: int,
    y: int,
    width: int,
    height: int,
    screen_rects: Sequence[tuple[int, int, int, int]],
) -> tuple[int, int]:
    """Clamp (x, y) across all connected monitors so dragging freely crosses display boundaries."""
    rects = [r for r in screen_rects if len(r) == 4 and int(r[2]) > 0 and int(r[3]) > 0]
    if not rects:
        return int(x), int(y)
    center_x = int(x) + width * 0.5
    center_y = int(y) + height * 0.5
    for r in rects:
        ax, ay, aw, ah = (int(v) for v in r)
        if ax <= center_x <= (ax + aw) and ay <= center_y <= (ay + ah):
            return clamp_position(x, y, width, height, (ax, ay, aw, ah))
    best_pos = clamp_position(x, y, width, height, (int(rects[0][0]), int(rects[0][1]), int(rects[0][2]), int(rects[0][3])))
    best_dist = (best_pos[0] - int(x)) ** 2 + (best_pos[1] - int(y)) ** 2
    for r in rects[1:]:
        cand = clamp_position(x, y, width, height, (int(r[0]), int(r[1]), int(r[2]), int(r[3])))
        dist = (cand[0] - int(x)) ** 2 + (cand[1] - int(y)) ** 2
        if dist < best_dist:
            best_dist = dist
            best_pos = cand
    return best_pos


def compute_input_poll_interval_ms(
    sim: Any,
    *,
    visible: bool = True,
    hidden_by_follow: bool = False,
    hidden_by_fullscreen: bool = False,
    dragging: bool = False,
    focus_mode: bool = False,
) -> int:
    """Adaptive foreground/key polling interval (20ms active, 60ms calm, 120ms asleep/focus, 300ms hidden)."""
    if not visible or hidden_by_follow or hidden_by_fullscreen:
        return 300
    if dragging:
        return 20
    if (
        getattr(sim, "pressed_extended", None)
        or getattr(sim, "extended_pressed_codes", None)
        or getattr(sim, "key_press_anim", None)
    ):
        return 20
    idle_sec = max(0.0, float(getattr(sim, "t", 0.0)) - float(getattr(sim, "last_activity_at", 0.0)))
    if idle_sec < 3.0:
        return 20
    if focus_mode or idle_sec > 25.0:
        return 120
    return 60


COMPANION_RANKS: tuple[dict[str, Any], ...] = (
    {"rank": 1, "min_score": 0, "badge": "✦", "zh": "星尘初遇", "en": "Stardust Sprout", "accent": "#60a5fa"},
    {"rank": 2, "min_score": 150_000, "badge": "✧", "zh": "星辉共振", "en": "Starlight Sync", "accent": "#818cf8"},
    {"rank": 3, "min_score": 600_000, "badge": "★", "zh": "极光协奏", "en": "Aurora Ensemble", "accent": "#a855f7"},
    {"rank": 4, "min_score": 2_000_000, "badge": "❖", "zh": "银河星咏", "en": "Galaxy Chanter", "accent": "#ec4899"},
    {"rank": 5, "min_score": 8_000_000, "badge": "♕", "zh": "苍穹星神", "en": "Celestial Sovereign", "accent": "#f59e0b"},
)


def resolve_companion_rank(lifetime_tokens: int, total_keystrokes: int = 0) -> dict[str, Any]:
    """Zero-penalty positive companion rank progression from lifetime tokens + keystrokes (no decay)."""
    tok = max(0, int(lifetime_tokens or 0))
    keys = max(0, int(total_keystrokes or 0))
    score = tok + keys * 40
    cur_idx = 0
    for idx, tier in enumerate(COMPANION_RANKS):
        if score >= int(tier["min_score"]):
            cur_idx = idx
    cur = dict(COMPANION_RANKS[cur_idx])
    is_max = cur_idx >= len(COMPANION_RANKS) - 1
    next_score = int(COMPANION_RANKS[cur_idx + 1]["min_score"]) if not is_max else int(cur["min_score"])
    if is_max:
        progress = 1.0
    else:
        span = max(1, next_score - int(cur["min_score"]))
        progress = max(0.0, min(1.0, (score - int(cur["min_score"])) / span))
    cur["score"] = score
    cur["next_rank_score"] = next_score
    cur["progress"] = round(progress, 4)
    cur["is_max"] = is_max
    return cur

def format_companion_rank_whisper(rank_info: dict[str, Any], language: str = "auto") -> str:
    en = resolve_language(language) == "en"
    title = str(rank_info["en"] if en else rank_info["zh"])
    badge = str(rank_info["badge"])
    rank = int(rank_info["rank"])
    return (
        f"{badge} Rank {rank} unlocked: {title} nya ✨"
        if en
        else f"{badge} 解锁陪伴勋章 Lv.{rank}「{title}」喵 ✨"
    )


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
        "auto_hide_fullscreen": True,
        "focus_mode": False,
        "companion_rank_seen": 1,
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
        if "auto_hide_fullscreen" in patch:
            self.state["auto_hide_fullscreen"] = bool(patch["auto_hide_fullscreen"])
        if "focus_mode" in patch:
            self.state["focus_mode"] = bool(patch["focus_mode"])
        if "companion_rank_seen" in patch and patch["companion_rank_seen"] is not None:
            try:
                self.state["companion_rank_seen"] = max(1, int(patch["companion_rank_seen"]))
            except (TypeError, ValueError):
                pass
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
