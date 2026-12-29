"""Agent status, quota snapshot reader, conversation jump, and OwnerStyleStore extracted from pet_core.py."""

from __future__ import annotations

from datetime import datetime, timezone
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
from typing import Any, Callable

from urllib.parse import urlparse

from pet_constants import SHARED_RULES, _LOG, ctypes, match_pricing_for_model, wintypes
from pet_platform import (
    _WNDENUMPROC,
    _user32,
    build_sidecar_auth_headers,
    default_plugin_data_dir,
    discover_sidecar_api_base,
    get_window_title,
    is_antigravity_process_window,
    log_exception_rate_limited,
    read_secret_json_secure,
    write_json_atomic,
    write_secret_json_secure,
)


_ALLOWED_AI_PROVIDER_HOSTS: frozenset[str] = frozenset({
    "generativelanguage.googleapis.com",
    "aiplatform.googleapis.com",
    "api.openai.com",
    "api.anthropic.com",
    "openrouter.ai",
    "api.deepseek.com",
    "api.groq.com",
    "api.mistral.ai",
    "api.together.xyz",
    "api.fireworks.ai",
    "api.x.ai",
    "dashscope.aliyuncs.com",
    "ark.cn-beijing.volces.com",
    "api.siliconflow.cn",
    "api.moonshot.cn",
    "open.bigmodel.cn",
    "api.z.ai",
})
_ALLOWED_AI_PROVIDER_SUFFIXES: tuple[str, ...] = (".googleapis.com", ".openai.azure.com")


def is_allowed_endpoint_url(
    raw_url: str,
    *,
    allow_loopback: bool | None = None,
) -> tuple[bool, str]:
    """Mirror sidecar/ownerStyle.mjs isAllowedEndpointUrl for offline aiEndpoint validation."""
    raw = str(raw_url or "").strip()
    if not raw:
        return True, ""
    if allow_loopback is None:
        allow_loopback = os.environ.get("GCP_ALLOW_LOOPBACK_TEST_ENDPOINT", "").strip() == "1"
    try:
        parsed = urlparse(raw)
    except ValueError:
        return False, "invalid_endpoint_url"
    if not parsed.scheme or not parsed.hostname:
        return False, "invalid_endpoint_url"
    if parsed.username is not None or parsed.password is not None:
        return False, "endpoint_userinfo_forbidden"
    host = parsed.hostname.strip().lower().rstrip(".")
    is_loop = host in ("127.0.0.1", "localhost", "::1", "[::1]")
    if is_loop:
        if not allow_loopback:
            return False, "endpoint_loopback_disabled"
        if parsed.scheme not in ("http", "https"):
            return False, "endpoint_scheme_forbidden"
        return True, ""
    if parsed.scheme != "https":
        return False, "endpoint_https_required"
    if host in _ALLOWED_AI_PROVIDER_HOSTS or any(host.endswith(suf) and len(host) > len(suf) for suf in _ALLOWED_AI_PROVIDER_SUFFIXES):
        return True, ""
    return False, "endpoint_host_not_allowlisted"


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
    tmp: Path | None = None
    try:
        base.mkdir(parents=True, exist_ok=True)
        target = base / "jump-request.json"
        tmp = base / f"jump-request.{os.getpid()}.{time.monotonic_ns()}.tmp"
        payload = {"conversationId": cid, "requestedAtMs": int(time.time() * 1000)}
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, target)
    except Exception as exc:
        _LOG.debug("Failed to write jump-request.json: %s", exc)
        return False
    finally:
        if tmp is not None and tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass
    if os.name == "nt" and _user32 is not None and _WNDENUMPROC is not None and ctypes is not None and wintypes is not None:
        try:
            proc_matches: list[int] = []
            title_matches: list[int] = []

            def _enum_cb(hwnd: int, _lp: int) -> bool:
                if not _user32.IsWindowVisible(hwnd):
                    return True
                title = get_window_title(hwnd)
                if not title:
                    return True
                pid = wintypes.DWORD(0)
                _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                if is_antigravity_process_window(int(hwnd), title, int(pid.value)):
                    proc_matches.append(int(hwnd))
                    return False
                if "antigravity" in title.lower():
                    title_matches.append(int(hwnd))
                return True

            _user32.EnumWindows(_WNDENUMPROC(_enum_cb), 0)
            chosen = proc_matches[0] if proc_matches else (title_matches[0] if title_matches else 0)
            if chosen:
                _user32.ShowWindow(chosen, 9)
                _user32.SetForegroundWindow(chosen)
        except Exception as exc:
            log_exception_rate_limited(_LOG, "jump_fg_window", exc)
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
    tmp: Path | None = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.parent / f".{path.name}.{os.getpid()}.{time.monotonic_ns()}.tmp"
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)
        return True
    except Exception as exc:
        log_exception_rate_limited(_LOG, f"write_text:{path.name}", exc, level=logging.WARNING)
        if tmp is not None:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass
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
        "autoDistillEnabled": bool(os_rules.get("autoDistillEnabled", False)),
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

def _default_estimated_tokens() -> int:
    raw = (SHARED_RULES.get("ownerStyle") or {}).get("aiEstimatedTokensPerRun")
    try:
        val = int(raw if raw is not None else 1800)
        return max(100, val)
    except (TypeError, ValueError):
        return 1800


