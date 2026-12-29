"""Win32 helpers, single-instance guard, persistence, task stats, and config store extracted from pet_core.py."""

from __future__ import annotations

import atexit
import base64
from datetime import datetime
import json
import locale
import logging
from logging.handlers import RotatingFileHandler
import math
import os
import random
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Sequence
from urllib.parse import urlparse

from pet_core import (COMBO_PRIORITY, DEFAULT_OUTFIT, DEFAULT_SPEED_UNIT, DESK_KEY_BY_CODE, DESK_KEY_BY_CODE_104, KEY_BY_CODE, MILESTONE_STAGES, SHARED_RULES, VALID_FRAMINGS, VALID_KEY_HUD_MODES, VALID_LANGUAGES, VALID_SCENES, VALID_SPEED_UNITS, _ACADEMIC_MODEL_RE, _ERROR_REASON_RE, _TURBO_MODEL_RE, ctypes, get_key_poll_vk, normalize_outfit_id, normalize_skin_id, normalize_speed_unit, resolve_language, wintypes)

_PLATFORM_LOG = logging.getLogger("gemini_cat.platform")
_LOG_RATE_LOCK = threading.Lock()
_LOG_RATE_LAST: dict[str, float] = {}
_CRASH_HOOKS_INSTALLED = False
_ORIG_SYS_EXCEPTHOOK: Any = None
_ORIG_THREAD_EXCEPTHOOK: Any = None


def log_exception_rate_limited(
    logger: logging.Logger,
    key: str,
    exc: BaseException | str,
    *,
    level: int = logging.DEBUG,
    min_interval_sec: float = 30.0,
    msg: str | None = None,
) -> bool:
    """Emit a structured log line at most once per min_interval_sec per key (prevents log spam)."""
    now = time.monotonic()
    with _LOG_RATE_LOCK:
        last = _LOG_RATE_LAST.get(key)
        if last is not None and (now - last) < max(0.0, float(min_interval_sec)):
            return False
        if len(_LOG_RATE_LAST) > 256:
            _LOG_RATE_LAST.clear()
        _LOG_RATE_LAST[key] = now
    if isinstance(exc, BaseException):
        logger.log(level, "%s: %s: %s", msg or key, type(exc).__name__, exc)
    else:
        logger.log(level, "%s: %s", msg or key, exc)
    return True


def _fallback_crash_log_path(data_dir: Path | None = None) -> Path:
    if data_dir is not None:
        return Path(data_dir) / "logs" / "desktop-pet.log"
    local_app = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app:
        return Path(local_app) / "gemini-cat-powertools" / "desktop-pet.log"
    return default_plugin_data_dir() / "logs" / "desktop-pet.log"


def _ensure_rotating_crash_handler(data_dir: Path | None = None) -> Path | None:
    root = logging.getLogger("gemini_cat")
    existing = next((h for h in root.handlers if isinstance(h, RotatingFileHandler)), None)
    if existing is not None:
        return Path(existing.baseFilename)
    candidates = [_fallback_crash_log_path(data_dir)]
    local_fallback = _fallback_crash_log_path(None)
    if local_fallback not in candidates:
        candidates.append(local_fallback)
    for log_path in candidates:
        try:
            log_path.parent.mkdir(parents=True, exist_ok=True)
            handler = RotatingFileHandler(log_path, maxBytes=1_000_000, backupCount=2, encoding="utf-8")
            handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
            root.setLevel(min(root.level or logging.INFO, logging.INFO))
            root.addHandler(handler)
            return log_path
        except OSError:
            continue
    return None


def install_crash_excepthooks(data_dir: Path | None = None) -> Path | None:
    """Install sys.excepthook + threading.excepthook so pythonw.exe crashes write to desktop-pet.log."""
    global _CRASH_HOOKS_INSTALLED, _ORIG_SYS_EXCEPTHOOK, _ORIG_THREAD_EXCEPTHOOK
    log_path = _ensure_rotating_crash_handler(data_dir)
    if _CRASH_HOOKS_INSTALLED:
        return log_path
    _ORIG_SYS_EXCEPTHOOK = sys.excepthook
    _ORIG_THREAD_EXCEPTHOOK = getattr(threading, "excepthook", None)
    crash_log = logging.getLogger("gemini_cat.crash")

    def _sys_hook(exc_type, exc_value, exc_tb) -> None:
        if issubclass(exc_type, KeyboardInterrupt):
            if callable(_ORIG_SYS_EXCEPTHOOK):
                _ORIG_SYS_EXCEPTHOOK(exc_type, exc_value, exc_tb)
            return
        try:
            crash_log.critical("Unhandled main-thread exception", exc_info=(exc_type, exc_value, exc_tb))
            for h in logging.getLogger("gemini_cat").handlers:
                try:
                    h.flush()
                except OSError:
                    pass
        except Exception:
            pass
        if callable(_ORIG_SYS_EXCEPTHOOK):
            _ORIG_SYS_EXCEPTHOOK(exc_type, exc_value, exc_tb)

    def _thread_hook(args) -> None:
        if issubclass(args.exc_type, SystemExit):
            return
        try:
            tname = getattr(getattr(args, "thread", None), "name", "unknown")
            crash_log.critical(
                "Unhandled exception in thread %s",
                tname,
                exc_info=(args.exc_type, args.exc_value, args.exc_traceback),
            )
            for h in logging.getLogger("gemini_cat").handlers:
                try:
                    h.flush()
                except OSError:
                    pass
        except Exception:
            pass
        if callable(_ORIG_THREAD_EXCEPTHOOK):
            _ORIG_THREAD_EXCEPTHOOK(args)

    sys.excepthook = _sys_hook
    if hasattr(threading, "excepthook"):
        threading.excepthook = _thread_hook
    _CRASH_HOOKS_INSTALLED = True
    return log_path


class _FILETIME(ctypes.Structure if ctypes is not None else object):  # type: ignore[misc]
    if ctypes is not None and wintypes is not None:
        _fields_ = [("dwLowDateTime", wintypes.DWORD), ("dwHighDateTime", wintypes.DWORD)]


class _KBDLLHOOKSTRUCT(ctypes.Structure if ctypes is not None else object):  # type: ignore[misc]
    if ctypes is not None and wintypes is not None:
        _fields_ = [
            ("vkCode", wintypes.DWORD),
            ("scanCode", wintypes.DWORD),
            ("flags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ctypes.c_size_t),
        ]


def _setup_win32_apis() -> tuple[Any, Any, Any, Any, Any]:
    if sys.platform != "win32" or ctypes is None or wintypes is None:
        return None, None, None, None, None
    user32, kernel32 = ctypes.windll.user32, ctypes.windll.kernel32
    is_64 = ctypes.sizeof(ctypes.c_void_p) == 8
    lp_t = ctypes.c_longlong if is_64 else ctypes.c_long
    lresult_t = ctypes.c_ssize_t
    hhook_t = getattr(wintypes, "HHOOK", wintypes.HANDLE)
    hmod_t = getattr(wintypes, "HMODULE", wintypes.HANDLE)
    hinst_t = getattr(wintypes, "HINSTANCE", wintypes.HANDLE)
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
    user32.IsWindow.argtypes, user32.IsWindow.restype = [wintypes.HWND], wintypes.BOOL
    user32.IsWindowVisible.argtypes, user32.IsWindowVisible.restype = [wintypes.HWND], wintypes.BOOL
    user32.ShowWindow.argtypes, user32.ShowWindow.restype = [wintypes.HWND, ctypes.c_int], wintypes.BOOL
    user32.SetForegroundWindow.argtypes, user32.SetForegroundWindow.restype = [wintypes.HWND], wintypes.BOOL
    if hasattr(user32, "RegisterHotKey"):
        user32.RegisterHotKey.argtypes, user32.RegisterHotKey.restype = [wintypes.HWND, ctypes.c_int, wintypes.UINT, wintypes.UINT], wintypes.BOOL
    if hasattr(user32, "UnregisterHotKey"):
        user32.UnregisterHotKey.argtypes, user32.UnregisterHotKey.restype = [wintypes.HWND, ctypes.c_int], wintypes.BOOL
    if hasattr(user32, "SystemParametersInfoW"):
        user32.SystemParametersInfoW.argtypes, user32.SystemParametersInfoW.restype = [wintypes.UINT, wintypes.UINT, ctypes.c_void_p, wintypes.UINT], wintypes.BOOL
    if hasattr(user32, "SetWindowsHookExW"):
        hookproc = ctypes.WINFUNCTYPE(lresult_t, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM)
        user32.SetWindowsHookExW.argtypes, user32.SetWindowsHookExW.restype = [ctypes.c_int, hookproc, hinst_t, wintypes.DWORD], hhook_t
        user32.UnhookWindowsHookEx.argtypes, user32.UnhookWindowsHookEx.restype = [hhook_t], wintypes.BOOL
        user32.CallNextHookEx.argtypes, user32.CallNextHookEx.restype = [hhook_t, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM], lresult_t
    if hasattr(user32, "GetMessageW"):
        user32.GetMessageW.argtypes, user32.GetMessageW.restype = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT], ctypes.c_int
    if hasattr(user32, "PeekMessageW"):
        user32.PeekMessageW.argtypes, user32.PeekMessageW.restype = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT], wintypes.BOOL
    if hasattr(user32, "PostThreadMessageW"):
        user32.PostThreadMessageW.argtypes, user32.PostThreadMessageW.restype = [wintypes.DWORD, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM], wintypes.BOOL
    wndenumproc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user32.EnumWindows.argtypes, user32.EnumWindows.restype = [wndenumproc, wintypes.LPARAM], wintypes.BOOL
    kernel32.OpenProcess.argtypes, kernel32.OpenProcess.restype = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD], wintypes.HANDLE
    kernel32.QueryFullProcessImageNameW.argtypes, kernel32.QueryFullProcessImageNameW.restype = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)], wintypes.BOOL
    kernel32.WaitForSingleObject.argtypes, kernel32.WaitForSingleObject.restype = [wintypes.HANDLE, wintypes.DWORD], wintypes.DWORD
    kernel32.TerminateProcess.argtypes, kernel32.TerminateProcess.restype = [wintypes.HANDLE, wintypes.UINT], wintypes.BOOL
    kernel32.CloseHandle.argtypes, kernel32.CloseHandle.restype = [wintypes.HANDLE], wintypes.BOOL
    if hasattr(kernel32, "GetCurrentThreadId"):
        kernel32.GetCurrentThreadId.argtypes, kernel32.GetCurrentThreadId.restype = [], wintypes.DWORD
    if hasattr(kernel32, "GetModuleHandleW"):
        kernel32.GetModuleHandleW.argtypes, kernel32.GetModuleHandleW.restype = [wintypes.LPCWSTR], hmod_t
    if hasattr(kernel32, "LocalFree"):
        kernel32.LocalFree.argtypes, kernel32.LocalFree.restype = [ctypes.c_void_p], ctypes.c_void_p
    if hasattr(kernel32, "GetProcessTimes"):
        kernel32.GetProcessTimes.argtypes = [
            wintypes.HANDLE,
            ctypes.POINTER(_FILETIME),
            ctypes.POINTER(_FILETIME),
            ctypes.POINTER(_FILETIME),
            ctypes.POINTER(_FILETIME),
        ]
        kernel32.GetProcessTimes.restype = wintypes.BOOL
    return user32, kernel32, get_win_long, set_win_long, wndenumproc

