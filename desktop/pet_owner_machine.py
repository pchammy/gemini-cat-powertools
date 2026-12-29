"""Strict owner-machine fingerprint verification for Gemini Cat Desktop Pet.

No plaintext hostname, username, or MachineGuid literals are stored anywhere in
this module, and no environment-variable or flag bypass exists. Verification
fails closed on non-Windows platforms, missing fields, or registry errors.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import os
import socket
import sys
from typing import Callable

_LOG = logging.getLogger("gemini_cat.owner_machine")

OWNER_MACHINE_SALT = "gcp-owner-debug-v1-a8f4c2917b63e0d5"
OWNER_MACHINE_HASH = "716349a4127d3b8ac96c06a277821d251e8fce29dfef7c21921dd37ac4f583d6"

_DEFAULT_CACHE: bool | None = None


def read_windows_machine_guid() -> str:
    """Read HKLM\\SOFTWARE\\Microsoft\\Cryptography\\MachineGuid via 64-bit view."""
    if sys.platform != "win32":
        return ""
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_LOCAL_MACHINE,
            r"SOFTWARE\Microsoft\Cryptography",
            0,
            winreg.KEY_READ | winreg.KEY_WOW64_64KEY,
        ) as key:
            value, _reg_type = winreg.QueryValueEx(key, "MachineGuid")
            return str(value or "").strip()
    except Exception as exc:
        _LOG.debug("Failed reading MachineGuid: %s", exc)
        return ""


def _read_username() -> str:
    env_user = os.environ.get("USERNAME")
    if env_user and env_user.strip():
        return env_user.strip()
    try:
        return str(os.getlogin() or "").strip()
    except Exception as exc:
        _LOG.debug("os.getlogin failed: %s", exc)
        return ""


def compute_owner_fingerprint(
    *,
    platform: str,
    machine_guid: str,
    hostname: str,
    username: str,
) -> str:
    """Compute SHA-256 hex digest matching sidecar/ownerMachine.mjs byte-for-byte."""
    parts = (
        OWNER_MACHINE_SALT,
        platform,
        machine_guid,
        hostname,
        username,
    )
    normed = [str(x or "").strip().lower() for x in parts]
    if not all(normed):
        return ""
    payload = "|".join(normed)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def is_owner_machine(
    *,
    platform: str | None = None,
    read_machine_guid: Callable[[], str] | None = None,
    hostname: str | None = None,
    username: str | None = None,
) -> bool:
    """Return True iff the active machine matches the baked owner fingerprint.

    Caches ONLY when invoked with all default dependencies. Any injectable
    argument bypasses the cache so unit tests stay isolated.
    """
    global _DEFAULT_CACHE
    use_default = (
        platform is None
        and read_machine_guid is None
        and hostname is None
        and username is None
    )
    if use_default and _DEFAULT_CACHE is not None:
        return _DEFAULT_CACHE

    result = False
    try:
        plat = str(sys.platform if platform is None else platform).strip().lower()
        if plat == "win32":
            guid_reader = read_windows_machine_guid if read_machine_guid is None else read_machine_guid
            guid = str(guid_reader() or "").strip()
            host = str(socket.gethostname() if hostname is None else hostname).strip()
            user = str(_read_username() if username is None else username).strip()
            if guid and host and user:
                digest = compute_owner_fingerprint(
                    platform=plat,
                    machine_guid=guid,
                    hostname=host,
                    username=user,
                )
                result = hmac.compare_digest(digest, OWNER_MACHINE_HASH)
    except Exception as exc:
        _LOG.debug("Owner fingerprint verification failed closed: %s", exc)
        result = False

    if use_default:
        _DEFAULT_CACHE = result
    return result
