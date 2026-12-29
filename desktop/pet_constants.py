"""Zero-dependency shared constants, SSOT loaders, and pricing matcher for Gemini Cat Desktop Pet."""

from __future__ import annotations

import json
import logging
import re
import sys
import threading
import time
from pathlib import Path
from typing import Any

if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes
else:
    ctypes = None  # type: ignore[assignment]
    wintypes = None  # type: ignore[assignment]

_LOG = logging.getLogger("gemini_cat")
_RATE_LIMIT_LOCK = threading.Lock()
_RATE_LIMIT_LAST: dict[str, float] = {}
PLUGIN_ROOT_DIR = Path(__file__).resolve().parent.parent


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


def load_shared_rules(plugin_root: Path | str | None = None) -> dict[str, Any]:
    root = Path(plugin_root) if plugin_root is not None else PLUGIN_ROOT_DIR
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
    root = Path(plugin_root) if plugin_root is not None else PLUGIN_ROOT_DIR
    p = root / "media" / "i18n.json"
    try:
        if p.exists():
            parsed = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(parsed, dict):
                return parsed
    except Exception as exc:
        _LOG.warning("Failed to load i18n.json: %s", exc)
    return {}


def load_pricing_table(plugin_root: Path | str | None = None) -> dict[str, Any]:
    """Load SSOT media/pricingTable.json (no cross-generation regex forcing)."""
    root = Path(plugin_root) if plugin_root is not None else PLUGIN_ROOT_DIR
    p = root / "media" / "pricingTable.json"
    try:
        if p.exists():
            parsed = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(parsed, dict) and isinstance(parsed.get("presets"), list):
                return parsed
    except Exception as exc:
        _LOG.warning("Failed to load pricingTable.json: %s", exc)
    return {
        "version": 1,
        "unit": "usd_per_1m_tokens",
        "defaultPresetId": "gemini-2.5-pro",
        "fallbackLabel": {"zh": "估算 · 默认费率", "en": "Est. default rate"},
        "presets": [],
    }


SHARED_RULES: dict[str, Any] = load_shared_rules()
I18N_BUNDLE: dict[str, Any] = load_i18n()
PRICING_TABLE: dict[str, Any] = load_pricing_table()

VALID_FRAMINGS = ("full", "half", "micro", "capsule")
VALID_KEY_HUD_MODES = ("desk", "compact", "full", "bubble", "hidden")
VALID_EXPRESSIONS = ("auto", "happy", "blink", "cozy", "starry")
VALID_SCENES = ("auto", "casual", "academic", "turbo", "night", "comfort")
VALID_SKINS = ("grown-adult",)
VALID_OUTFITS = ("starry-dress", "starry-jk")
DEFAULT_OUTFIT = "starry-dress"
VALID_LANGUAGES = ("auto", "zh", "en")

_COMPILED_PRICING_PATTERNS: list[tuple[dict[str, Any], list[re.Pattern[str]]]] = []
for _preset in PRICING_TABLE.get("presets") or []:
    if isinstance(_preset, dict):
        _pats = []
        for _pat in _preset.get("matchPatterns") or []:
            if isinstance(_pat, str) and _pat:
                try:
                    _pats.append(re.compile(_pat, re.IGNORECASE))
                except re.error:
                    pass
        _COMPILED_PRICING_PATTERNS.append((_preset, _pats))


def match_pricing_for_model(
    model_name: str,
    *,
    date_key: str = "",
    pricing_table: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Match a model against SSOT media/pricingTable.json without cross-generation forcing.

    Unknown models explicitly return the default preset flagged with ``isFallback=True``
    and ``fallbackLabel`` (``估算 · 默认费率`` / ``Est. default rate``).
    """
    table = pricing_table if isinstance(pricing_table, dict) else PRICING_TABLE
    presets = table.get("presets") or []
    if not isinstance(presets, list) or not presets:
        return None
    raw = str(model_name or "").strip()
    matched: dict[str, Any] | None = None
    is_fallback = False

    if raw:
        if table is PRICING_TABLE and _COMPILED_PRICING_PATTERNS:
            for preset, pats in _COMPILED_PRICING_PATTERNS:
                if any(pat.search(raw) for pat in pats):
                    matched = preset
                    break
        else:
            for preset in presets:
                if not isinstance(preset, dict):
                    continue
                for pat_s in preset.get("matchPatterns") or []:
                    try:
                        if isinstance(pat_s, str) and pat_s and re.search(pat_s, raw, re.IGNORECASE):
                            matched = preset
                            break
                    except re.error:
                        continue
                if matched is not None:
                    break

    if matched is None:
        default_id = str(table.get("defaultPresetId") or "gemini-2.5-pro")
        matched = next((p for p in presets if isinstance(p, dict) and str(p.get("id") or "") == default_id), presets[0])
        is_fallback = True

    if not isinstance(matched, dict):
        return None
    eff = dict(matched)
    until = eff.get("until")
    nxt = eff.get("next")
    if isinstance(until, str) and re.match(r"^\d{4}-\d{2}-\d{2}$", until) and date_key and date_key >= until and isinstance(nxt, dict):
        eff.update(nxt)
    fb_lbl = table.get("fallbackLabel") or {"zh": "估算 · 默认费率", "en": "Est. default rate"}
    inp = float(eff.get("inputPer1M") or 0.0)
    outp = float(eff.get("outputPer1M") or 0.0)
    cache = float(eff.get("cacheReadPer1M") if eff.get("cacheReadPer1M") is not None else inp)
    cw = float(eff.get("cacheWritePer1M") if eff.get("cacheWritePer1M") is not None else inp)
    return {
        "id": str(eff.get("id") or ""),
        "model": str(eff.get("modelName") or eff.get("id") or ""),
        "family": str(eff.get("family") or ""),
        "input": inp,
        "output": outp,
        "cache": cache,
        "cacheWrite": cw,
        "isFallback": is_fallback,
        "fallbackLabel": dict(fb_lbl) if is_fallback else None,
        "source": "media/pricingTable.json",
    }