_user32, _kernel32, _get_win_long, _set_win_long, _WNDENUMPROC = _setup_win32_apis()
_HOOKPROC = (
    ctypes.WINFUNCTYPE(ctypes.c_ssize_t, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM)
    if (sys.platform == "win32" and ctypes is not None and wintypes is not None)
    else None
)

_FULLSCREEN_IGNORE_CLASSES: frozenset[str] = frozenset({
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "Windows.UI.Core.CoreWindow",
    "DV2ControlHost",
    "MultitaskingViewFrame",
    "WallpaperEngine",
    "WPEMain",
    "WPEBackground",
    "LivelyWallpaper",
    "RainmeterMeterWindow",
    "Rainmeter",
    "DeskWidget",
    "SysListView32",
    "SHELLDLL_DefView",
    "NotifyIconOverflowWindow",
    "TopLevelWindowForOverflowXamlIsland",
    "ApplicationFrameInputSinkWindow",
})

_FULLSCREEN_IGNORE_PROCESSES: frozenset[str] = frozenset({
    "wallpaper32",
    "wallpaper64",
    "wallpaperservice32",
    "wallpaperservice64",
    "wallpaperengine",
    "lively",
    "livelywpf",
    "rainmeter",
    "translucenttb",
    "desktopwallpaper",
})

DPAPI_ENVELOPE_VERSION = 1
_CRYPTPROTECT_UI_FORBIDDEN = 0x01
_SPI_GETCLIENTAREAANIMATION = 0x1042
_MDT_EFFECTIVE_DPI = 0


def _setup_extra_win32_apis() -> tuple[Any, Any, Any, Any, Any, Any]:
    if sys.platform != "win32" or ctypes is None or wintypes is None or _user32 is None:
        return None, None, None, None, None, None
    try:
        class _MONITORINFOEXW(ctypes.Structure):
            _fields_ = [
                ("cbSize", wintypes.DWORD),
                ("rcMonitor", wintypes.RECT),
                ("rcWork", wintypes.RECT),
                ("dwFlags", wintypes.DWORD),
                ("szDevice", wintypes.WCHAR * 32),
            ]

        class _DATA_BLOB(ctypes.Structure):
            _fields_ = [
                ("cbData", wintypes.DWORD),
                ("pbData", ctypes.POINTER(ctypes.c_ubyte)),
            ]

        _user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        _user32.GetClassNameW.restype = ctypes.c_int
        _user32.MonitorFromWindow.argtypes = [wintypes.HWND, wintypes.DWORD]
        _user32.MonitorFromWindow.restype = wintypes.HMONITOR
        _user32.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.POINTER(_MONITORINFOEXW)]
        _user32.GetMonitorInfoW.restype = wintypes.BOOL
        if hasattr(_user32, "SetProcessDpiAwarenessContext"):
            _user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            _user32.SetProcessDpiAwarenessContext.restype = wintypes.BOOL
        get_dpi_fn = getattr(_user32, "GetDpiForWindow", None)
        if get_dpi_fn is not None:
            get_dpi_fn.argtypes = [wintypes.HWND]
            get_dpi_fn.restype = wintypes.UINT
        shell32 = getattr(ctypes.windll, "shell32", None)
        if shell32 is not None and hasattr(shell32, "SHQueryUserNotificationState"):
            shell32.SHQueryUserNotificationState.argtypes = [ctypes.POINTER(ctypes.c_int)]
            shell32.SHQueryUserNotificationState.restype = ctypes.c_long
        get_dpi_mon_fn = None
        try:
            shcore = getattr(ctypes.windll, "shcore", None)
            if shcore is not None and hasattr(shcore, "GetDpiForMonitor"):
                get_dpi_mon_fn = shcore.GetDpiForMonitor
                get_dpi_mon_fn.argtypes = [
                    wintypes.HMONITOR,
                    ctypes.c_int,
                    ctypes.POINTER(wintypes.UINT),
                    ctypes.POINTER(wintypes.UINT),
                ]
                get_dpi_mon_fn.restype = ctypes.c_long
        except OSError as exc:
            log_exception_rate_limited(_PLATFORM_LOG, "shcore_load", exc)
        crypt32 = None
        try:
            crypt32 = getattr(ctypes.windll, "crypt32", None)
            if crypt32 is not None:
                if hasattr(crypt32, "CryptProtectData"):
                    crypt32.CryptProtectData.argtypes = [
                        ctypes.POINTER(_DATA_BLOB),
                        wintypes.LPCWSTR,
                        ctypes.POINTER(_DATA_BLOB),
                        ctypes.c_void_p,
                        ctypes.c_void_p,
                        wintypes.DWORD,
                        ctypes.POINTER(_DATA_BLOB),
                    ]
                    crypt32.CryptProtectData.restype = wintypes.BOOL
                if hasattr(crypt32, "CryptUnprotectData"):
                    crypt32.CryptUnprotectData.argtypes = [
                        ctypes.POINTER(_DATA_BLOB),
                        ctypes.POINTER(wintypes.LPWSTR),
                        ctypes.POINTER(_DATA_BLOB),
                        ctypes.c_void_p,
                        ctypes.c_void_p,
                        wintypes.DWORD,
                        ctypes.POINTER(_DATA_BLOB),
                    ]
                    crypt32.CryptUnprotectData.restype = wintypes.BOOL
        except OSError as exc:
            log_exception_rate_limited(_PLATFORM_LOG, "crypt32_load", exc)
            crypt32 = None
        return shell32, _MONITORINFOEXW, get_dpi_fn, get_dpi_mon_fn, crypt32, _DATA_BLOB
    except Exception as exc:
        log_exception_rate_limited(_PLATFORM_LOG, "extra_win32_setup", exc, level=logging.WARNING)
        return None, None, None, None, None, None


_shell32, _MONITORINFO_CLS, _get_dpi_for_window, _get_dpi_for_monitor, _crypt32, _DATA_BLOB_CLS = _setup_extra_win32_apis()


def enable_per_monitor_dpi_awareness() -> bool:
    """Opt process into Per-Monitor V2 DPI awareness before QApplication creation (idempotent)."""
    if sys.platform != "win32" or _user32 is None or ctypes is None:
        return False
    fn = getattr(_user32, "SetProcessDpiAwarenessContext", None)
    if fn is None:
        return False
    try:
        # DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (DPI_AWARENESS_CONTEXT)-4
        return bool(fn(ctypes.c_void_p(-4)))
    except Exception as exc:
        log_exception_rate_limited(_PLATFORM_LOG, "dpi_awareness", exc)
        return False


def get_os_reduced_motion() -> bool:
    """Return True when OS disables client-area animations (or GCP_REDUCED_MOTION=1 override)."""
    env_val = os.environ.get("GCP_REDUCED_MOTION", "").strip().lower()
    if env_val in ("1", "true", "yes", "on"):
        return True
    if env_val in ("0", "false", "no", "off"):
        return False
    if sys.platform != "win32" or _user32 is None or ctypes is None or wintypes is None:
        return False
    fn = getattr(_user32, "SystemParametersInfoW", None)
    if fn is None:
        return False
    try:
        anim_enabled = wintypes.BOOL(True)
        if fn(_SPI_GETCLIENTAREAANIMATION, 0, ctypes.byref(anim_enabled), 0):
            return not bool(anim_enabled.value)
    except Exception as exc:
        log_exception_rate_limited(_PLATFORM_LOG, "spi_reduced_motion", exc)
    return False


def is_dpapi_envelope(obj: Any) -> bool:
    return (
        isinstance(obj, dict)
        and obj.get("dpapi") is True
        and obj.get("v") == DPAPI_ENVELOPE_VERSION
        and isinstance(obj.get("cipher"), str)
        and bool(obj.get("cipher", "").strip())
    )


def dpapi_protect_bytes(plaintext: bytes) -> bytes:
    """Encrypt bytes with Windows DPAPI CurrentUser scope (matches .NET ProtectedData with null entropy)."""
    if sys.platform != "win32" or _crypt32 is None or _kernel32 is None or _DATA_BLOB_CLS is None or ctypes is None:
        raise RuntimeError("Windows DPAPI unavailable")
    buf = (ctypes.c_ubyte * len(plaintext)).from_buffer_copy(plaintext) if plaintext else (ctypes.c_ubyte * 1)()
    in_blob = _DATA_BLOB_CLS(len(plaintext), ctypes.cast(buf, ctypes.POINTER(ctypes.c_ubyte)))
    out_blob = _DATA_BLOB_CLS()
    ok = _crypt32.CryptProtectData(
        ctypes.byref(in_blob),
        None,
        None,
        None,
        None,
        _CRYPTPROTECT_UI_FORBIDDEN,
        ctypes.byref(out_blob),
    )
    if not ok:
        raise OSError("CryptProtectData failed")
    try:
        return ctypes.string_at(out_blob.pbData, int(out_blob.cbData))
    finally:
        if out_blob.pbData:
            _kernel32.LocalFree(out_blob.pbData)


def dpapi_unprotect_bytes(ciphertext: bytes) -> bytes:
    """Decrypt bytes encrypted with Windows DPAPI CurrentUser scope (zero optional entropy)."""
    if sys.platform != "win32" or _crypt32 is None or _kernel32 is None or _DATA_BLOB_CLS is None or ctypes is None:
        raise RuntimeError("Windows DPAPI unavailable")
    buf = (ctypes.c_ubyte * len(ciphertext)).from_buffer_copy(ciphertext) if ciphertext else (ctypes.c_ubyte * 1)()
    in_blob = _DATA_BLOB_CLS(len(ciphertext), ctypes.cast(buf, ctypes.POINTER(ctypes.c_ubyte)))
    out_blob = _DATA_BLOB_CLS()
    ok = _crypt32.CryptUnprotectData(
        ctypes.byref(in_blob),
        None,
        None,
        None,
        None,
        _CRYPTPROTECT_UI_FORBIDDEN,
        ctypes.byref(out_blob),
    )
    if not ok:
        raise OSError("CryptUnprotectData failed")
    try:
        return ctypes.string_at(out_blob.pbData, int(out_blob.cbData))
    finally:
        if out_blob.pbData:
            _kernel32.LocalFree(out_blob.pbData)


def _should_use_dpapi() -> bool:
    return sys.platform == "win32" and _crypt32 is not None and _DATA_BLOB_CLS is not None


def write_secret_json_secure(path: Path | str, data: dict[str, Any]) -> bool:
    """Persist secret JSON wrapped in DPAPI envelope on Windows, or chmod 0o600 plaintext on non-Windows."""
    target = Path(path)
    payload: Any = data
    if _should_use_dpapi():
        raw_bytes = json.dumps(data, ensure_ascii=False).encode("utf-8")
        cipher = dpapi_protect_bytes(raw_bytes)
        payload = {
            "dpapi": True,
            "v": DPAPI_ENVELOPE_VERSION,
            "cipher": base64.b64encode(cipher).decode("ascii"),
        }
    ok = write_json_atomic(target, payload)
    if ok:
        try:
            os.chmod(target, 0o600)
        except OSError as exc:
            log_exception_rate_limited(_PLATFORM_LOG, f"chmod:{target.name}", exc)
    return ok