_FALLBACK_REDACTION_PATTERNS: tuple[dict[str, str], ...] = (
    {"pattern": r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)", "flags": "gi", "replacement": "[redacted]"},
    {"pattern": r"\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis(?:s)?|amqp(?:s)?|ftp(?:s)?|https?):\/\/)[^:\s/@\"'`]+:[^@\s\"'`]+@", "flags": "gi", "replacement": "$1[redacted]@"},
    {"pattern": r"AIza[0-9A-Za-z_-]{20,}", "flags": "g", "replacement": "[redacted]"},
    {"pattern": r"\bsk-[0-9A-Za-z_-]{16,}", "flags": "g", "replacement": "[redacted]"},
    {"pattern": r"\bgh[pousr]_[0-9A-Za-z]{20,}", "flags": "g", "replacement": "[redacted]"},
    {"pattern": r"\bgithub_pat_[0-9A-Za-z_]{20,}", "flags": "g", "replacement": "[redacted]"},
    {"pattern": r"\bxox[baprs]-[0-9A-Za-z-]{10,}", "flags": "g", "replacement": "[redacted]"},
    {"pattern": r"\bAKIA[0-9A-Z]{16}\b", "flags": "g", "replacement": "[redacted]"},
    {"pattern": r"\bya29\.[0-9A-Za-z._-]{16,}", "flags": "g", "replacement": "[redacted]"},
    {"pattern": r"\bBearer\s+[A-Za-z0-9._~+/=-]{12,}", "flags": "gi", "replacement": "[redacted]"},
    {"pattern": r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}", "flags": "g", "replacement": "[redacted]"},
    {"pattern": r"/(?:home|Users)/[^/\s\"'`]+(?:/[^\s\"'`]+)*", "flags": "g", "replacement": "[redacted]"},
    {"pattern": r"\b(export\s+[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(?:\"[^\"]*\"|'[^']*'|[^\s;&|]+)", "flags": "g", "replacement": "$1[redacted]"},
    {"pattern": r"(\$env:[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(?:\"[^\"]*\"|'[^']*'|[^\s;&|]+)", "flags": "gi", "replacement": "$1[redacted]"},
    {"pattern": r"(?:^|[\r\n;&]\s*)(set\s+[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(?:\"[^\"\r\n]*\"|'[^'\r\n]*'|[^\s;&|\r\n]+)", "flags": "gi", "replacement": "$1[redacted]"},
    {"pattern": r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b", "flags": "g", "replacement": "[redacted]"},
    {"pattern": r"(?<!\d)1[3-9]\d{9}(?!\d)", "flags": "g", "replacement": "[redacted]"},
    {"pattern": r"(?<!\d)\d{17}[\dXx](?!\d)", "flags": "g", "replacement": "[redacted]"},
    {"pattern": r"\b(?:\d{1,3}\.){3}\d{1,3}\b", "flags": "g", "replacement": "[redacted]"},
    {"pattern": r"((?:密码|口令|密钥)\s*(?:是|为|:|：)\s*)[^\s，。；,;\"'`]{4,}", "flags": "g", "replacement": "$1[redacted]"},
    {"pattern": r"((?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|password|passwd|pwd|token)\s*[:=]\s*[\"']?)[^\s\"'&,;}{)]{6,}", "flags": "gi", "replacement": "$1[redacted]"},
)


def _compile_redaction_rules() -> tuple[tuple[re.Pattern[str], str], ...]:
    raw_rules = SHARED_RULES.get("redactionPatterns")
    src = raw_rules if (isinstance(raw_rules, list) and raw_rules) else list(_FALLBACK_REDACTION_PATTERNS)
    compiled: list[tuple[re.Pattern[str], str]] = []
    for item in src:
        if not isinstance(item, dict):
            continue
        pat = item.get("pattern")
        if not isinstance(pat, str) or not pat:
            continue
        flag_str = str(item.get("flags") or "")
        flags = 0
        if "i" in flag_str:
            flags |= re.IGNORECASE
        if "m" in flag_str:
            flags |= re.MULTILINE
        if "s" in flag_str:
            flags |= re.DOTALL
        repl = re.sub(r"\$(\d+)", r"\\g<\1>", str(item.get("replacement") or "[redacted]"))
        try:
            compiled.append((re.compile(pat, flags), repl))
        except re.error as exc:
            log_exception_rate_limited(_LOG, f"redact_compile:{item.get('id', pat[:16])}", exc, level=logging.WARNING)
    return tuple(compiled)


_COMPILED_REDACTION_RULES: tuple[tuple[re.Pattern[str], str], ...] = _compile_redaction_rules()


def redact_secrets(text: str) -> str:
    """Redact API keys, PEM keys, URI creds, POSIX home paths, env assignments, and PII (S8)."""
    out = str(text or "")
    for rx, repl in _COMPILED_REDACTION_RULES:
        out = rx.sub(repl, out)
    return out


def _read_secret_dict(path: Path) -> dict[str, Any]:
    return read_secret_json_secure(path, migrate=True)


def _write_secret_dict(path: Path, data: dict[str, Any]) -> bool:
    return write_secret_json_secure(path, data)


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
        except Exception as exc:
            log_exception_rate_limited(_LOG, "owner_style_persona_load", exc)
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
        return discover_sidecar_api_base(self.data_dir, self._explicit_url)

    def _auth_headers(self, target_url: str | None = None) -> dict[str, str]:
        return build_sidecar_auth_headers(
            json_content=True,
            data_dir=self.data_dir,
            target_url=target_url,
        )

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
            sec = _read_secret_dict(self._secret_path())
            secret_ok = bool(str(sec.get("aiApiKey") or sec.get("apiKey") or "").strip())
            ep_ok = bool(str(sec.get("aiEndpoint") or sec.get("endpoint") or "").strip())
            has_key = secret_ok if has_key is None else has_key
            has_ep = ep_ok if has_ep is None else has_ep
        enabled = bool(merged.get("enabled", False))
        ai_on = bool(merged.get("aiDistillEnabled", False))
        auto_ai_on = ai_on and bool(merged.get("autoDistillEnabled", False))
        token_mode = "off" if not enabled else (("ai_auto" if auto_ai_on else "ai_manual") if ai_on else "local_zero_token")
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
            "autoDistillEnabled": auto_ai_on,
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
        api_base = self._discover_api_base()
        url = f"{api_base}{path}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(url, data=data, headers=self._auth_headers(target_url=api_base), method=method)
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
        except Exception as exc:
            log_exception_rate_limited(_LOG, "owner_style_disk_read", exc)
        return self._wrap_profile(_empty_owner_style_profile())

    def fetch(self) -> dict[str, Any]:
        code, payload = self._http_json("GET", "/api/owner-style", timeout=0.35)
        if 200 <= code < 300 and isinstance(payload, dict) and isinstance(payload.get("profile"), dict):
            self._last_payload = payload
            return payload
        payload = self._read_disk_payload()
        self._last_payload = payload
        return payload

    def fetch_async(self, callback: Callable[[dict[str, Any]], None]) -> threading.Thread:
        """Non-blocking background wrapper around fetch() for UI callers."""
        def _worker() -> None:
            res = self.fetch()
            try:
                callback(res)
            except (RuntimeError, ReferenceError):
                pass
            except Exception as exc:
                _LOG.debug("fetch_async callback failed: %s", exc)

        t = threading.Thread(target=_worker, daemon=True, name="gcp-owner-style-fetch")
        t.start()
        return t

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
        for k in ("enabled", "noticeDismissed", "aiDistillEnabled", "autoDistillEnabled"):
            if k in patch:
                cur[k] = bool(patch[k])
        if not cur.get("aiDistillEnabled"):
            cur["autoDistillEnabled"] = False
        if cur.get("enabled"):
            self.ensure_persona_file()
        if "aiDailyCap" in patch and patch["aiDailyCap"] is not None:
            try:
                cur["aiDailyCap"] = max(0, min(50, int(patch["aiDailyCap"])))
            except (TypeError, ValueError):
                pass
        if "aiModel" in patch and str(patch["aiModel"] or "").strip():
            cur["aiModel"] = str(patch["aiModel"]).strip()[:80]
        if "aiApiKey" in patch or "aiEndpoint" in patch:
            sec = _read_secret_dict(self._secret_path())
            if "aiApiKey" in patch:
                sec["aiApiKey"] = str(patch["aiApiKey"] or "").strip()
            if "aiEndpoint" in patch:
                ep = str(patch["aiEndpoint"] or "").strip()
                if ep:
                    ok_ep, reason = is_allowed_endpoint_url(ep)
                    if not ok_ep:
                        _LOG.warning("Rejected unsafe offline aiEndpoint (%s)", reason)
                        out_err = self._wrap_profile(cur)
                        out_err["ok"] = False
                        out_err["error"] = reason
                        self._last_payload = out_err
                        return out_err
                    sec["aiEndpoint"] = ep
                else:
                    sec.pop("aiEndpoint", None)
            _write_secret_dict(self._secret_path(), sec)
        try:
            write_json_atomic(self._profile_path(), cur)
        except Exception as exc:
            _LOG.debug("Offline owner-style write failed: %s", exc)
        out = self._wrap_profile(cur)
        self._last_payload = out
        return out

    def clear_traces(
        self,
        *,
        reset_enabled: bool = False,
        reset_notice: bool = False,
        clear_secret: bool = False,
    ) -> dict[str, Any]:
        code, payload = self._http_json(
            "POST",
            "/api/owner-style/clear",
            body={
                "resetEnabled": bool(reset_enabled),
                "resetNotice": bool(reset_notice),
                "clearSecret": bool(clear_secret),
            },
            timeout=0.6,
        )
        if 200 <= code < 300 and isinstance(payload, dict) and isinstance(payload.get("profile"), dict):
            if clear_secret and self._secret_path().exists():
                try:
                    self._secret_path().unlink()
                except OSError:
                    pass
            self._last_payload = payload
            return payload
        cur = self._read_disk_payload()["profile"]
        fresh = _empty_owner_style_profile()
        fresh["enabled"] = bool(fresh["enabled"] if reset_enabled else cur.get("enabled", False))
        fresh["noticeDismissed"] = bool(False if reset_notice else cur.get("noticeDismissed", False))
        fresh["aiDistillEnabled"] = False if clear_secret else bool(cur.get("aiDistillEnabled", False))
        fresh["autoDistillEnabled"] = bool(fresh["aiDistillEnabled"] and cur.get("autoDistillEnabled", False))
        fresh["aiModel"] = str(cur.get("aiModel") or fresh["aiModel"])
        fresh["aiDailyCap"] = int(cur.get("aiDailyCap") if cur.get("aiDailyCap") is not None else 5)
        fresh["aiDailyCount"] = int(cur.get("aiDailyCount") or 0)
        fresh["aiDayKey"] = str(cur.get("aiDayKey") or fresh["aiDayKey"])
        if clear_secret and self._secret_path().exists():
            try:
                self._secret_path().unlink()
            except OSError:
                pass
        try:
            p = self.persona_path()
            if p.exists():
                _write_text_atomic(p, _strip_ai_lines_from_persona_md(p.read_text(encoding="utf-8")))
                self._persona_cache = None
        except Exception as exc:
            log_exception_rate_limited(_LOG, "owner_style_strip_ai_md", exc)
        try:
            write_json_atomic(self._profile_path(), fresh)
        except Exception as exc:
            _LOG.debug("Offline owner-style clear failed: %s", exc)
        out = self._wrap_profile(fresh)
        self._last_payload = out
        return out

    def run_ai_distill(self, *, confirm_token_cost: bool = False, api_key: str = "", model: str = "") -> dict[str, Any]:
        est = _default_estimated_tokens()
        if confirm_token_cost is not True:
            return {"ok": False, "error": "confirmation_required", "estimatedTokens": est}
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
        return {"ok": False, "error": "sidecar_offline", "estimatedTokens": est}

    def run_ai_distill_async(
        self,
        callback: Callable[[dict[str, Any]], None],
        *,
        confirm_token_cost: bool = False,
        api_key: str = "",
        model: str = "",
    ) -> threading.Thread:
        """Non-blocking background wrapper around run_ai_distill() for UI callers."""
        def _worker() -> None:
            res = self.run_ai_distill(confirm_token_cost=confirm_token_cost, api_key=api_key, model=model)
            try:
                callback(res)
            except Exception as exc:
                _LOG.debug("run_ai_distill_async callback failed: %s", exc)

        t = threading.Thread(target=_worker, daemon=True, name="gcp-owner-style-distill")
        t.start()
        return t


# ---------------------------------------------------------------------------
# PowerTools real last-run usage reader (mirrors sidecar/powertoolsUsage.mjs)
# ---------------------------------------------------------------------------

_PT_MODEL_ALIASES: dict[str, str] = {
    "gemini-4-helium": "gemini-helium",
    "gemini-pro-orchestrator-neon": "gemini-4-neon",
    "orchestrator-neon": "gemini-4-neon",
}


def get_default_agy_powertools_data_dir() -> Path:
    env_dir = os.environ.get("AGY_POWERTOOLS_DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir)
    env_app = os.environ.get("ANTIGRAVITY_APP_DATA_DIR", "").strip()
    app_data = Path(env_app) if env_app else (Path.home() / ".gemini" / "antigravity")
    return app_data / "plugin_data" / "agy-powertools"


def _pt_stat_sig(path: Path) -> str:
    try:
        if not path.exists():
            return "missing"
        st = path.stat()
        return f"{st.st_mtime_ns}:{st.st_size}"
    except OSError:
        return "missing"


def _pt_non_neg_int(val: Any) -> int:
    try:
        n = float(val)
    except (TypeError, ValueError):
        return 0
    if not math.isfinite(n) or n <= 0:
        return 0
    return int(round(n))


def _pt_round6(val: Any) -> float:
    try:
        n = float(val)
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(n):
        return 0.0
    return round(n, 6)


def _pt_norm_model(raw: Any) -> str:
    s = str(raw or "").strip().lower()
    if not s:
        return ""
    s = re.sub(r"\([^)]*\)", " ", s)
    s = re.sub(r"[\s_]+", "-", s)
    s = re.sub(r"-+", "-", s).strip("-")
    return s


def _pt_model_candidates(raw_name: Any) -> list[str]:
    raw_str = str(raw_name or "").strip()
    base = _pt_norm_model(raw_str)
    if not base:
        return []
    out: list[str] = []

    def _push(v: str) -> None:
        if v and v not in out:
            out.append(v)

    _push(base)
    if base in _PT_MODEL_ALIASES:
        _push(_PT_MODEL_ALIASES[base])
    m = re.search(r"\(([^)]+)\)", raw_str)
    if m:
        inner = _pt_norm_model(m.group(1))
        if inner and inner not in ("xhigh", "high", "medium", "low", "orchestrator"):
            combo = f"{base}-{inner}"
            _push(combo)
            if combo in _PT_MODEL_ALIASES:
                _push(_PT_MODEL_ALIASES[combo])
            _push(inner)
    tier_re = re.compile(r"-(?:tiered-)?(?:xhigh|high|medium|low|orchestrator|preview|latest|exp|fast|[a-z])$", re.IGNORECASE)
    stripped = tier_re.sub("", base)
    _push(stripped)
    if stripped in _PT_MODEL_ALIASES:
        _push(_PT_MODEL_ALIASES[stripped])
    stripped2 = re.sub(r"-(?:xhigh|high|medium|low|orchestrator|[a-z])$", "", stripped, flags=re.IGNORECASE)
    _push(stripped2)
    for cand in list(out):
        if "-4-" in cand:
            _push(cand.replace("-4-", "-"))
    return out


def _pt_materialize_rate(rate: dict[str, Any], date_key: str) -> dict[str, Any] | None:
    eff = dict(rate)
    until = rate.get("until")
    nxt = rate.get("next")
    if isinstance(until, str) and re.match(r"^\d{4}-\d{2}-\d{2}$", until) and date_key and date_key >= until and isinstance(nxt, dict):
        eff.update(nxt)
    try:
        inp = float(eff["input"])
        outp = float(eff["output"])
    except (KeyError, TypeError, ValueError):
        return None
    if not (math.isfinite(inp) and math.isfinite(outp)):
        return None
    try:
        cache = float(eff["cache"]) if eff.get("cache") is not None else inp
    except (TypeError, ValueError):
        cache = inp
    try:
        cw = float(eff["cacheWrite"]) if eff.get("cacheWrite") is not None else inp
    except (TypeError, ValueError):
        cw = inp
    return {
        "model": str(rate.get("model") or ""),
        "input": inp,
        "output": outp,
        "cache": cache if math.isfinite(cache) else inp,
        "cacheWrite": cw if math.isfinite(cw) else inp,
    }


def _pt_resolve_rate(pricing_data: dict[str, Any] | None, *, model: str = "", response_model: str = "", ts_ms: float = 0.0) -> dict[str, Any] | None:
    rates = (pricing_data or {}).get("rates")
    if not isinstance(rates, list) or not rates:
        return None
    try:
        date_key = datetime.fromtimestamp((ts_ms or (time.time() * 1000.0)) / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d")
    except Exception:
        date_key = ""
    indexed = [(r, _pt_norm_model(r.get("model"))) for r in rates if isinstance(r, dict) and _pt_norm_model(r.get("model"))]
    cands: list[str] = []
    for c in (*_pt_model_candidates(response_model), *_pt_model_candidates(model)):
        if c not in cands:
            cands.append(c)
    for cand in cands:
        for r, norm in indexed:
            if norm == cand:
                return _pt_materialize_rate(r, date_key)
    by_len = sorted(indexed, key=lambda pair: len(pair[1]), reverse=True)
    for cand in cands:
        for r, norm in by_len:
            if cand.startswith(f"{norm}-") or cand.startswith(norm):
                return _pt_materialize_rate(r, date_key)
    for cand in cands:
        for kw in ("helium", "hydrogen", "neon", "carbon", "argon"):
            if kw in cand:
                for r, norm in by_len:
                    if kw in norm:
                        return _pt_materialize_rate(r, date_key)
    return None


def _pt_compute_cost(entry: dict[str, Any], pricing_data: dict[str, Any] | None, fx_rate: float | None, now_ms: float) -> dict[str, Any]:
    in_tok = _pt_non_neg_int(entry.get("inputTokens"))
    out_tok = _pt_non_neg_int(entry.get("outputTokens"))
    cr_tok = _pt_non_neg_int(entry.get("cacheReadTokens"))
    cw_tok = _pt_non_neg_int(entry.get("cacheWriteTokens"))
    # thinkingTokens is a subset of outputTokens in agy-powertools caches (no double-counting).
    th_tok = _pt_non_neg_int(entry.get("thinkingTokens"))
    resp_tok = _pt_non_neg_int(entry["responseTokens"]) if entry.get("responseTokens") is not None else max(0, out_tok - th_tok)
    total_tok = in_tok + out_tok + cr_tok + cw_tok
    try:
        ts_ms = float(entry.get("timestampMs") or 0.0)
    except (TypeError, ValueError):
        ts_ms = 0.0
    valid_ts = ts_ms if math.isfinite(ts_ms) and ts_ms > 0 else now_ms
    rate = _pt_resolve_rate(pricing_data, model=str(entry.get("model") or ""), response_model=str(entry.get("responseModel") or ""), ts_ms=valid_ts)
    pricing_source = "agy-powertools-pricing"
    is_fallback = False
    fallback_label = None
    if rate is None:
        try:
            dk = datetime.fromtimestamp(valid_ts / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d")
        except Exception:
            dk = ""
        ssot_rate = match_pricing_for_model(str(entry.get("responseModel") or entry.get("model") or ""), date_key=dk)
        if ssot_rate is None and entry.get("responseModel") and entry.get("model"):
            ssot_rate = match_pricing_for_model(str(entry.get("model") or ""), date_key=dk)
        if ssot_rate is not None:
            rate = ssot_rate
            pricing_source = str(ssot_rate.get("source") or "media/pricingTable.json")
            is_fallback = bool(ssot_rate.get("isFallback"))
            fallback_label = ssot_rate.get("fallbackLabel")
    usd_cost: float | None = None
    cny_cost: float | None = None
    if rate is not None:
        raw_usd = (in_tok * rate["input"] + out_tok * rate["output"] + cr_tok * rate["cache"] + cw_tok * rate["cacheWrite"]) / 1_000_000.0
        usd_cost = _pt_round6(raw_usd)
        if fx_rate is not None and fx_rate > 0:
            cny_cost = _pt_round6(raw_usd * fx_rate)
    return {
        "inputTokens": in_tok,
        "outputTokens": out_tok,
        "cacheReadTokens": cr_tok,
        "cacheWriteTokens": cw_tok,
        "thinkingTokens": th_tok,
        "responseTokens": resp_tok,
        "totalTokens": total_tok,
        "usdCost": usd_cost,
        "cnyCost": cny_cost,
        "pricingModel": rate["model"] if rate else None,
        "pricingMatched": bool(rate is not None and not is_fallback),
        "isFallback": is_fallback,
        "fallbackLabel": fallback_label,
        "pricingSource": pricing_source if rate else "unpriced",
    }


def _pt_sanitize_quota_bucket(bucket: Any) -> dict[str, Any] | None:
    if not isinstance(bucket, dict):
        return None
    try:
        frac = float(bucket.get("remainingFraction"))
    except (TypeError, ValueError):
        return None
    if not math.isfinite(frac):
        return None
    frac = max(0.0, min(1.0, frac))
    try:
        pct = round(float(bucket["remainingPercent"]), 1) if bucket.get("remainingPercent") is not None else round(frac * 100.0, 1)
    except (TypeError, ValueError):
        pct = round(frac * 100.0, 1)
    raw_reset = bucket.get("resetTimeMs") if bucket.get("resetTimeMs") is not None else bucket.get("resetAt")
    try:
        reset_ms = int(float(raw_reset)) if raw_reset is not None and float(raw_reset) > 0 else None
    except (TypeError, ValueError):
        reset_ms = None
    return {"fraction": frac, "percent": pct, "resetTimeMs": reset_ms}


def read_quota_snapshots_summary(data_dir: str | Path | None = None) -> dict[str, Any] | None:
    """Read sanitized freshest quota pools from agy-powertools quota-snapshots.json (strips email PII)."""
    base = Path(data_dir) if data_dir is not None else get_default_agy_powertools_data_dir()
    path = base / "quota-snapshots.json"
    try:
        if not path.exists():
            return None
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return None
        newest: dict[str, Any] | None = None
        newest_obs = -1.0
        for entry in raw.values():
            if not isinstance(entry, dict):
                continue
            try:
                obs = float(entry.get("observedAt") or 0.0)
            except (TypeError, ValueError):
                obs = 0.0
            if newest is None or obs > newest_obs:
                newest = entry
                newest_obs = obs
        if newest is None:
            return None
        out: dict[str, Any] = {
            "observedAt": int(newest_obs) if newest_obs > 0 else None,
            "gemini": {"5h": None, "weekly": None},
            "claude": {"5h": None, "weekly": None},
        }
        buckets = newest.get("buckets")
        if not isinstance(buckets, list):
            groups = newest.get("groups")
            buckets = [b for g in groups if isinstance(g, dict) for b in (g.get("buckets") or [])] if isinstance(groups, list) else []
        for b in buckets:
            if not isinstance(b, dict):
                continue
            bid = str(b.get("bucketId") or "").lower()
            win = str(b.get("window") or "").lower()
            gk = str(b.get("groupKey") or "").lower()
            pool = "gemini" if ("gemini" in bid or gk == "gemini") else ("claude" if ("3p" in bid or "claude" in bid or gk == "claude") else "")
            if not pool:
                continue
            wkey = "5h" if (win == "5h" or bid.endswith("-5h")) else ("weekly" if (win == "weekly" or bid.endswith("-weekly")) else "")
            if not wkey:
                continue
            clean = _pt_sanitize_quota_bucket(b)
            if clean is not None:
                out[pool][wkey] = clean
        return out
    except Exception as exc:
        log_exception_rate_limited(_LOG, "quota_snapshots_read", exc)
        return None


def _pt_unavailable(error: str, now_ms: float) -> dict[str, Any]:
    return {
        "available": False,
        "source": "agy-powertools",
        "error": str(error or "agy-powertools usage data unavailable"),
        "fxRate": None,
        "fxUpdatedAt": None,
        "pricingStatus": None,
        "pricingCheckedAt": None,
        "lastRun": None,
        "todaySummary": None,
        "conversationSummary": None,
        "quota": None,
        "updatedAt": int(round(now_ms)),
    }


def _pt_is_valid_entry(entry: Any) -> bool:
    if not isinstance(entry, dict):
        return False
    st = str(entry.get("status") or "").lower()
    if st == "error":
        return False
    return (
        _pt_non_neg_int(entry.get("inputTokens"))
        + _pt_non_neg_int(entry.get("outputTokens"))
        + _pt_non_neg_int(entry.get("cacheReadTokens"))
        + _pt_non_neg_int(entry.get("cacheWriteTokens"))
    ) > 0


def _pt_empty_summary(**extra: Any) -> dict[str, Any]:
    return {
        **extra,
        "runCount": 0,
        "inputTokens": 0,
        "outputTokens": 0,
        "cacheReadTokens": 0,
        "cacheWriteTokens": 0,
        "thinkingTokens": 0,
        "totalTokens": 0,
        "usdCost": 0.0,
        "cnyCost": None,
        "unpricedRuns": 0,
    }


def _pt_acc_summary(target: dict[str, Any], info: dict[str, Any]) -> None:
    target["runCount"] += 1
    for k in ("inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "thinkingTokens", "totalTokens"):
        target[k] += info[k]
    if info["usdCost"] is not None:
        target["usdCost"] += info["usdCost"]
    else:
        target["unpricedRuns"] += 1
    if info["cnyCost"] is not None:
        target["cnyCost"] = (target["cnyCost"] or 0.0) + info["cnyCost"]


def read_powertools_usage_snapshot(
    data_dir: str | Path | None = None,
    *,
    now_ms: float | None = None,
) -> dict[str, Any]:
    """Read-only Python fallback parser matching sidecar/powertoolsUsage.mjs contract."""
    ts_now = float(now_ms if now_ms is not None else time.time() * 1000.0)
    base = Path(data_dir) if data_dir is not None else get_default_agy_powertools_data_dir()
    if not base.exists():
        return _pt_unavailable("agy-powertools data directory not found", ts_now)
    usage_path = base / "usage-history-cache.json"
    db_path = base / "db-events-cache.json"
    pricing_data: dict[str, Any] | None = None
    fx_rate: float | None = None
    fx_updated_at: int | None = None
    try:
        if (base / "pricing.json").exists():
            raw_p = json.loads((base / "pricing.json").read_text(encoding="utf-8"))
            pricing_data = raw_p if isinstance(raw_p, dict) else None
    except Exception as exc:
        log_exception_rate_limited(_LOG, "pt_pricing_read", exc)
        pricing_data = None
    try:
        if (base / "fx-rate.json").exists():
            raw_fx = json.loads((base / "fx-rate.json").read_text(encoding="utf-8"))
            if isinstance(raw_fx, dict):
                cand_fx = raw_fx.get("usdToCny") if raw_fx.get("usdToCny") is not None else (raw_fx.get("rate") if raw_fx.get("rate") is not None else (raw_fx.get("rates") or {}).get("CNY"))
                fval = float(cand_fx) if cand_fx is not None else 0.0
                fx_rate = fval if math.isfinite(fval) and fval > 0 else None
                raw_ts = raw_fx.get("updatedAt")
                fx_updated_at = int(float(raw_ts)) if raw_ts is not None and float(raw_ts) > 0 else None
    except Exception as exc:
        log_exception_rate_limited(_LOG, "pt_fx_read", exc)
        fx_rate = None
    quota = read_quota_snapshots_summary(base)
    entries: list[dict[str, Any]] | None = None
    source_file = "usage-history-cache.json"
    try:
        if usage_path.exists():
            parsed = json.loads(usage_path.read_text(encoding="utf-8"))
            if isinstance(parsed, list):
                entries = parsed
    except Exception as exc:
        log_exception_rate_limited(_LOG, "pt_usage_cache_read", exc)
        entries = None
    if not entries:
        try:
            if db_path.exists():
                db_raw = json.loads(db_path.read_text(encoding="utf-8"))
                files = db_raw.get("files") if isinstance(db_raw, dict) else None
                if isinstance(files, dict):
                    ext = [ev for f in files.values() if isinstance(f, dict) for ev in (f.get("events") or []) if isinstance(ev, dict)]
                    if ext:
                        entries = ext
                        source_file = "db-events-cache.json"
        except Exception as exc:
            log_exception_rate_limited(_LOG, "pt_db_cache_read", exc)
            entries = None
    if not entries:
        snap = _pt_unavailable("usage history cache missing, empty, or unreadable", ts_now)
        snap.update({"fxRate": fx_rate, "fxUpdatedAt": fx_updated_at, "pricingStatus": (pricing_data or {}).get("status"), "pricingCheckedAt": (pricing_data or {}).get("checkedAt"), "quota": quota})
        return snap
    latest: dict[str, Any] | None = None
    latest_ts = -1e18
    for entry in entries:
        if not _pt_is_valid_entry(entry):
            continue
        try:
            ets = float(entry.get("timestampMs") or 0.0)
        except (TypeError, ValueError):
            ets = 0.0
        if latest is None or ets > latest_ts:
            latest = entry
            latest_ts = ets
    if latest is None:
        snap = _pt_unavailable("no completed invocations with tokens found", ts_now)
        snap.update({"fxRate": fx_rate, "fxUpdatedAt": fx_updated_at, "pricingStatus": (pricing_data or {}).get("status"), "pricingCheckedAt": (pricing_data or {}).get("checkedAt"), "quota": quota})
        return snap
    last_cost = _pt_compute_cost(latest, pricing_data, fx_rate, ts_now)
    last_ts = int(round(latest_ts)) if latest_ts > 0 else int(round(ts_now))
    cid = str(latest.get("conversationId") or "").strip()
    today_key = datetime.fromtimestamp(ts_now / 1000.0).strftime("%Y-%m-%d")
    today_sum = _pt_empty_summary(date=today_key)
    conv_sum = _pt_empty_summary(conversationId=cid) if cid else None
    for entry in entries:
        if not _pt_is_valid_entry(entry):
            continue
        try:
            ets = float(entry.get("timestampMs") or 0.0)
        except (TypeError, ValueError):
            ets = 0.0
        is_today = ets > 0 and datetime.fromtimestamp(ets / 1000.0).strftime("%Y-%m-%d") == today_key
        in_conv = bool(cid and str(entry.get("conversationId") or "").strip() == cid)
        if not is_today and not in_conv:
            continue
        cinfo = _pt_compute_cost(entry, pricing_data, fx_rate, ts_now)
        if is_today:
            _pt_acc_summary(today_sum, cinfo)
        if in_conv and conv_sum is not None:
            _pt_acc_summary(conv_sum, cinfo)
    today_sum["usdCost"] = _pt_round6(today_sum["usdCost"])
    if today_sum["cnyCost"] is not None:
        today_sum["cnyCost"] = _pt_round6(today_sum["cnyCost"])
    if conv_sum is not None:
        conv_sum["usdCost"] = _pt_round6(conv_sum["usdCost"])
        if conv_sum["cnyCost"] is not None:
            conv_sum["cnyCost"] = _pt_round6(conv_sum["cnyCost"])
    return {
        "available": True,
        "source": "agy-powertools",
        "sourceFile": source_file,
        "error": None,
        "fxRate": fx_rate,
        "fxUpdatedAt": fx_updated_at,
        "pricingStatus": (pricing_data or {}).get("status"),
        "pricingCheckedAt": (pricing_data or {}).get("checkedAt"),
        "lastRun": {
            "id": str(latest.get("id") or f"{cid}:{latest.get('stepIndex', last_ts)}"),
            "conversationId": cid or None,
            "stepIndex": int(latest["stepIndex"]) if isinstance(latest.get("stepIndex"), (int, float)) else None,
            "model": str(latest.get("model") or latest.get("responseModel") or "unknown"),
            "responseModel": str(latest.get("responseModel") or ""),
            "pricingModel": last_cost["pricingModel"],
            "pricingMatched": last_cost["pricingMatched"],
            "pricingSource": last_cost["pricingSource"],
            "timestamp": datetime.fromtimestamp(last_ts / 1000.0, tz=timezone.utc).isoformat().replace("+00:00", "Z"),
            "timestampMs": last_ts,
            **{k: last_cost[k] for k in ("inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "thinkingTokens", "responseTokens", "totalTokens", "usdCost", "cnyCost")},
            "fxRate": fx_rate,
            "durationMs": int(round(float(latest["durationMs"]))) if isinstance(latest.get("durationMs"), (int, float)) else None,
            "ttftMs": int(round(float(latest["ttftMs"]))) if isinstance(latest.get("ttftMs"), (int, float)) else None,
            "tps": float(latest["tps"]) if isinstance(latest.get("tps"), (int, float)) else None,
            "cacheHitPercent": float(latest["cacheHitPercent"]) if isinstance(latest.get("cacheHitPercent"), (int, float)) else None,
            "status": str(latest.get("status") or "success"),
            "source": str(latest.get("source") or "agy-powertools"),
        },
        "todaySummary": today_sum,
        "conversationSummary": conv_sum,
        "quota": quota,
        "updatedAt": int(round(ts_now)),
    }


class PowerToolsUsageStore:
    """Fetches lastRunUsage from sidecar GET /api/powertools-usage with read-only local fallback."""

    def __init__(self, data_dir: Path | None = None, agy_data_dir: Path | None = None, sidecar_url: str | None = None) -> None:
        self.data_dir = Path(data_dir) if data_dir is not None else default_plugin_data_dir()
        self.agy_data_dir = Path(agy_data_dir) if agy_data_dir is not None else get_default_agy_powertools_data_dir()
        self._explicit_url = sidecar_url.rstrip("/") if sidecar_url else None
        self._cached: dict[str, Any] | None = None
        self._last_stamp = ""
        self._last_fetch_at = -10.0

    def _stamp(self) -> str:
        return "|".join(
            _pt_stat_sig(self.agy_data_dir / fn)
            for fn in ("usage-history-cache.json", "db-events-cache.json", "pricing.json", "fx-rate.json", "quota-snapshots.json")
        )

    def cached_snapshot(self) -> dict[str, Any]:
        return self._cached if self._cached is not None else _pt_unavailable("not loaded yet", time.time() * 1000.0)

    def fetch(self, *, force: bool = False) -> dict[str, Any]:
        now_m = time.monotonic()
        stamp = self._stamp()
        if not force and self._cached is not None and stamp == self._last_stamp and (now_m - self._last_fetch_at) < 5.0:
            return self._cached
        self._last_fetch_at = now_m
        self._last_stamp = stamp
        api_base = discover_sidecar_api_base(self.data_dir, self._explicit_url)
        headers = build_sidecar_auth_headers(json_content=False, data_dir=self.data_dir, target_url=api_base)
        for path in ("/api/powertools-usage", "/api/state"):
            try:
                req = urllib.request.Request(f"{api_base}{path}", headers=headers, method="GET")
                with urllib.request.urlopen(req, timeout=0.35) as resp:
                    parsed = json.loads(resp.read().decode("utf-8"))
                if not isinstance(parsed, dict):
                    continue
                if path == "/api/state":
                    snap = parsed.get("lastRunUsage")
                    if isinstance(snap, dict) and "available" in snap:
                        self._cached = snap
                        return snap
                elif parsed.get("ok") and "available" in parsed:
                    snap = {k: v for k, v in parsed.items() if k != "ok"}
                    self._cached = snap
                    return snap
            except Exception:
                continue
        snap = read_powertools_usage_snapshot(self.agy_data_dir)
        self._cached = snap
        return snap

    def fetch_async(self, callback: Callable[[dict[str, Any]], None]) -> threading.Thread:
        def _worker() -> None:
            res = self.fetch()
            try:
                callback(res)
            except (RuntimeError, ReferenceError):
                pass
            except Exception as exc:
                _LOG.debug("powertools usage fetch_async callback failed: %s", exc)

        t = threading.Thread(target=_worker, daemon=True, name="gcp-powertools-usage-fetch")
        t.start()
        return t
