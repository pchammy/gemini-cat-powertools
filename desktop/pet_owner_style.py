"""Agent status, quota snapshot reader, conversation jump, and OwnerStyleStore extracted from pet_core.py."""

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

from pet_core import (SHARED_RULES, _LOG, ctypes)
from pet_platform import (default_plugin_data_dir, write_json_atomic)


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
        fresh["autoDistillEnabled"] = bool(fresh["aiDistillEnabled"] and cur.get("autoDistillEnabled", False))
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