def read_secret_json_secure(path: Path | str, *, migrate: bool = True) -> dict[str, Any]:
    """Read DPAPI-encrypted secret JSON (or migrate legacy plaintext JSON transparently on Windows)."""
    target = Path(path)
    if not target.exists():
        return {}
    try:
        parsed = json.loads(target.read_text(encoding="utf-8"))
    except Exception as exc:
        log_exception_rate_limited(_PLATFORM_LOG, f"read_secret:{target.name}", exc)
        return {}
    if not isinstance(parsed, dict):
        return {}
    if is_dpapi_envelope(parsed):
        try:
            cipher = base64.b64decode(parsed["cipher"], validate=True)
            plain = json.loads(dpapi_unprotect_bytes(cipher).decode("utf-8"))
            return plain if isinstance(plain, dict) else {}
        except Exception as exc:
            log_exception_rate_limited(_PLATFORM_LOG, f"dpapi_unprotect:{target.name}", exc, level=logging.WARNING)
            return {}
    if migrate and _should_use_dpapi() and parsed:
        try:
            write_secret_json_secure(target, parsed)
        except Exception as exc:
            log_exception_rate_limited(_PLATFORM_LOG, f"dpapi_migrate:{target.name}", exc, level=logging.WARNING)
    return parsed


_QUNS_CACHE_TTL_SEC = 0.30
_QUNS_CACHE_LOCK = threading.Lock()
_QUNS_CACHE: tuple[float, int] = (-10.0, 0)


def query_user_notification_state(*, force: bool = False) -> int:
    """Return Win32 SHQueryUserNotificationState value (2=BUSY, 3=D3D_FULLSCREEN, 4=PRESENTATION, 5=ACCEPTS) with 300ms throttle."""
    global _QUNS_CACHE
    if _shell32 is None or ctypes is None or not hasattr(_shell32, "SHQueryUserNotificationState"):
        return 0
    now_m = time.monotonic()
    if not force:
        with _QUNS_CACHE_LOCK:
            last_at, last_val = _QUNS_CACHE
            if (now_m - last_at) < _QUNS_CACHE_TTL_SEC:
                return last_val
    try:
        state = ctypes.c_int(0)
        hr = int(_shell32.SHQueryUserNotificationState(ctypes.byref(state)))
        val = int(state.value) if hr == 0 else 0
    except Exception as exc:
        log_exception_rate_limited(_PLATFORM_LOG, "quns", exc)
        val = 0
    with _QUNS_CACHE_LOCK:
        _QUNS_CACHE = (now_m, val)
    return val


def get_window_class_name(hwnd: int) -> str:
    if _user32 is None or not hwnd or ctypes is None:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(128)
        n = int(_user32.GetClassNameW(hwnd, buf, 128))
        return buf.value if n > 0 else ""
    except Exception as exc:
        log_exception_rate_limited(_PLATFORM_LOG, "win_class", exc)
        return ""


def get_monitor_info_for_window(hwnd: int) -> tuple[tuple[int, int, int, int], str, Any] | None:
    """Return ((x, y, w, h), device_name, hmon) for the monitor hosting hwnd."""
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
        if w <= 0 or h <= 0:
            return None
        return ((int(r.left), int(r.top), w, h), str(mi.szDevice or ""), hmon)
    except Exception as exc:
        log_exception_rate_limited(_PLATFORM_LOG, "monitor_info", exc)
        return None


def get_monitor_rect_for_window(hwnd: int) -> tuple[int, int, int, int] | None:
    """Return physical (x, y, w, h) of the monitor hosting hwnd via MonitorFromWindow + GetMonitorInfoW."""
    info = get_monitor_info_for_window(hwnd)
    return info[0] if info is not None else None


def get_window_dpi_scale(hwnd: int, fallback_dpr: float = 1.0) -> float:
    """Return DPI scale factor for hwnd preferring per-monitor GetDpiForMonitor over GetDpiForWindow."""
    fb = max(1.0, min(4.0, float(fallback_dpr or 1.0)))
    if not hwnd:
        return fb
    if _get_dpi_for_monitor is not None and _user32 is not None and ctypes is not None and wintypes is not None:
        try:
            hmon = _user32.MonitorFromWindow(hwnd, 2)
            if hmon:
                dx = wintypes.UINT(0)
                dy = wintypes.UINT(0)
                hr = int(_get_dpi_for_monitor(hmon, _MDT_EFFECTIVE_DPI, ctypes.byref(dx), ctypes.byref(dy)))
                if hr == 0 and int(dx.value) >= 96:
                    return max(1.0, min(4.0, int(dx.value) / 96.0))
        except Exception as exc:
            log_exception_rate_limited(_PLATFORM_LOG, "dpi_for_monitor", exc)
    if _get_dpi_for_window is not None:
        try:
            dpi = int(_get_dpi_for_window(hwnd))
            if dpi >= 96:
                return max(1.0, min(4.0, dpi / 96.0))
        except Exception as exc:
            log_exception_rate_limited(_PLATFORM_LOG, "dpi_for_window", exc)
    return fb


def _is_shell_or_wallpaper_window(class_name: str, proc_name: str) -> bool:
    cls = str(class_name or "")
    cls_low = cls.lower()
    if cls in _FULLSCREEN_IGNORE_CLASSES:
        return True
    if cls_low and ("wallpaper" in cls_low or "lively" in cls_low or "rainmeter" in cls_low):
        return True
    pname = str(proc_name or "").strip().lower().removesuffix(".exe")
    return bool(pname and pname in _FULLSCREEN_IGNORE_PROCESSES)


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
    proc_name: str | None = None,
) -> bool:
    """Detect fullscreen games, videos, or presentation mode while ignoring desktop shell, wallpaper hosts & own windows."""
    if not fg_hwnd:
        return False
    if own_hwnd and int(fg_hwnd) == int(own_hwnd):
        return False
    if own_pid and fg_pid and int(fg_pid) == int(own_pid):
        return False
    cls = get_window_class_name(fg_hwnd) if class_name is None else str(class_name)
    pname = (
        proc_name.strip().lower().removesuffix(".exe")
        if proc_name is not None
        else (get_process_name_for_pid(int(fg_pid)) if fg_pid else "")
    )
    ignored_shell = _is_shell_or_wallpaper_window(cls, pname)
    qstate = query_user_notification_state() if notification_state is None else int(notification_state)
    if qstate in (3, 4):
        return True
    if ignored_shell:
        return False
    if qstate == 2:
        return True
    if fg_rect is not None and len(fg_rect) == 4:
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

ALLOWED_KEY_POLL_PROCESSES: tuple[str, ...] = tuple(
    str(p).strip().lower().removesuffix(".exe")
    for p in (SHARED_RULES.get("allowedProcesses") or ("antigravity", "code", "code - insiders", "cursor", "electron"))
    if str(p).strip()
)

_TERMINAL_PROCESS_NAMES: frozenset[str] = frozenset(
    str(p).strip().lower().removesuffix(".exe")
    for p in (
        SHARED_RULES.get("deniedProcesses")
        or (
            "windowsterminal", "wt", "pwsh", "powershell", "cmd", "conhost",
            "mintty", "alacritty", "wezterm", "wezterm-gui", "kitty", "iterm",
            "iterm2", "hyper", "git-bash", "bash", "zsh", "wsl", "wslhost",
            "ssh", "pinentry", "putty", "mobaxterm",
        )
    )
    if str(p).strip()
)

_ELECTRON_TITLE_RE = re.compile(
    str(SHARED_RULES.get("electronTitlePattern") or r"(?:^|\s[-–—|]\s)Antigravity$"),
    re.IGNORECASE,
)

_ELECTRON_EXE_RE = re.compile(
    str(SHARED_RULES.get("electronExePattern") or r"[\\/]antigravity[\\/]"),
    re.IGNORECASE,
)

_SENSITIVE_OR_TERMINAL_TITLE_RE = re.compile(
    str(
        SHARED_RULES.get("sensitiveTitlePattern")
        or (
            r"(?:password|passphrase|pin[\s_-]?entry|sign[\s-]?in|log[\s-]?in|oauth|2fa|totp|"
            r"credential|keychain|bitwarden|1password|keepass|lastpass|\.env\b|secret|private[\s_-]?key|"
            r"id_rsa|\bgpg\b|\bsudo\b|npm[\s_-]?login|\bssh\b|\bterminal\b|\bbash\b|\bzsh\b|\bwsl\b|"
            r"\bpowershell\b|\bpwsh\b|cmd\.exe|command\s+prompt|git\s+bash)"
        )
    ),
    re.IGNORECASE,
)


def _matches_electron_antigravity(fg_title: str, exe_path: str = "") -> bool:
    """Strictly match generic electron hosts using anchored Antigravity title/exe patterns from sharedRules."""
    title = str(fg_title or "").strip()
    if title and _ELECTRON_TITLE_RE.search(title):
        return True
    ep = str(exe_path or "").strip()
    return bool(ep and _ELECTRON_EXE_RE.search(ep))


def is_sensitive_or_terminal_window(proc_name: str, fg_title: str) -> bool:
    """Return True for terminal/shell/SSH/sudo/password-entry windows excluded from key capture (S3)."""
    pname = str(proc_name or "").strip().lower().removesuffix(".exe")
    if pname and pname in _TERMINAL_PROCESS_NAMES:
        return True
    title = str(fg_title or "")
    return bool(title and _SENSITIVE_OR_TERMINAL_TITLE_RE.search(title))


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
    """Allow key polling strictly inside allowlisted IDE processes and outside terminals/password prompts."""
    if own_pid is not None and fg_pid and int(fg_pid) == int(own_pid):
        return True
    if not fg_hwnd or not fg_pid:
        return False
    pname = (
        proc_name.strip().lower().removesuffix(".exe")
        if proc_name is not None
        else get_process_name_for_pid(int(fg_pid))
    )
    if is_sensitive_or_terminal_window(pname, fg_title):
        return False
    if pname not in ALLOWED_KEY_POLL_PROCESSES:
        return False
    if pname == "electron":
        return _matches_electron_antigravity(fg_title)
    return True


_WH_KEYBOARD_LL = 13
_WM_QUIT = 0x0012
_WM_KEYDOWN = 0x0100
_WM_KEYUP = 0x0101
_WM_SYSKEYDOWN = 0x0104
_WM_SYSKEYUP = 0x0105
_LLKHF_EXTENDED = 0x01


def _build_vk_to_code_map() -> dict[int, str]:
    from pet_core import EXTENDED_KEYS

    mapping: dict[int, str] = {}
    for entry in EXTENDED_KEYS:
        vk = get_key_poll_vk(entry["code"], int(entry["vk"]))
        mapping[int(vk)] = str(entry["code"])
    return mapping


def _resolve_hook_vk(vk_code: int, scan_code: int, flags: int) -> int:
    if vk_code == 0x10:
        return 0xA1 if scan_code == 0x36 else 0xA0
    if vk_code == 0x11:
        return 0xA3 if (flags & _LLKHF_EXTENDED) else 0xA2
    if vk_code == 0x12:
        return 0xA5 if (flags & _LLKHF_EXTENDED) else 0xA4
    return vk_code


class Win32LowLevelKeyListener:
    """Event-driven WH_KEYBOARD_LL listener on a dedicated daemon thread (0 polling syscalls)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._pressed: set[str] = set()
        self._capture_allowed = False
        self._vk_to_code: dict[int, str] = _build_vk_to_code_map()
        self._thread: threading.Thread | None = None
        self._thread_id = 0
        self._hook_handle: Any = None
        self._callback_ref: Any = None
        self._ready = threading.Event()
        self._stop_requested = False
        self._failed = False
        self._atexit_registered = False

    @property
    def is_active(self) -> bool:
        return bool(self._hook_handle) and self._thread is not None and self._thread.is_alive() and not self._stop_requested

    def start(self) -> bool:
        if (
            sys.platform != "win32"
            or _user32 is None
            or _kernel32 is None
            or _HOOKPROC is None
            or not hasattr(_user32, "SetWindowsHookExW")
            or os.environ.get("GCP_DISABLE_WH_KEYBOARD_LL", "").strip() == "1"
        ):
            return False
        if self.is_active:
            return True
        if self._failed:
            return False
        self._stop_requested = False
        self._ready.clear()
        self._thread = threading.Thread(target=self._run_loop, daemon=True, name="gcp-ll-keyhook")
        self._thread.start()
        self._ready.wait(timeout=0.6)
        if self.is_active:
            if not self._atexit_registered:
                atexit.register(self.stop)
                self._atexit_registered = True
            return True
        return False

    def set_capture_allowed(self, allowed: bool) -> None:
        target = bool(allowed)
        with self._lock:
            self._capture_allowed = target
            if not target:
                self._pressed.clear()

    def get_pressed_codes(self) -> set[str]:
        with self._lock:
            return set(self._pressed) if self._capture_allowed else set()

    def stop(self) -> None:
        self._stop_requested = True
        with self._lock:
            self._capture_allowed = False
            self._pressed.clear()
        tid = self._thread_id
        if tid and _user32 is not None and hasattr(_user32, "PostThreadMessageW"):
            try:
                _user32.PostThreadMessageW(tid, _WM_QUIT, 0, 0)
            except Exception as exc:
                log_exception_rate_limited(_PLATFORM_LOG, "keyhook_post_quit", exc)
        thr = self._thread
        if thr is not None and thr.is_alive() and thr is not threading.current_thread():
            thr.join(timeout=0.6)
        self._thread = None
        self._thread_id = 0

    def _run_loop(self) -> None:
        assert _user32 is not None and _kernel32 is not None and _HOOKPROC is not None and ctypes is not None and wintypes is not None
        self._thread_id = int(_kernel32.GetCurrentThreadId()) if hasattr(_kernel32, "GetCurrentThreadId") else 0
        # Ensure thread message queue exists before signalling ready.
        msg = wintypes.MSG()
        if hasattr(_user32, "PeekMessageW"):
            _user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 0)

        def _proc(n_code: int, w_param: int, l_param: int) -> int:
            if n_code >= 0 and l_param and self._capture_allowed:
                try:
                    kb = ctypes.cast(l_param, ctypes.POINTER(_KBDLLHOOKSTRUCT)).contents
                    vk = _resolve_hook_vk(int(kb.vkCode), int(kb.scanCode), int(kb.flags))
                    code = self._vk_to_code.get(vk)
                    if code is not None:
                        if w_param in (_WM_KEYDOWN, _WM_SYSKEYDOWN):
                            with self._lock:
                                if self._capture_allowed:
                                    self._pressed.add(code)
                        elif w_param in (_WM_KEYUP, _WM_SYSKEYUP):
                            with self._lock:
                                self._pressed.discard(code)
                except Exception:
                    pass
            return int(_user32.CallNextHookEx(self._hook_handle, n_code, w_param, l_param))

        self._callback_ref = _HOOKPROC(_proc)
        try:
            hmod = _kernel32.GetModuleHandleW(None) if hasattr(_kernel32, "GetModuleHandleW") else None
            hook = _user32.SetWindowsHookExW(_WH_KEYBOARD_LL, self._callback_ref, hmod, 0)
            if not hook and hmod is not None:
                hook = _user32.SetWindowsHookExW(_WH_KEYBOARD_LL, self._callback_ref, None, 0)
            if not hook:
                self._failed = True
                _PLATFORM_LOG.warning("WH_KEYBOARD_LL install failed; falling back to low-rate adaptive polling.")
                return
            self._hook_handle = hook
            self._ready.set()
            while not self._stop_requested:
                ret = int(_user32.GetMessageW(ctypes.byref(msg), None, 0, 0))
                if ret <= 0:
                    break
        except Exception as exc:
            self._failed = True
            log_exception_rate_limited(_PLATFORM_LOG, "keyhook_loop", exc, level=logging.WARNING)
        finally:
            hook = self._hook_handle
            self._hook_handle = None
            self._callback_ref = None
            if hook:
                try:
                    _user32.UnhookWindowsHookEx(hook)
                except Exception as exc:
                    log_exception_rate_limited(_PLATFORM_LOG, "keyhook_unhook", exc)
            self._ready.set()

def is_antigravity_process_window(
    fg_hwnd: int,
    fg_title: str,
    fg_pid: int,
    *,
    proc_name: str | None = None,
) -> bool:
    """Identify Antigravity by executable name (only checking title when generic electron host)."""
    if not fg_hwnd or not fg_pid:
        return False
    pname = (
        proc_name.strip().lower().removesuffix(".exe")
        if proc_name is not None
        else get_process_name_for_pid(int(fg_pid))
    )
    if pname == "antigravity":
        return True
    if pname == "electron":
        return _matches_electron_antigravity(fg_title)
    return False


def get_ui_font_family() -> str:
    """Return cross-platform preferred UI sans-serif family for Qt widgets/QSS."""
    if sys.platform == "win32":
        return "Microsoft YaHei UI"
    if sys.platform == "darwin":
        return "PingFang SC"
    return "Noto Sans CJK SC"


def get_battery_power_saver_active() -> bool:
    """Return True on Windows when Battery Saver is enabled or battery is <= 25% unplugged."""
    if sys.platform != "win32" or ctypes is None or wintypes is None or _kernel32 is None:
        return False
    try:
        class _SYSTEM_POWER_STATUS(ctypes.Structure):
            _fields_ = [
                ("ACLineStatus", wintypes.BYTE),
                ("BatteryFlag", wintypes.BYTE),
                ("BatteryLifePercent", wintypes.BYTE),
                ("SystemStatusFlag", wintypes.BYTE),
                ("BatteryLifeTime", wintypes.DWORD),
                ("BatteryFullLifeTime", wintypes.DWORD),
            ]

        fn = getattr(_kernel32, "GetSystemPowerStatus", None)
        if fn is None:
            return False
        st = _SYSTEM_POWER_STATUS()
        if not fn(ctypes.byref(st)):
            return False
        if int(st.SystemStatusFlag) == 1:
            return True
        if int(st.ACLineStatus) == 0 and int(st.BatteryLifePercent) <= 25 and int(st.BatteryLifePercent) != 255:
            return True
        return False
    except Exception:
        return False


def is_safe_loopback_http_url(url: str) -> bool:
    """Strictly validate plain HTTP loopback URL without userinfo tricks (blocks 127.0.0.1@evil)."""
    raw = str(url or "").strip()
    if not raw:
        return False
    try:
        parsed = urlparse(raw)
        if parsed.scheme != "http":
            return False
        if parsed.username is not None or parsed.password is not None:
            return False
        if parsed.hostname != "127.0.0.1":
            return False
        port = parsed.port
        return port is not None and 1 <= int(port) <= 65535
    except (TypeError, ValueError):
        return False


def _is_pid_alive(pid: int) -> bool:
    """Return True if process id appears alive without sending signals."""
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return False
    if sys.platform == "win32" and _kernel32 is not None:
        # PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, WAIT_TIMEOUT = 258
        handle = _kernel32.OpenProcess(0x1000 | 0x00100000, False, int(pid))
        if not handle:
            # Fallback to query-only handle if SYNCHRONIZE is denied by ACLs.
            handle = _kernel32.OpenProcess(0x1000, False, int(pid))
            if not handle:
                return False
            try:
                return True
            finally:
                _kernel32.CloseHandle(handle)
        try:
            return int(_kernel32.WaitForSingleObject(handle, 0)) == 258
        finally:
            _kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except PermissionError:
        return True
    except OSError:
        return False


def _loopback_origin(url: str) -> tuple[str, str, int] | None:
    if not is_safe_loopback_http_url(url):
        return None
    p = urlparse(url)
    return (p.scheme, str(p.hostname), int(p.port))  # type: ignore[arg-type]


def _read_sidecar_auth_discovery(
    data_dir: Path | str | None = None,
    *,
    max_age_ms: int = 7 * 24 * 3600 * 1000,
) -> dict[str, Any] | None:
    """Safely load sidecar-auth.json written by server.mjs, rejecting corrupt/stale/invalid entries."""
    base_dir = Path(data_dir) if data_dir is not None else default_plugin_data_dir()
    auth_p = base_dir / "sidecar-auth.json"
    if not auth_p.exists():
        return None
    data = read_secret_json_secure(auth_p, migrate=False)
    if not data:
        return None

    now_ms = time.time() * 1000.0
    expires_at = data.get("expiresAt")
    if isinstance(expires_at, (int, float)) and not isinstance(expires_at, bool):
        if not math.isfinite(float(expires_at)) or float(expires_at) <= now_ms:
            return None

    updated_at = data.get("updatedAt")
    has_fresh_ts = False
    if updated_at is not None:
        if not isinstance(updated_at, (int, float)) or isinstance(updated_at, bool):
            return None
        upd = float(updated_at)
        if not math.isfinite(upd) or upd <= 0.0 or upd > now_ms + 60_000.0:
            return None
        if (now_ms - upd) > float(max_age_ms):
            return None
        has_fresh_ts = True

    pid_raw = data.get("pid")
    if pid_raw is not None:
        if not isinstance(pid_raw, int) or isinstance(pid_raw, bool) or pid_raw <= 0:
            return None
        if not _is_pid_alive(pid_raw):
            return None
    elif not has_fresh_ts:
        return None

    api_base = str(data.get("apiBase") or "").strip().rstrip("/")
    if api_base:
        if not is_safe_loopback_http_url(api_base):
            return None
    else:
        port_raw = data.get("port")
        if isinstance(port_raw, int) and not isinstance(port_raw, bool) and 1 <= port_raw <= 65535:
            api_base = f"http://127.0.0.1:{port_raw}"
        else:
            return None

    tok = str(data.get("token") or "").strip()
    return {
        "apiBase": api_base,
        "token": tok,
        "pid": pid_raw if isinstance(pid_raw, int) else 0,
        "updatedAt": int(updated_at) if has_fresh_ts else 0,
    }


def discover_sidecar_api_base(
    data_dir: Path | str | None = None,
    explicit_url: str | None = None,
) -> str:
    """Discover local sidecar base URL safely from explicit override, env, sidecar-auth.json, or overlay-status.json."""
    if explicit_url is not None and str(explicit_url).strip():
        cand = str(explicit_url).strip().rstrip("/")
        if is_safe_loopback_http_url(cand):
            return cand
        return "http://127.0.0.1:47121"
    env_port = os.environ.get("ANTIGRAVITY_SIDECAR_WEB_PORT", "").strip()
    if env_port.isdigit():
        port_n = int(env_port)
        if 1 <= port_n <= 65535:
            return f"http://127.0.0.1:{port_n}"
    base_dir = Path(data_dir) if data_dir is not None else default_plugin_data_dir()
    disc = _read_sidecar_auth_discovery(base_dir)
    if disc is not None:
        return str(disc["apiBase"])
    try:
        st_p = base_dir / "overlay-status.json"
        if st_p.exists():
            st = json.loads(st_p.read_text(encoding="utf-8"))
            if isinstance(st, dict):
                base = str(st.get("apiBase") or "").strip().rstrip("/")
                if is_safe_loopback_http_url(base):
                    return base
                sp = st.get("sidecarPort")
                if isinstance(sp, int) and not isinstance(sp, bool) and 1 <= sp <= 65535:
                    return f"http://127.0.0.1:{sp}"
    except Exception as exc:
        log_exception_rate_limited(_PLATFORM_LOG, "discover_overlay_status", exc)
    return "http://127.0.0.1:47121"


def build_sidecar_auth_headers(
    *,
    json_content: bool = True,
    data_dir: Path | str | None = None,
    target_url: str | None = None,
) -> dict[str, str]:
    """Build local Sidecar HTTP headers using env token or origin-matched sidecar-auth.json fallback."""
    hdrs: dict[str, str] = {}
    if json_content:
        hdrs["Content-Type"] = "application/json"
    tok = os.environ.get("ANTIGRAVITY_SIDECAR_UI_TOKEN", "").strip()
    if tok:
        hdrs["X-Sidecar-Token"] = tok
        return hdrs
    disc = _read_sidecar_auth_discovery(data_dir)
    if disc is not None and disc.get("token"):
        if target_url is not None:
            want = _loopback_origin(target_url)
            have = _loopback_origin(str(disc["apiBase"]))
            if want is None or have is None or want != have:
                return hdrs
        hdrs["X-Sidecar-Token"] = str(disc["token"])
    return hdrs


def acquire_single_instance_lock(lock_path: Path) -> Any | None:
    """Acquire non-blocking cross-platform lock file handle (returns None if already held)."""
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    fh = open(lock_path, "a+b")
    try:
        if sys.platform == "win32":
            import msvcrt

            fh.seek(0)
            if lock_path.stat().st_size == 0:
                fh.write(b"1")
                fh.flush()
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fh
    except OSError:
        try:
            fh.close()
        except OSError:
            pass
        return None


def release_single_instance_lock(lock_handle: Any | None, pid_file: Path | None = None) -> None:
    """Release lock handle and remove pid_file if it still belongs to the current process."""
    if pid_file is not None and pid_file.exists():
        try:
            if int(pid_file.read_text(encoding="utf-8").strip()) == os.getpid():
                pid_file.unlink()
        except (OSError, ValueError):
            pass
    if lock_handle is None:
        return
    try:
        if sys.platform == "win32":
            import msvcrt

            lock_handle.seek(0)
            msvcrt.locking(lock_handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            fcntl.flock(lock_handle.fileno(), fcntl.LOCK_UN)
    except OSError:
        pass
    finally:
        try:
            lock_handle.close()
        except OSError:
            pass


def _get_process_creation_time_ms(handle: Any) -> float | None:
    if sys.platform != "win32" or _kernel32 is None or ctypes is None or not hasattr(_kernel32, "GetProcessTimes"):
        return None
    try:
        creation, exit_t, kernel_t, user_t = _FILETIME(), _FILETIME(), _FILETIME(), _FILETIME()
        if not _kernel32.GetProcessTimes(handle, ctypes.byref(creation), ctypes.byref(exit_t), ctypes.byref(kernel_t), ctypes.byref(user_t)):
            return None
        ft_int = (int(creation.dwHighDateTime) << 32) | int(creation.dwLowDateTime)
        # Convert Windows 100ns ticks since 1601-01-01 to Unix epoch ms.
        return (ft_int - 116444736000000000) / 10000.0
    except Exception as exc:
        log_exception_rate_limited(_PLATFORM_LOG, "get_proc_times", exc)
        return None


def _parse_pid_file(pid_file: Path) -> tuple[int, float | None]:
    raw = pid_file.read_text(encoding="utf-8").strip()
    if not raw:
        return 0, None
    if raw.startswith("{"):
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            pid = int(parsed.get("pid") or 0)
            cms = float(parsed["createdAtMs"]) if parsed.get("createdAtMs") is not None else None
            return pid, cms
    return int(raw), None


def is_verified_pet_process(
    pid: int,
    *,
    exe_path: str = "",
    hwnd_titles: Sequence[str] = (),
    proc_created_ms: float | None = None,
    expected_created_ms: float | None = None,
    pid_file_mtime_ms: float | None = None,
) -> bool:
    """Verify PID belongs to a Gemini Cat python/pythonw pet process before termination (S9)."""
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0 or pid == os.getpid():
        return False
    stem = Path(exe_path).stem.lower() if exe_path else ""
    if not stem or not (stem == "python" or stem == "pythonw" or stem.startswith("python3")):
        return False
    if "Gemini Cat Desktop Pet" not in hwnd_titles:
        return False
    if expected_created_ms is not None and proc_created_ms is not None:
        if abs(float(proc_created_ms) - float(expected_created_ms)) > 5000.0:
            return False
    elif pid_file_mtime_ms is not None and proc_created_ms is not None:
        # Reject PID reused after the pid file was written (>10s clock-skew tolerance).
        if float(proc_created_ms) > float(pid_file_mtime_ms) + 10_000.0:
            return False
    return True


def resolve_verified_pythonw_executable(python_exe: str | Path | None = None) -> Path | None:
    """Resolve explicit sibling pythonw.exe without searching PATH or trusting temp/cwd hijack dirs (S10)."""
    base_exe = Path(python_exe if python_exe is not None else sys.executable)
    if not base_exe.is_absolute():
        return None
    try:
        resolved_exe = base_exe.resolve(strict=True)
    except OSError:
        return None
    tmp_dirs = {Path(tempfile.gettempdir()).resolve()}
    for env_k in ("TMP", "TEMP"):
        v = os.environ.get(env_k, "").strip()
        if v:
            try:
                tmp_dirs.add(Path(v).resolve())
            except OSError:
                pass
    try:
        cwd_res = Path.cwd().resolve()
    except OSError:
        cwd_res = None
    exe_norm = str(resolved_exe).lower() if os.name == "nt" else str(resolved_exe)
    for tdir in tmp_dirs:
        t_norm = str(tdir).lower() if os.name == "nt" else str(tdir)
        sep = os.sep
        if exe_norm == t_norm or exe_norm.startswith(t_norm if t_norm.endswith(sep) else t_norm + sep):
            return None
    if cwd_res is not None:
        c_norm = str(cwd_res).lower() if os.name == "nt" else str(cwd_res)
        if resolved_exe.parent == cwd_res or exe_norm.startswith(c_norm if c_norm.endswith(os.sep) else c_norm + os.sep):
            # Allow only if clearly inside a standard venv directory inside cwd.
            if not any(part.lower() in (".venv", "venv") for part in resolved_exe.parts):
                return None
    if resolved_exe.stem.lower() == "pythonw":
        candidate = resolved_exe
    else:
        sibling = resolved_exe.parent / ("pythonw.exe" if os.name == "nt" else "pythonw")
        candidate = sibling
    if not candidate.is_file():
        return None
    return candidate.resolve()


def build_windows_autostart_command(script_path: Path | str, python_exe: str | Path | None = None) -> str | None:
    """Build properly quoted Windows Run autostart command using verified pythonw.exe (S10)."""
    pyw = resolve_verified_pythonw_executable(python_exe)
    script = Path(script_path)
    if pyw is None or not script.is_absolute() or not script.is_file():
        return None
    resolved_script = script.resolve()
    return f'"{pyw}" "{resolved_script}"'


def ensure_single_instance_pet(pid_file: Path) -> None:
    """Gracefully close an earlier verified Gemini Cat Desktop Pet instance with lock protection."""
    pid_file.parent.mkdir(parents=True, exist_ok=True)
    lock_path = pid_file.with_suffix(".lock")
    lock_fh = acquire_single_instance_lock(lock_path)
    try:
        my_pid = os.getpid()
        if pid_file.exists():
            try:
                old_pid, expected_created_ms = _parse_pid_file(pid_file)
                pid_mtime_ms = pid_file.stat().st_mtime * 1000.0
            except Exception as exc:
                log_exception_rate_limited(_PLATFORM_LOG, "parse_pid_file", exc)
                old_pid, expected_created_ms, pid_mtime_ms = 0, None, None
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
                                exe_val = buf.value if _kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)) else ""
                                live_titles = [
                                    get_window_title(h)
                                    for h in pet_hwnds
                                    if _user32.IsWindow(h)
                                ]
                                created_ms = _get_process_creation_time_ms(handle)
                                if is_verified_pet_process(
                                    old_pid,
                                    exe_path=exe_val,
                                    hwnd_titles=live_titles,
                                    proc_created_ms=created_ms,
                                    expected_created_ms=expected_created_ms,
                                    pid_file_mtime_ms=pid_mtime_ms,
                                ):
                                    _kernel32.TerminateProcess(handle, 0)
                                    time.sleep(0.1)
                                else:
                                    _PLATFORM_LOG.warning("Refused terminating unverified PID %s (exe=%s).", old_pid, exe_val)
                        finally:
                            _kernel32.CloseHandle(handle)
        pid_file.write_text(str(my_pid), encoding="utf-8")
    finally:
        release_single_instance_lock(lock_fh)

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

def with_file_lock(
    target_path: Path | str,
    fn: Callable[[], Any],
    *,
    timeout_ms: int = 1800,
    stale_ms: int = 15000,
    retry_delay_ms: int = 12,
) -> Any:
    """Execute fn under an exclusive `.lock` file matching sidecar/atomicFs.mjs withFileLockSync."""
    target = Path(target_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    lock_path = Path(f"{target}.lock")
    deadline = time.monotonic() + max(0.1, float(timeout_ms) / 1000.0)
    token = f"{os.getpid()}:{int(time.time() * 1000)}:{secrets.token_hex(3)}"
    acquired = False

    while not acquired:
        try:
            fd = os.open(str(lock_path), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            try:
                os.write(fd, token.encode("utf-8"))
            finally:
                os.close(fd)
            acquired = True
        except FileExistsError:
            try:
                st = lock_path.stat()
                raw = lock_path.read_text(encoding="utf-8").strip()
                owner_part = raw.split(":", 1)[0]
                owner_pid = int(owner_part) if owner_part.isdigit() else 0
                age_ms = (time.time() - st.st_mtime) * 1000.0
                owner_dead = owner_pid > 0 and not _is_pid_alive(owner_pid)
                if owner_dead or age_ms > float(stale_ms):
                    try:
                        if lock_path.read_text(encoding="utf-8").strip() == raw:
                            lock_path.unlink(missing_ok=True)
                    except OSError:
                        pass
                    continue
            except OSError:
                pass
            if time.monotonic() >= deadline:
                raise TimeoutError(f"ELOCKTIMEOUT: Timed out acquiring file lock: {lock_path}")
            time.sleep(max(0.002, float(retry_delay_ms) / 1000.0))

    try:
        return fn()
    finally:
        try:
            if lock_path.exists() and lock_path.read_text(encoding="utf-8").strip() == token:
                lock_path.unlink(missing_ok=True)
        except OSError:
            pass


def physical_rect_to_logical(
    rect: tuple[int, int, int, int] | None,
    dpr: float = 1.0,
    *,
    monitor_phys_rect: tuple[int, int, int, int] | None = None,
    monitor_logical_origin: tuple[int, int] | None = None,
) -> tuple[int, int, int, int] | None:
    """Convert Win32 physical rect (x, y, w, h) into Qt logical coordinates (mixed-DPI monitor-relative)."""
    if rect is None:
        return None
    scale = max(1.0, float(dpr or 1.0))
    if monitor_phys_rect is not None and monitor_logical_origin is not None:
        mx, my = int(monitor_phys_rect[0]), int(monitor_phys_rect[1])
        lx, ly = int(monitor_logical_origin[0]), int(monitor_logical_origin[1])
        return (
            round(lx + (rect[0] - mx) / scale),
            round(ly + (rect[1] - my) / scale),
            max(1, round(rect[2] / scale)),
            max(1, round(rect[3] / scale)),
        )
    if abs(scale - 1.0) < 1e-3:
        return rect
    return (
        round(rect[0] / scale),
        round(rect[1] / scale),
        max(1, round(rect[2] / scale)),
        max(1, round(rect[3] / scale)),
    )


def map_physical_rect_to_qt_logical(
    rect: tuple[int, int, int, int] | None,
    fg_hwnd: int,
    screens: Sequence[Any] = (),
    fallback_screen: Any = None,
    *,
    monitor_info: tuple[tuple[int, int, int, int], str, Any] | None = None,
    dpi_scale: float | None = None,
) -> tuple[int, int, int, int] | None:
    """Map a Win32 physical window rect onto the right mixed-DPI Qt logical monitor (T4)."""
    if rect is None:
        return None
    info = get_monitor_info_for_window(fg_hwnd) if monitor_info is None else monitor_info
    chosen = None
    if info is not None and screens:
        m_phys, dev_name, _hmon = info
        dev_low = dev_name.strip().lower()
        if dev_low:
            chosen = next((s for s in screens if str(s.name() or "").strip().lower() == dev_low), None)
        if chosen is None:
            cx, cy = rect[0] + rect[2] * 0.5, rect[1] + rect[3] * 0.5
            for s in screens:
                g = s.geometry()
                s_dpr = max(1.0, float(s.devicePixelRatio() or 1.0))
                if abs(g.width() * s_dpr - m_phys[2]) <= 4 and abs(g.height() * s_dpr - m_phys[3]) <= 4:
                    if g.x() <= cx <= g.x() + g.width() * s_dpr and g.y() <= cy <= g.y() + g.height() * s_dpr:
                        chosen = s
                        break
    if chosen is None:
        chosen = fallback_screen or (screens[0] if screens else None)
    fb_dpr = float(chosen.devicePixelRatio()) if chosen is not None else 1.0
    scale = get_window_dpi_scale(fg_hwnd, fallback_dpr=fb_dpr) if dpi_scale is None else max(1.0, float(dpi_scale))
    if info is not None and chosen is not None:
        geo = chosen.geometry()
        return physical_rect_to_logical(
            rect,
            scale,
            monitor_phys_rect=info[0],
            monitor_logical_origin=(int(geo.x()), int(geo.y())),
        )
    return physical_rect_to_logical(rect, scale)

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
    """Load rig manifest preferring sibling pure JSON SSOT over JS brace-counting fallback (A4/A5)."""
    path = Path(manifest_path)
    json_candidate = path if path.suffix.lower() == ".json" else path.with_suffix(".json")
    if json_candidate.is_file():
        try:
            parsed = json.loads(json_candidate.read_text(encoding="utf-8"))
            if isinstance(parsed, dict):
                return parsed
        except Exception as exc:
            log_exception_rate_limited(_PLATFORM_LOG, f"rig_json:{json_candidate.name}", exc, level=logging.WARNING)
    raw = path.read_text(encoding="utf-8")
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
    valid = [c for c in pressed_codes if c in DESK_KEY_BY_CODE_104 or c in DESK_KEY_BY_CODE or c in KEY_BY_CODE]
    if not valid:
        return "等待按键"
    ordered = sorted(valid, key=lambda c: (COMBO_PRIORITY.get(c, 99), c))
    labels: list[str] = []
    for c in ordered:
        if c == "NumpadEnter":
            labels.append("Num↵")
        else:
            meta = DESK_KEY_BY_CODE_104.get(c) or DESK_KEY_BY_CODE.get(c) or KEY_BY_CODE[c]
            labels.append(str(meta["label"]))
    return " + ".join(labels)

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
    """Summarize today's completed meaningful tasks and highlights for the goodnight farewell card."""
    summary: dict[str, Any] = {
        "task_count": 0,
        "total_tokens": 0,
        "total_cost_usd": 0.0,
        "longest_focus_ms": 0,
        "max_duration_ms": 0,
        "errors_fixed": 0,
        "peak_cpm": 0,
    }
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
    today_items: list[tuple[float, dict[str, Any]]] = []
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
        today_items.append((ms, item))

        if not _is_meaningful_event(item):
            continue

        summary["task_count"] += 1
        summary["total_tokens"] += compute_event_total_tokens(item)
        try:
            summary["total_cost_usd"] += max(0.0, float(item.get("totalCostUsd") or 0.0))
        except (TypeError, ValueError):
            pass
        try:
            dur = max(0, int(float(item.get("durationMs") or 0)))
        except (TypeError, ValueError):
            dur = 0
        if dur > summary["max_duration_ms"]:
            summary["max_duration_ms"] = dur
            summary["longest_focus_ms"] = dur

    today_items.sort(key=lambda pair: pair[0])
    saw_err = False
    for _ms, item in today_items:
        if is_error_task_event(item):
            saw_err = True
        elif saw_err and _is_meaningful_event(item):
            summary["errors_fixed"] += 1
            saw_err = False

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
        getattr(sim, "extended_pressed_codes", None)
        or getattr(sim, "pressed_codes", None)
        or getattr(sim, "key_press_anim", None)
    ):
        return 20
    idle_sec = max(0.0, float(getattr(sim, "t", 0.0)) - float(getattr(sim, "last_activity_at", 0.0)))
    if idle_sec < 3.0:
        return 20
    if focus_mode or idle_sec > 25.0:
        return 120
    return 60


_FALLBACK_COMPANION_RANKS: tuple[dict[str, Any], ...] = (
    {"rank": 1, "min_score": 0, "badge": "✦", "zh": "星尘初遇", "en": "Stardust Sprout", "accent": "#60a5fa"},
    {"rank": 2, "min_score": 150_000, "badge": "✧", "zh": "星辉共振", "en": "Starlight Sync", "accent": "#818cf8"},
    {"rank": 3, "min_score": 600_000, "badge": "★", "zh": "极光协奏", "en": "Aurora Ensemble", "accent": "#a855f7"},
    {"rank": 4, "min_score": 2_000_000, "badge": "❖", "zh": "银河星咏", "en": "Galaxy Chanter", "accent": "#ec4899"},
    {"rank": 5, "min_score": 8_000_000, "badge": "♕", "zh": "苍穹星神", "en": "Celestial Sovereign", "accent": "#f59e0b"},
)


def _load_companion_ranks_cfg() -> tuple[int, int, tuple[dict[str, Any], ...]]:
    raw = SHARED_RULES.get("companionRanks")
    if isinstance(raw, dict):
        tok_w = max(0, int(raw.get("tokenWeight") if raw.get("tokenWeight") is not None else 1))
        key_w = max(0, int(raw.get("keystrokeWeight") if raw.get("keystrokeWeight") is not None else 40))
        tiers_raw = raw.get("tiers")
        if isinstance(tiers_raw, list) and tiers_raw:
            parsed: list[dict[str, Any]] = []
            for t in tiers_raw:
                if isinstance(t, dict) and "rank" in t:
                    parsed.append({
                        "rank": int(t["rank"]),
                        "min_score": max(0, int(t.get("minScore") if t.get("minScore") is not None else t.get("min_score") or 0)),
                        "badge": str(t.get("badge") or "✦"),
                        "zh": str(t.get("zh") or ""),
                        "en": str(t.get("en") or ""),
                        "accent": str(t.get("accent") or "#60a5fa"),
                    })
            if parsed:
                parsed.sort(key=lambda item: (item["min_score"], item["rank"]))
                return tok_w, key_w, tuple(parsed)
    return 1, 40, _FALLBACK_COMPANION_RANKS


_RANK_TOKEN_WEIGHT, _RANK_KEY_WEIGHT, COMPANION_RANKS = _load_companion_ranks_cfg()


def resolve_companion_rank(lifetime_tokens: int, total_keystrokes: int = 0) -> dict[str, Any]:
    """Zero-penalty positive companion rank progression from lifetime tokens + keystrokes (no decay)."""
    tok = max(0, int(lifetime_tokens or 0))
    keys = max(0, int(total_keystrokes or 0))
    score = tok * _RANK_TOKEN_WEIGHT + keys * _RANK_KEY_WEIGHT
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

_DEFAULT_SCENE_PRIORITY: tuple[str, ...] = (
    "comfort", "turbo_typing", "night", "academic", "turbo_model", "casual",
)
_SCENE_DET_CFG: dict[str, Any] = (
    dict(SHARED_RULES["sceneDetection"]) if isinstance(SHARED_RULES.get("sceneDetection"), dict) else {}
)
_SCENE_PRIORITY: tuple[str, ...] = tuple(
    str(x)
    for x in (
        SHARED_RULES.get("scenePriority")
        or _SCENE_DET_CFG.get("priority")
        or _DEFAULT_SCENE_PRIORITY
    )
    if str(x).strip()
) or _DEFAULT_SCENE_PRIORITY
_ACADEMIC_TITLE_KEYWORDS: tuple[str, ...] = tuple(
    str(k).lower()
    for k in (_SCENE_DET_CFG.get("academicTitleKeywords") or ("arxiv", "scholar", "paper", "thesis", "research"))
)


def detect_scene_persona(
    event: dict[str, Any] | None,
    *,
    keys_per_5s: int = 0,
    local_hour: int = 12,
    idle_sec: float = 0.0,
    fg_title: str = "",
    recent_complete_sec: float | None = None,
) -> str:
    """Classify active scenario persona using sharedRules.json scenePriority & thresholds."""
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

    comfort_win_sec = float(_SCENE_DET_CFG.get("comfortRecentCompleteSec") or 25.0)
    comfort_cost = float(_SCENE_DET_CFG.get("comfortCostUsd") or 0.15)
    comfort_dur = float(_SCENE_DET_CFG.get("comfortDurationMs") or 120_000.0)
    turbo_kps = int(_SCENE_DET_CFG.get("turboKeysPer5s") or 12)
    night_start = int(_SCENE_DET_CFG.get("nightHourStart") if _SCENE_DET_CFG.get("nightHourStart") is not None else 23)
    night_end = int(_SCENE_DET_CFG.get("nightHourEnd") if _SCENE_DET_CFG.get("nightHourEnd") is not None else 5)
    night_idle = float(_SCENE_DET_CFG.get("nightIdleSec") or 28.0)
    acad_tok = int(_SCENE_DET_CFG.get("academicTokens") or 80_000)
    acad_dur = float(_SCENE_DET_CFG.get("academicDurationMs") or 45_000.0)

    comfort_window_ok = True
    if recent_complete_sec is not None:
        try:
            rc = float(recent_complete_sec)
            comfort_window_ok = 0.0 <= rc <= comfort_win_sec
        except (TypeError, ValueError):
            comfort_window_ok = False

    title_lower = (fg_title or "").lower()
    checks: dict[str, tuple[bool, str]] = {
        "comfort": (comfort_window_ok and (cost_usd >= comfort_cost or duration_ms >= comfort_dur), "comfort"),
        "turbo_typing": (kps >= turbo_kps, "turbo"),
        "night": (hour >= night_start or hour < night_end or idle >= night_idle, "night"),
        "academic": (
            bool(_ACADEMIC_MODEL_RE.search(model))
            or tokens >= acad_tok
            or duration_ms >= acad_dur
            or any(tok in title_lower for tok in _ACADEMIC_TITLE_KEYWORDS),
            "academic",
        ),
        "turbo_model": (bool(_TURBO_MODEL_RE.search(model)), "turbo"),
        "casual": (True, "casual"),
    }
    for rule_id in _SCENE_PRIORITY:
        hit = checks.get(rule_id)
        if hit and hit[0]:
            return hit[1]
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

    def __init__(self, data_dir: Path | None = None, sidecar_url: str | None = None) -> None:
        self.data_dir = Path(data_dir) if data_dir is not None else default_plugin_data_dir()
        self._explicit_url = sidecar_url.rstrip("/") if sidecar_url else None
        self.sidecar_url = self._explicit_url or "http://127.0.0.1:47121"
        self._buf_chars: dict[str, int] = {}
        self._buf_keys: dict[str, int] = {}
        self._buf_count = 0
        self._last_flush_at = time.monotonic()
        self._file_lock = threading.Lock()
        self._flush_lock = threading.Lock()
        self._flush_threads: set[threading.Thread] = set()

    def _resolve_api_base(self) -> str:
        return discover_sidecar_api_base(self.data_dir, self._explicit_url)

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
        api_base = self._resolve_api_base()
        try:
            req = urllib.request.Request(
                f"{api_base}/api/typing-stats/delta",
                data=json.dumps(payload).encode("utf-8"),
                headers=build_sidecar_auth_headers(
                    json_content=True,
                    data_dir=self.data_dir,
                    target_url=api_base,
                ),
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=0.25) as resp:
                if 200 <= resp.status < 300:
                    return
        except Exception as exc:
            log_exception_rate_limited(_PLATFORM_LOG, "typing_stats_delta_http", exc)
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
            p = self.data_dir / "typing-stats.json"

            def _do_merge() -> dict[str, Any]:
                today = datetime.now().strftime("%Y-%m-%d")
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

            try:
                return with_file_lock(p, _do_merge)
            except TimeoutError as exc:
                log_exception_rate_limited(_PLATFORM_LOG, "typing_stats_lock_timeout", exc, level=logging.WARNING)
                return self._load_stats_unlocked()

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
        except Exception as exc:
            log_exception_rate_limited(_PLATFORM_LOG, "typing_stats_load", exc)
            return _empty_typing_stats(today)

    def load_stats(self) -> dict[str, Any]:
        with self._file_lock:
            return self._load_stats_unlocked()

    def reset_stats(self) -> dict[str, Any]:
        self.wait_pending_flush(timeout=1.5)
        self._buf_chars.clear()
        self._buf_keys.clear()
        self._buf_count = 0
        api_base = self._resolve_api_base()
        try:
            req = urllib.request.Request(
                f"{api_base}/api/typing-stats/reset",
                data=b"{}",
                headers=build_sidecar_auth_headers(
                    json_content=True,
                    data_dir=self.data_dir,
                    target_url=api_base,
                ),
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=0.25) as resp:
                if 200 <= resp.status < 300:
                    return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            log_exception_rate_limited(_PLATFORM_LOG, "typing_stats_reset_http", exc)
        empty = _empty_typing_stats()
        p = self.data_dir / "typing-stats.json"
        with self._file_lock:
            try:
                with_file_lock(p, lambda: write_json_atomic(p, empty))
            except TimeoutError as exc:
                log_exception_rate_limited(_PLATFORM_LOG, "typing_stats_reset_lock_timeout", exc, level=logging.WARNING)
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
        "framing_full_migrated": True,
        "key_hud_mode": "desk",
        "follow_antigravity": False,
        "auto_hide_fullscreen": True,
        "focus_mode": False,
        "companion_rank_seen": 1,
        "locked": False,
        "show_key_bubbles": True,
        "show_key_heatmap": False,
        "key_poll_enabled": True,
        "audio_muted": False,
        "audio_volume": 0.35,
        "audio_focus_auto_mute": True,
        "sfx_enabled": True,
        "sfx_volume": 0.35,
        "sfx_channels": {"typing": True, "purr": True, "chime": True},
        "reduced_motion_manual": False,
        "onboarding_dismissed": False,
        "mouse_tracking": True,
        "speed_unit": DEFAULT_SPEED_UNIT,
        "skin": "grown-adult",
        "outfit": DEFAULT_OUTFIT,
        "auto_idle_roam": True,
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
        out["sfx_channels"] = {"typing": True, "purr": True, "chime": True}
        return out

    def _snapshot_state(self) -> dict[str, Any]:
        out = dict(self.state)
        out["counted_event_ids"] = list(self.state.get("counted_event_ids") or [])
        ch = self.state.get("sfx_channels")
        out["sfx_channels"] = dict(ch) if isinstance(ch, dict) else {"typing": True, "purr": True, "chime": True}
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
                    if not loaded.get("framing_full_migrated"):
                        if loaded.get("framing") == "half":
                            loaded["framing"] = "full"
                        loaded["framing_full_migrated"] = True
                        migrated = True
                    if not loaded.get("scale_09_migrated"):
                        try:
                            old_sc = float(loaded.get("scale", 0.9))
                        except (TypeError, ValueError):
                            old_sc = 1.0
                        loaded["scale"] = 0.9
                        # Reset coordinates only when scale actually migrated away from custom sizing.
                        if abs(old_sc - 0.9) > 1e-3:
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
        except Exception as exc:
            log_exception_rate_limited(_PLATFORM_LOG, "pet_config_load", exc, level=logging.WARNING)
            self.state = self._fresh_defaults()
            migrated = False
        if migrated:
            try:
                self.save()
            except Exception as exc:
                log_exception_rate_limited(_PLATFORM_LOG, "pet_config_migrate_save", exc, level=logging.WARNING)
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
        if "framing_full_migrated" in patch:
            self.state["framing_full_migrated"] = bool(patch["framing_full_migrated"])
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
        if "key_poll_enabled" in patch:
            self.state["key_poll_enabled"] = bool(patch["key_poll_enabled"])
        if "audio_muted" in patch:
            self.state["audio_muted"] = bool(patch["audio_muted"])
            if "sfx_enabled" not in patch:
                self.state["sfx_enabled"] = not bool(patch["audio_muted"])
        if "sfx_enabled" in patch:
            sfx_on = bool(patch["sfx_enabled"])
            self.state["sfx_enabled"] = sfx_on
            self.state["audio_muted"] = not sfx_on
        if "audio_volume" in patch and patch["audio_volume"] is not None:
            try:
                vol = round(max(0.0, min(1.0, float(patch["audio_volume"]))), 3)
                self.state["audio_volume"] = vol
                if "sfx_volume" not in patch:
                    self.state["sfx_volume"] = vol
            except (TypeError, ValueError):
                pass
        if "sfx_volume" in patch and patch["sfx_volume"] is not None:
            try:
                vol = round(max(0.0, min(1.0, float(patch["sfx_volume"]))), 3)
                self.state["sfx_volume"] = vol
                self.state["audio_volume"] = vol
            except (TypeError, ValueError):
                pass
        if "sfx_channels" in patch and isinstance(patch["sfx_channels"], dict):
            cur_ch = dict(self.state.get("sfx_channels") or {"typing": True, "purr": True, "chime": True})
            for ck in ("typing", "purr", "chime"):
                if ck in patch["sfx_channels"]:
                    cur_ch[ck] = bool(patch["sfx_channels"][ck])
            self.state["sfx_channels"] = cur_ch
        if "reduced_motion_manual" in patch:
            self.state["reduced_motion_manual"] = bool(patch["reduced_motion_manual"])
        if "onboarding_dismissed" in patch:
            self.state["onboarding_dismissed"] = bool(patch["onboarding_dismissed"])
        if "audio_focus_auto_mute" in patch:
            self.state["audio_focus_auto_mute"] = bool(patch["audio_focus_auto_mute"])
        if "mouse_tracking" in patch:
            self.state["mouse_tracking"] = bool(patch["mouse_tracking"])
        if "speed_unit" in patch:
            self.state["speed_unit"] = normalize_speed_unit(patch["speed_unit"])
        if "skin" in patch:
            self.state["skin"] = normalize_skin_id(patch["skin"])
        if "outfit" in patch:
            self.state["outfit"] = normalize_outfit_id(patch["outfit"])
        if "auto_idle_roam" in patch:
            self.state["auto_idle_roam"] = bool(patch["auto_idle_roam"])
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
        if "privacy_notice_shown" in patch:
            self.state["privacy_notice_shown"] = bool(patch["privacy_notice_shown"])
        if "privacy_notice_version" in patch and patch["privacy_notice_version"] is not None:
            try:
                self.state["privacy_notice_version"] = max(0, int(patch["privacy_notice_version"]))
            except (TypeError, ValueError):
                pass
        if persist:
            self.save()
        return self._snapshot_state()

    def save(self) -> None:
        write_json_atomic(self.path, self.state)


def poll_desktop_inputs(window: Any, hotkey_specs: tuple[tuple[str, bool, bool, int], ...]) -> None:
    """Poll Win32 foreground window, fullscreen dodge, auto-squeeze, allowlisted keys (event-driven WH_KEYBOARD_LL preferred), and hotkeys."""
    if _user32 is None:
        return
    from PyQt6.QtCore import QPoint
    from PyQt6.QtWidgets import QApplication
    from pet_core import EXTENDED_KEYS, should_auto_squeeze

    fg_hwnd, fg_title, fg_rect, fg_pid = get_foreground_window_info()
    window._last_fg_title = fg_title
    own_hwnd = int(window.winId()) if window.isVisible() else 0
    is_own = (
        bool(own_hwnd and fg_hwnd == own_hwnd)
        or bool(fg_pid == os.getpid())
        or bool(window._ctx_menu is not None and window._ctx_menu.isVisible())
        or bool(window._stats_popup is not None and window._stats_popup.isVisible() and window._stats_popup.isActiveWindow())
        or bool(window._owner_style_popup is not None and window._owner_style_popup.isVisible() and window._owner_style_popup.isActiveWindow())
    )
    now_m = time.monotonic()
    fg_cache = getattr(window, "_last_fg_proc_cache", (0, 0, "", False, False, 0.0, ""))
    if len(fg_cache) >= 7:
        cf_hwnd, cf_pid, cf_title, cf_is_agy, cf_allow, cf_at, cf_pname = fg_cache[:7]
    else:
        cf_hwnd, cf_pid, cf_title, cf_is_agy, cf_allow, cf_at = fg_cache[:6]
        cf_pname = ""
    if fg_hwnd != cf_hwnd or fg_pid != cf_pid or fg_title != cf_title or (now_m - cf_at) >= 0.25:
        pname = get_process_name_for_pid(fg_pid) if (fg_pid and not is_own) else ""
        cf_is_agy = is_own or is_antigravity_process_window(fg_hwnd, fg_title, fg_pid, proc_name=pname)
        cf_allow = is_own or is_allowed_key_poll_foreground(fg_hwnd, fg_title, fg_pid, own_pid=os.getpid(), proc_name=pname)
        window._last_fg_proc_cache = (fg_hwnd, fg_pid, fg_title, cf_is_agy, cf_allow, now_m, pname)
        window._last_key_poll_cache = (fg_hwnd, fg_pid, cf_allow, now_m)
    else:
        pname = str(cf_pname or "")
    is_agy = bool(is_own or cf_is_agy)

    key_listener = getattr(window, "_key_listener", None)
    if window.auto_hide_fullscreen and not window._dragging and not is_own:
        fs_active = is_fullscreen_app_active(fg_hwnd, fg_rect, own_hwnd=own_hwnd, own_pid=os.getpid(), fg_pid=fg_pid, proc_name=pname)
        if fs_active and not window._hidden_by_fullscreen:
            window._hidden_by_fullscreen = True
            if key_listener is not None:
                key_listener.set_capture_allowed(False)
            if window.isVisible():
                window.hide()
            window._sync_input_poll_interval()
            return
        if not fs_active and window._hidden_by_fullscreen:
            window._hidden_by_fullscreen = False
            if not window._hidden_by_follow:
                window.show()
                if window.locked:
                    window._apply_win32_click_through(True)
    if window.follow_antigravity:
        if is_agy and window._hidden_by_follow:
            window._hidden_by_follow = False
            if not window._hidden_by_fullscreen:
                window.show()
                if window.locked:
                    window._apply_win32_click_through(True)
        elif not is_agy and not window._hidden_by_follow and not window._dragging:
            window._hidden_by_follow = True
            if key_listener is not None:
                key_listener.set_capture_allowed(False)
            window.hide()
            window._sync_input_poll_interval()
            return
    if not window.isVisible():
        if key_listener is not None:
            key_listener.set_capture_allowed(False)
        window._sync_input_poll_interval()
        return
    if window.auto_squeeze and not window._dragging and not is_own and fg_rect is not None and is_agy:
        fg_logical = map_physical_rect_to_qt_logical(
            fg_rect,
            fg_hwnd,
            screens=QApplication.screens() or (),
            fallback_screen=window.screen() or QApplication.primaryScreen(),
        )
        fg_center = QPoint(round(fg_logical[0] + fg_logical[2] * 0.5), round(fg_logical[1] + fg_logical[3] * 0.5)) if fg_logical is not None else None
        want_sq = should_auto_squeeze(fg_logical, window._available_screen_tuple(fg_center), round(window.BASE_STAGE_W * window.scale_factor), enabled=True, currently_squeezed=window.squeezed)
        if want_sq != window._last_auto_squeeze_decision:
            window._last_auto_squeeze_decision = want_sq
            if want_sq != window.squeezed:
                window.set_squeezed(want_sq, persist=True)

    key_poll_on = bool(getattr(window, "key_poll_enabled", True)) and getattr(window, "key_hud_mode", "desk") != "hidden"
    allow_key_poll = key_poll_on and bool(is_own or cf_allow)
    if key_listener is not None and key_listener.is_active:
        key_listener.set_capture_allowed(allow_key_poll)
        polled_codes = key_listener.get_pressed_codes() if allow_key_poll else set()
    else:
        polled_codes = (
            {m["code"] for m in EXTENDED_KEYS if is_vk_down(get_key_poll_vk(m["code"], int(m["vk"])))}
            if allow_key_poll
            else set()
        )
    newly = window.sim.apply_extended_pressed_codes(polled_codes)
    if newly:
        window.cancel_idle_roam(immediate=True)
        window._wake_anim_timer()
    lb_now = is_vk_down(0x01) if allow_key_poll else False
    if lb_now and not window._prev_lbutton and not window._dragging and window.mouse_tracking and not window.squeezed:
        window.sim.notify_mouse_click()
        window._wake_anim_timer()
    window._prev_lbutton = lb_now
    for code in newly:
        window.typing_stats.record_key(code, fg_is_antigravity=is_agy)
    if window.typing_stats.flush():
        latest_stats = window.typing_stats.load_stats()
        window._cached_key_counts = dict(latest_stats.get("keyCounts") or {})
        window._check_companion_rank_up()
        if window._stats_popup is not None and window._stats_popup.isVisible():
            window._stats_popup.refresh_stats(window.language, lifetime_tokens=window._lifetime_tokens)
    if hotkey_specs and getattr(window, "hotkeys_enabled", True):
        ctrl, shift, alt = is_vk_down(0x11), is_vk_down(0x10), is_vk_down(0x12)
        for name, need_cas, need_alt, vk in hotkey_specs:
            active = ((ctrl and alt and shift) if need_cas else (alt and not ctrl and not shift if need_alt else False)) and is_vk_down(vk)
            prev = window._hotkey_latched.get(name, False)
            window._hotkey_latched[name] = active
            if active and not prev:
                window._wake_anim_timer()
                window._handle_hotkey(name)
    window._sync_input_poll_interval()


def register_win32_hotkeys(window: Any, hotkey_specs: tuple[tuple[str, bool, bool, int], ...], mod_norepeat: int = 0x4000) -> None:
    if _user32 is None or not hasattr(_user32, "RegisterHotKey"):
        return
    try:
        hwnd = int(window.winId())
    except Exception as exc:
        log_exception_rate_limited(_PLATFORM_LOG, "hotkey_winid", exc, level=logging.WARNING)
        return
    for idx, (name, need_cas, need_alt, vk) in enumerate(hotkey_specs, start=1):
        mods = (0x0002 | 0x0001 | 0x0004 | mod_norepeat) if need_cas else ((0x0001 | mod_norepeat) if need_alt else 0)
        if mods and bool(_user32.RegisterHotKey(hwnd, idx, mods, vk)):
            window._registered_hotkeys[idx] = name


def unregister_win32_hotkeys(window: Any) -> None:
    if _user32 is None or not window._registered_hotkeys or not hasattr(_user32, "UnregisterHotKey"):
        return
    try:
        hwnd = int(window.winId())
    except Exception as exc:
        log_exception_rate_limited(_PLATFORM_LOG, "hotkey_unreg_winid", exc)
        hwnd = 0
    for hid in list(window._registered_hotkeys):
        try:
            _user32.UnregisterHotKey(hwnd, hid)
        except Exception as exc:
            log_exception_rate_limited(_PLATFORM_LOG, "hotkey_unreg", exc)
    window._registered_hotkeys.clear()


def poll_unregistered_hotkeys(window: Any, hotkey_specs: tuple[tuple[str, bool, bool, int], ...]) -> None:
    if not window.hotkeys_enabled or _user32 is None:
        return
    reg_names = set(window._registered_hotkeys.values())
    unregistered = [spec for spec in hotkey_specs if spec[0] not in reg_names]
    if not unregistered:
        return
    ctrl, shift, alt = is_vk_down(0x11), is_vk_down(0x10), is_vk_down(0x12)
    for name, need_cas, need_alt, vk in unregistered:
        active = ((ctrl and alt and shift) if need_cas else (alt and not ctrl and not shift if need_alt else False)) and is_vk_down(vk)
        prev = window._hotkey_latched.get(name, False)
        window._hotkey_latched[name] = active
        if active and not prev:
            window._wake_anim_timer()
            window._handle_hotkey(name)


def sync_window_reduced_motion(window: Any) -> None:
    setter = getattr(window.sim, "set_reduced_motion", None)
    if callable(setter):
        setter(bool(window._reduced_motion))
    elif hasattr(window.sim, "reduced_motion"):
        window.sim.reduced_motion = bool(window._reduced_motion)


def set_window_key_listener(window: Any, active: bool) -> None:
    if active and window.enable_global_hooks:
        if window._key_listener is None:
            window._key_listener = Win32LowLevelKeyListener()
        window._key_listener.start()
    elif window._key_listener is not None:
        window._key_listener.stop()
        window._key_listener = None


def compute_pet_paint_signature(window: Any, frame: dict[str, Any]) -> tuple[Any, ...]:
    """Compact visual state key to skip redundant QWidget.update() repaints when stationary."""
    return (
        window.squeezed, window.framing, window.key_hud_mode, window.bubble_visible, window.bubble_pinned,
        window.locked, window.focus_mode, window._reduced_motion, window.show_key_heatmap, window.scale_factor,
        round(float(frame.get("breath", 0.0)), 3), round(float(frame.get("hip_sway", 0.0)), 3),
        round(float(frame.get("head_rot_deg", 0.0)), 2), round(float(frame.get("look_x", 0.0)), 2),
        round(float(frame.get("look_y", 0.0)), 2), round(float(frame.get("blink_mix", 0.0)), 2),
        round(float(frame.get("wink_r", 0.0)), 2), round(float(frame.get("entrance_offset_x", 0.0)), 1),
        round(float(frame.get("entrance_hop_y", 0.0)), 1), round(float(frame.get("action_pose_mix", 0.0)), 2),
        str(frame.get("action_pose_key") or ""), str(frame.get("idle_action") or ""),
        round(float(frame.get("idle_action_progress", 0.0)), 2), str(frame.get("goodnight_phase") or "none"),
        round(float(frame.get("goodnight_alpha", 1.0)), 2), bool(frame.get("whisper_active")),
        str(frame.get("whisper_text") or ""), str(frame.get("active_scene") or ""),
        str(getattr(window, "_agent_state", {}).get("state") or "idle"), bool(frame.get("desk_active_keys")),
        bool(window.sim.sparkles), bool(window.sim.transition_particles), bool(window.sim.key_bubbles), window._dragging,
    )


def enable_faulthandler_log(data_dir: Path) -> Any | None:
    """Enable Python faulthandler writing native crash stacks to data_dir/logs/faulthandler.log."""
    import faulthandler

    try:
        log_dir = Path(data_dir) / "logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        fh = open(log_dir / "faulthandler.log", "a", encoding="utf-8")
        faulthandler.enable(file=fh, all_threads=True)
        return fh
    except OSError:
        return None


def disable_faulthandler_log(fh: Any | None) -> None:
    if fh is None:
        return
    import faulthandler

    try:
        faulthandler.disable()
        fh.close()
    except OSError:
        pass


def make_win32_hotkey_filter(window: Any, wm_hotkey: int = 0x0312) -> Any | None:
    """Create QAbstractNativeEventFilter avoiding PyQt6 6.11 QWidget.nativeEvent super() crash in QtCore.pyd+0x249b0."""
    if sys.platform != "win32":
        return None
    import weakref
    from PyQt6.QtCore import QAbstractNativeEventFilter

    class _Filter(QAbstractNativeEventFilter):
        def __init__(self) -> None:
            super().__init__()
            self._ref = weakref.ref(window)

        def nativeEventFilter(self, event_type, message):  # noqa: N802
            win = self._ref()
            if win is None or getattr(win, "_closing", False) or not getattr(win, "hotkeys_enabled", False):
                return False, 0
            if event_type in (b"windows_generic_MSG", "windows_generic_MSG"):
                try:
                    msg = wintypes.MSG.from_address(int(message))
                    if msg.message == wm_hotkey and int(msg.wParam) in win._registered_hotkeys:
                        win._wake_anim_timer()
                        win._handle_hotkey(win._registered_hotkeys[int(msg.wParam)])
                        return True, 0
                except Exception as exc:
                    log_exception_rate_limited(_PLATFORM_LOG, "native_event_hotkey", exc)
            return False, 0

    return _Filter()


_Win32HotkeyEventFilter = make_win32_hotkey_filter
