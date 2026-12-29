"""Project feature roadmap store and starry glass popup for Gemini Cat Desktop Pet."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable

from PyQt6.QtCore import QRectF, Qt, pyqtSignal
from PyQt6.QtGui import (
    QColor,
    QFont,
    QLinearGradient,
    QPainter,
    QPainterPath,
    QPen,
)
from PyQt6.QtWidgets import (
    QApplication,
    QComboBox,
    QFrame,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QTextEdit,
    QVBoxLayout,
    QWidget,
)

from pet_core import resolve_language
from pet_platform import (
    build_sidecar_auth_headers,
    default_plugin_data_dir,
    discover_sidecar_api_base,
    get_ui_font_family,
    log_exception_rate_limited,
    write_json_atomic,
)

_LOG = logging.getLogger("gemini_cat.roadmap")
_SIMPLE_MD_FILENAME_RE = re.compile(r"^[A-Za-z0-9._-]+\.md$")
_POSIX_FORBIDDEN_DIRS = (
    "/etc", "/bin", "/sbin", "/usr", "/lib", "/lib64", "/var", "/proc", "/sys", "/dev", "/boot", "/root",
)


def _safe_realpath(path: Path | str) -> Path:
    try:
        return Path(os.path.realpath(str(path)))
    except OSError:
        return Path(os.path.abspath(str(path)))


def _norm_cmp_path(path: Path | str) -> str:
    s = str(_safe_realpath(path))
    return s.lower() if os.name == "nt" else s


def _is_path_inside(parent_dir: Path | str, candidate_path: Path | str) -> bool:
    norm_p = _norm_cmp_path(parent_dir)
    norm_c = _norm_cmp_path(candidate_path)
    sep = os.sep
    return norm_c == norm_p or norm_c.startswith(norm_p if norm_p.endswith(sep) else norm_p + sep)


def _forbidden_roadmap_dirs() -> tuple[set[str], tuple[str, ...]]:
    """Return (exact_only_forbidden, prefix_forbidden) canonical normalized paths (S5)."""
    exact: set[str] = set()
    prefixes: list[str] = []
    home = Path.home()
    exact.add(_norm_cmp_path(home))
    exact.add(_norm_cmp_path(home.parent if os.name == "nt" else "/home"))
    if os.name == "nt":
        exact.add(_norm_cmp_path("C:\\Users"))
        for env_key in ("WINDIR", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "APPDATA", "LOCALAPPDATA"):
            val = os.environ.get(env_key, "").strip()
            if val:
                prefixes.append(_norm_cmp_path(val))
        windir = os.environ.get("WINDIR", "").strip()
        if windir:
            prefixes.append(_norm_cmp_path(Path(windir) / "System32"))
    else:
        exact.add(_norm_cmp_path("/home"))
        for sys_dir in _POSIX_FORBIDDEN_DIRS:
            prefixes.append(_norm_cmp_path(sys_dir))
    return exact, tuple(dict.fromkeys(prefixes))


def _is_forbidden_roadmap_root(dir_path: Path) -> bool:
    real = _safe_realpath(dir_path)
    # Reject bare drive/root (e.g. C:\ or /).
    if real == real.parent:
        return True
    norm = _norm_cmp_path(real)
    tmp_real = _safe_realpath(tempfile.gettempdir())
    tmp_norm = _norm_cmp_path(tmp_real)
    sep = os.sep
    # Forbid bare system temp root itself, but carve out proper subdirectories
    # (mirrors sidecar/featureRoadmap.mjs Option B so Temp-dir unit tests work while LOCALAPPDATA stays blocked).
    if norm == tmp_norm:
        return True
    if norm.startswith(tmp_norm if tmp_norm.endswith(sep) else tmp_norm + sep):
        return False
    exact, prefixes = _forbidden_roadmap_dirs()
    if norm in exact:
        return True
    for pref in prefixes:
        if norm == pref or norm.startswith(pref if pref.endswith(sep) else pref + sep):
            return True
    return False


def _parse_env_roots(*env_names: str) -> list[Path]:
    out: list[Path] = []
    sep = ";" if os.name == "nt" else ":"
    for name in env_names:
        raw = os.environ.get(name, "").strip()
        if not raw:
            continue
        for part in raw.replace(",", sep).split(sep):
            s = part.strip()
            if not s:
                continue
            p = Path(s)
            if p.is_absolute() and p.is_dir():
                real = _safe_realpath(p)
                if not _is_forbidden_roadmap_root(real) and real not in out:
                    out.append(real)
    return out


def _validate_md_export_target(dir_path: Path, filename: str) -> Path | None:
    if not _SIMPLE_MD_FILENAME_RE.match(filename) or ".." in filename or "/" in filename or "\\" in filename:
        return None
    base_real = _safe_realpath(dir_path)
    target = base_real / filename
    if os.path.islink(str(target)):
        return None
    target_real = _safe_realpath(target)
    if not _is_path_inside(base_real, target_real) or target_real.parent != base_real:
        return None
    return target

ROADMAP_FILENAME = ".feature-roadmap.json"
ROADMAP_REGISTRY_FILENAME = "roadmap-registry.json"
ROADMAP_MD_FILENAME = "ROADMAP.md"
VALID_STATUSES = ("todo", "doing", "blocked", "done")
SKIP_SCAN_DIRS = {
    "node_modules", ".git", ".hg", ".svn", "dist", "out", "build",
    "__pycache__", ".pytest_cache", ".venv", "venv", ".cache", "tmp",
    "_archive_refs", "exports",
}
DEFAULT_LAYERS = [
    {"id": "data", "label": "数据来源层", "labelEn": "Data Sources"},
    {"id": "feature", "label": "功能层", "labelEn": "Features"},
    {"id": "ui", "label": "UI 呈现层", "labelEn": "UI Layer"},
]
STATUS_LABELS = {
    "todo": ("待做", "Todo", "○"),
    "doing": ("进行中", "Doing", "◐"),
    "blocked": ("阻塞", "Blocked", "!"),
    "done": ("已完成", "Done", "✓"),
}
SOURCE_LABELS = {
    "public": ("公开数据", "Public"),
    "field": ("实地踩点", "Field"),
    "design": ("设计/研发", "Design"),
}

_UI_FONT_FAMILY = get_ui_font_family()
_UI_FONT_CSS = f'"{_UI_FONT_FAMILY}", "PingFang SC", "Noto Sans CJK SC", sans-serif'


def _slug_id(raw: Any, fallback: str = "item") -> str:
    s = re.sub(r"[^a-z0-9\u4e00-\u9fff_-]+", "-", str(raw or "").lower()).strip("-")[:48]
    return s or fallback


def _build_project_id(dir_path: Path) -> str:
    real = str(dir_path.resolve())
    norm = real.lower() if os.name == "nt" else real
    digest = hashlib.sha1(norm.encode("utf-8")).hexdigest()[:8]
    return f"{_slug_id(dir_path.name, 'proj')}-{digest}"


def _norm_status(raw: Any) -> str:
    s = str(raw or "").strip().lower()
    if s in ("in_progress", "wip", "active"):
        return "doing"
    if s in ("open", "pending"):
        return "todo"
    if s in ("complete", "completed", "resolved"):
        return "done"
    return s if s in VALID_STATUSES else "todo"


def _compute_summary(layers: list[dict[str, Any]], items: list[dict[str, Any]]) -> dict[str, Any]:
    counts: dict[str, Any] = {"total": len(items), "todo": 0, "doing": 0, "blocked": 0, "done": 0, "pct": 0}
    by_layer: dict[str, dict[str, Any]] = {
        l["id"]: {"id": l["id"], "label": l["label"], "labelEn": l["labelEn"], "total": 0, "todo": 0, "doing": 0, "blocked": 0, "done": 0, "pct": 0}
        for l in layers
    }
    for it in items:
        st = _norm_status(it.get("status"))
        counts[st] += 1
        lid = str(it.get("layer") or "feature")
        if lid not in by_layer:
            by_layer[lid] = {"id": lid, "label": lid, "labelEn": lid, "total": 0, "todo": 0, "doing": 0, "blocked": 0, "done": 0, "pct": 0}
        by_layer[lid]["total"] += 1
        by_layer[lid][st] += 1
    counts["pct"] = round((counts["done"] / counts["total"]) * 100) if counts["total"] else 0
    for b in by_layer.values():
        b["pct"] = round((b["done"] / b["total"]) * 100) if b["total"] else 0
    counts["byLayer"] = by_layer
    return counts


def _normalize_doc(raw: Any, fallback_project: str = "project") -> dict[str, Any]:
    doc = raw if isinstance(raw, dict) else {}
    raw_items = doc.get("items") if isinstance(doc.get("items"), list) else []
    raw_layers = doc.get("layers") if isinstance(doc.get("layers"), list) and doc.get("layers") else DEFAULT_LAYERS
    layers: list[dict[str, str]] = []
    seen_layers: set[str] = set()
    for l in raw_layers:
        if not isinstance(l, dict):
            continue
        lid = _slug_id(l.get("id") or l.get("label") or l.get("labelEn"), "")
        if not lid or lid in seen_layers:
            continue
        seen_layers.add(lid)
        lbl = str(l.get("label") or lid).strip()[:40] or lid
        layers.append({"id": lid, "label": lbl, "labelEn": str(l.get("labelEn") or lbl).strip()[:40] or lbl})
    if not layers:
        layers = [dict(x) for x in DEFAULT_LAYERS]
    items: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    now_ms = int(time.time() * 1000)
    for entry in raw_items:
        if not isinstance(entry, dict):
            continue
        title = str(entry.get("title") or entry.get("text") or "").strip()[:80]
        if not title:
            continue
        lid = _slug_id(entry.get("layer"), layers[0]["id"])
        if lid not in seen_layers:
            seen_layers.add(lid)
            layers.append({"id": lid, "label": lid, "labelEn": lid})
        iid = str(entry.get("id") or "").strip()[:48] or f"rm-{hashlib.sha1(f'{lid}:{title}'.encode('utf-8')).hexdigest()[:8]}"
        if iid in seen_ids:
            continue
        seen_ids.add(iid)
        src = str(entry.get("dataSource") or "").strip().lower()
        if src not in ("", "public", "field", "design"):
            src = ""
        try:
            prio = max(1, min(3, int(round(float(entry.get("priority", 2))))))
        except (TypeError, ValueError):
            prio = 2
        detail = str(entry.get("detail") or "").strip()[:400]
        target = str(entry.get("target") or "").strip()[:64]
        prompt = str(entry.get("prompt") or "").strip()[:480] or f"请帮我推进项目功能清单中的这一项：{title}{f'（涉及 {target}）' if target else ''}。{f'具体要求：{detail}' if detail else ''}"
        items.append({
            "id": iid,
            "layer": lid,
            "status": _norm_status(entry.get("status")),
            "priority": prio,
            "dataSource": src,
            "title": title,
            "detail": detail,
            "target": target,
            "prompt": prompt,
            "updatedAtMs": int(entry.get("updatedAtMs") or now_ms),
        })
    project = str(doc.get("project") or fallback_project).strip()[:64] or "project"
    name = str(doc.get("name") or project).strip()[:80] or project
    return {
        "version": 1,
        "project": project,
        "name": name,
        "nameEn": str(doc.get("nameEn") or name).strip()[:80] or name,
        "storyline": str(doc.get("storyline") or "").strip()[:180],
        "uiDirection": str(doc.get("uiDirection") or "").strip()[:180],
        "updatedAtMs": int(doc.get("updatedAtMs") or now_ms),
        "layers": layers,
        "items": items,
    }


def render_roadmap_markdown(project: dict[str, Any]) -> str:
    sum_info = project.get("summary") or _compute_summary(project.get("layers") or [], project.get("items") or [])
    badge = {"done": "[x]", "doing": "[~]", "blocked": "[!]", "todo": "[ ]"}
    lines = [
        f"# {project.get('name', project.get('project', 'Project'))}",
        "",
        "> 只读快照：由 `.feature-roadmap.json` 自动导出，请勿直接编辑本文件；修改请通过 Gemini Cat「项目功能清单」或直接编辑 `.feature-roadmap.json`。",
        "",
    ]
    if project.get("storyline"):
        lines.append(f"- **范围与叙事**：{project['storyline']}")
    if project.get("uiDirection"):
        lines.append(f"- **UI 风格方向**：{project['uiDirection']}")
    lines.append(
        f"- **总体进度**：{sum_info['done']}/{sum_info['total']} 已完成（{sum_info['pct']}%）"
        f" · 进行中 {sum_info['doing']} · 阻塞 {sum_info['blocked']} · 待做 {sum_info['todo']}"
    )
    lines.append("")
    for layer in project.get("layers") or []:
        ls = (sum_info.get("byLayer") or {}).get(layer["id"]) or {"done": 0, "total": 0, "pct": 0}
        lines.append(f"## {layer['label']}（{ls['done']}/{ls['total']} · {ls['pct']}%）")
        lines.append("")
        group = [it for it in (project.get("items") or []) if it.get("layer") == layer["id"]]
        if not group:
            lines.extend(["_（暂无条目）_", ""])
            continue
        for it in group:
            tags = [f"P{max(0, int(it.get('priority', 2)) - 1)}"]
            src = it.get("dataSource") or ""
            if src in SOURCE_LABELS:
                tags.append(SOURCE_LABELS[src][0])
            if it.get("target"):
                tags.append(f"`{it['target']}`")
            suffix = " · 进行中" if it["status"] == "doing" else (" · 阻塞" if it["status"] == "blocked" else "")
            lines.append(f"- {badge.get(it['status'], '[ ]')} **{it['title']}**（{' · '.join(tags)}{suffix}）")
            if it.get("detail"):
                lines.append(f"  - {it['detail']}")
        lines.append("")
    return "\n".join(lines)


class FeatureRoadmapStore:
    """Syncs project .feature-roadmap.json files via Sidecar HTTP API with atomic disk fallback."""

    def __init__(self, data_dir: Path | None = None, sidecar_url: str | None = None) -> None:
        self.data_dir = Path(data_dir) if data_dir is not None else default_plugin_data_dir()
        self._explicit_url = sidecar_url.rstrip("/") if sidecar_url else None
        self._last_payload: dict[str, Any] = {"ok": True, "roots": [], "projects": [], "updatedAtMs": 0}

    def _registry_path(self) -> Path:
        return self.data_dir / ROADMAP_REGISTRY_FILENAME

    def _discover_api_base(self) -> str:
        return discover_sidecar_api_base(self.data_dir, self._explicit_url)

    def _auth_headers(self, target_url: str | None = None) -> dict[str, str]:
        return build_sidecar_auth_headers(json_content=True, data_dir=self.data_dir, target_url=target_url)

    def _http_json(self, method: str, path: str, body: dict[str, Any] | None = None, timeout: float = 0.8) -> tuple[int, dict[str, Any] | None]:
        base = self._discover_api_base()
        url = f"{base}{path}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(url, data=data, headers=self._auth_headers(target_url=base), method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                parsed = json.loads(resp.read().decode("utf-8"))
                return int(resp.status), parsed if isinstance(parsed, dict) else None
        except urllib.error.HTTPError as exc:
            try:
                parsed = json.loads(exc.read().decode("utf-8"))
            except Exception as parse_exc:
                log_exception_rate_limited(_LOG, "roadmap_http_err_body", parse_exc)
                parsed = None
            return int(exc.code), parsed if isinstance(parsed, dict) else None
        except Exception as exc:
            log_exception_rate_limited(_LOG, "roadmap_http", exc)
            return 0, None

    def _read_registry_dirs(self) -> tuple[list[Path], list[Path]]:
        roots: list[Path] = _parse_env_roots("GCP_ROADMAP_ALLOWED_ROOTS", "GCP_WORKSPACE_ROOTS")
        projects: list[Path] = []
        rp = self._registry_path()
        if rp.exists():
            try:
                raw = json.loads(rp.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    for r in raw.get("roots") or []:
                        p = Path(str(r))
                        if p.is_absolute() and p.is_dir():
                            rp_res = _safe_realpath(p)
                            if not _is_forbidden_roadmap_root(rp_res) and rp_res not in roots:
                                roots.append(rp_res)
                    for pr in raw.get("projects") or []:
                        p = Path(str(pr))
                        if p.is_absolute() and p.is_dir():
                            pp_res = _safe_realpath(p)
                            if not _is_forbidden_roadmap_root(pp_res) and pp_res not in projects:
                                projects.append(pp_res)
            except Exception as exc:
                log_exception_rate_limited(_LOG, "roadmap_registry_read", exc, level=logging.WARNING)
        return roots, projects

    def _allowed_roots_for_register(self, extra_roots: list[Path] | None = None) -> list[Path]:
        strict = _parse_env_roots("GCP_ROADMAP_ALLOWED_ROOTS")
        if strict:
            return strict
        out: list[Path] = _parse_env_roots("GCP_WORKSPACE_ROOTS")
        for extra in extra_roots or []:
            if extra.is_absolute() and extra.is_dir():
                real = _safe_realpath(extra)
                if not _is_forbidden_roadmap_root(real) and real not in out:
                    out.append(real)
        reg_roots, reg_projects = self._read_registry_dirs()
        for cand in (*reg_roots, *reg_projects):
            if cand not in out:
                out.append(cand)
        return out

    def _scan_disk(self) -> dict[str, Any]:
        roots, explicit_projects = self._read_registry_dirs()
        found: dict[str, Path] = {}

        def _add(d: Path, anchor: Path | None = None) -> None:
            fp = d / ROADMAP_FILENAME
            if not fp.is_file() or os.path.islink(str(fp)):
                return
            real = _safe_realpath(d)
            if _is_forbidden_roadmap_root(real):
                return
            if anchor is not None and not _is_path_inside(anchor, real):
                return
            key = str(real).lower() if os.name == "nt" else str(real)
            if key not in found:
                found[key] = real

        for p in explicit_projects:
            _add(p)

        def _walk(d: Path, depth: int, anchor: Path) -> None:
            if len(found) >= 32:
                return
            _add(d, anchor=anchor)
            if depth >= 2:
                return
            try:
                for ent in sorted(d.iterdir(), key=lambda x: x.name.lower()):
                    if not ent.is_dir() or os.path.islink(str(ent)):
                        continue
                    if ent.name in SKIP_SCAN_DIRS or ent.name.startswith("."):
                        continue
                    if not _is_path_inside(anchor, ent):
                        continue
                    _walk(ent, depth + 1, anchor)
                    if len(found) >= 32:
                        return
            except OSError:
                return

        for r in roots:
            _walk(r, 0, r)

        projects: list[dict[str, Any]] = []
        latest = 0
        for d in sorted(found.values(), key=lambda x: str(x)):
            fp = d / ROADMAP_FILENAME
            try:
                raw = json.loads(fp.read_text(encoding="utf-8"))
                doc = _normalize_doc(raw, d.name)
                summary = _compute_summary(doc["layers"], doc["items"])
                mtime_ms = max(doc["updatedAtMs"], int(fp.stat().st_mtime * 1000))
                latest = max(latest, mtime_ms)
                projects.append({
                    "projectId": _build_project_id(d),
                    "dirPath": str(d),
                    "filePath": str(fp),
                    "mtimeMs": mtime_ms,
                    **doc,
                    "summary": summary,
                })
            except Exception as exc:
                log_exception_rate_limited(_LOG, f"roadmap_read:{fp.name}", exc, level=logging.WARNING)
                continue
        return {
            "ok": True,
            "roots": [str(r) for r in roots],
            "projects": projects,
            "updatedAtMs": latest or int(time.time() * 1000),
        }

    def cached_payload(self) -> dict[str, Any]:
        return self._last_payload

    def fetch(self) -> dict[str, Any]:
        code, payload = self._http_json("GET", "/api/roadmap", timeout=0.5)
        if 200 <= code < 300 and isinstance(payload, dict) and isinstance(payload.get("projects"), list):
            self._last_payload = payload
            return payload
        payload = self._scan_disk()
        self._last_payload = payload
        return payload

    def fetch_async(self, callback: Callable[[dict[str, Any]], None]) -> threading.Thread:
        def _worker() -> None:
            res = self.fetch()
            try:
                callback(res)
            except Exception as exc:
                log_exception_rate_limited(_LOG, "roadmap_fetch_cb", exc)

        t = threading.Thread(target=_worker, daemon=True, name="gcp-roadmap-fetch")
        t.start()
        return t

    def _mutate_disk(self, project_id: str, mutator: Callable[[dict[str, Any]], dict[str, Any]]) -> dict[str, Any]:
        cur_data = self._scan_disk()
        match = next((p for p in cur_data["projects"] if p["projectId"] == project_id or p["project"].lower() == project_id.lower()), None)
        if match is None:
            raise ValueError(f"Roadmap project not found: {project_id}")
        fp = Path(match["filePath"])
        doc = _normalize_doc(json.loads(fp.read_text(encoding="utf-8")), Path(match["dirPath"]).name)
        nxt = mutator(doc)
        nxt["updatedAtMs"] = int(time.time() * 1000)
        cleaned = _normalize_doc(nxt, Path(match["dirPath"]).name)
        write_json_atomic(fp, cleaned)
        out = self._scan_disk()
        self._last_payload = out
        return out

    def register_root(
        self,
        dir_path: str,
        *,
        require_allowlist: bool = False,
        extra_roots: list[Path] | None = None,
    ) -> dict[str, Any]:
        code, payload = self._http_json("POST", "/api/roadmap/register", body={"path": dir_path}, timeout=0.8)
        if 200 <= code < 300 and isinstance(payload, dict) and isinstance(payload.get("projects"), list):
            self._last_payload = payload
            return payload
        if 400 <= code < 500 and isinstance(payload, dict) and payload.get("error"):
            return {"ok": False, **payload}
        p = Path(str(dir_path or "").strip())
        if not p.is_absolute() or not p.is_dir():
            return {"ok": False, "error": "Invalid absolute directory path"}
        real_path = _safe_realpath(p)
        if _is_forbidden_roadmap_root(real_path):
            return {"ok": False, "error": "Refusing OS, system, or bare home directory as roadmap root"}
        allowed = self._allowed_roots_for_register(extra_roots=extra_roots)
        if (require_allowlist or allowed) and not any(_is_path_inside(root, real_path) for root in allowed):
            return {"ok": False, "error": "Roadmap directory is outside allowed workspace roots"}
        real = str(real_path)
        rp = self._registry_path()
        cur = {"roots": [], "projects": []}
        if rp.exists():
            try:
                raw = json.loads(rp.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    cur = raw
            except Exception as exc:
                log_exception_rate_limited(_LOG, "roadmap_reg_update_read", exc, level=logging.WARNING)
        key = "projects" if (real_path / ROADMAP_FILENAME).is_file() else "roots"
        arr = list(cur.get(key) or [])
        if real not in arr:
            arr.append(real)
        cur[key] = arr
        write_json_atomic(rp, cur)
        out = self._scan_disk()
        self._last_payload = out
        return out

    def set_status(self, project_id: str, item_id: str, status: str) -> dict[str, Any]:
        code, payload = self._http_json("POST", "/api/roadmap/item/status", body={"projectId": project_id, "id": item_id, "status": status})
        if 200 <= code < 300 and isinstance(payload, dict) and isinstance(payload.get("projects"), list):
            self._last_payload = payload
            return payload
        def _upd(doc: dict[str, Any]) -> dict[str, Any]:
            for it in doc["items"]:
                if it["id"] == item_id:
                    it["status"] = _norm_status(status)
                    it["updatedAtMs"] = int(time.time() * 1000)
                    return doc
            raise ValueError(f"Item not found: {item_id}")
        return self._mutate_disk(project_id, _upd)

    def upsert_item(self, project_id: str, item: dict[str, Any]) -> dict[str, Any]:
        code, payload = self._http_json("POST", "/api/roadmap/item/upsert", body={"projectId": project_id, "item": item})
        if 200 <= code < 300 and isinstance(payload, dict) and isinstance(payload.get("projects"), list):
            self._last_payload = payload
            return payload
        title = str(item.get("title") or "").strip()[:80]
        if not title:
            raise ValueError("Item title is required")
        def _upd(doc: dict[str, Any]) -> dict[str, Any]:
            tid = str(item.get("id") or "").strip()
            now_ms = int(time.time() * 1000)
            for idx, prev in enumerate(doc["items"]):
                if tid and prev["id"] == tid:
                    merged = dict(prev)
                    merged.update({k: v for k, v in item.items() if k != "id"})
                    merged["title"] = title
                    merged["updatedAtMs"] = now_ms
                    if "prompt" not in item:
                        merged["prompt"] = ""
                    doc["items"][idx] = merged
                    return doc
            new_id = tid or f"rm-{hashlib.sha1(f'{now_ms}:{title}'.encode('utf-8')).hexdigest()[:8]}"
            created = dict(item)
            created["id"] = new_id
            created["title"] = title
            created["updatedAtMs"] = now_ms
            doc["items"].append(created)
            return doc
        return self._mutate_disk(project_id, _upd)

    def delete_item(self, project_id: str, item_id: str) -> dict[str, Any]:
        code, payload = self._http_json("POST", "/api/roadmap/item/delete", body={"projectId": project_id, "id": item_id})
        if 200 <= code < 300 and isinstance(payload, dict) and isinstance(payload.get("projects"), list):
            self._last_payload = payload
            return payload
        def _upd(doc: dict[str, Any]) -> dict[str, Any]:
            before = len(doc["items"])
            doc["items"] = [it for it in doc["items"] if it["id"] != item_id]
            if len(doc["items"]) == before:
                raise ValueError(f"Item not found: {item_id}")
            return doc
        return self._mutate_disk(project_id, _upd)

    def export_md(self, project_id: str, filename: str = ROADMAP_MD_FILENAME) -> dict[str, Any]:
        code, payload = self._http_json("POST", "/api/roadmap/export-md", body={"projectId": project_id})
        if 200 <= code < 300 and isinstance(payload, dict) and payload.get("ok"):
            return payload
        cur_data = self._scan_disk()
        match = next((p for p in cur_data["projects"] if p["projectId"] == project_id), None)
        if match is None:
            return {"ok": False, "error": "Project not found"}
        proj_dir = _safe_realpath(match["dirPath"])
        if _is_forbidden_roadmap_root(proj_dir):
            return {"ok": False, "error": "Refusing export inside forbidden directory"}
        out_path = _validate_md_export_target(proj_dir, str(filename or ROADMAP_MD_FILENAME))
        if out_path is None:
            return {"ok": False, "error": "Invalid or escaping markdown export path"}
        tmp = out_path.parent / f".{out_path.name}.{os.getpid()}.{time.monotonic_ns()}.tmp"
        try:
            tmp.write_text(render_roadmap_markdown(match), encoding="utf-8")
            os.replace(tmp, out_path)
        finally:
            if tmp.exists():
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass
        return {"ok": True, "projectId": project_id, "path": str(out_path), "filename": out_path.name}

    def read_incomplete_tasks_disk(self) -> list[dict[str, Any]]:
        fp = self.data_dir / "incomplete-tasks.json"
        if not fp.is_file():
            return []
        try:
            raw = json.loads(fp.read_text(encoding="utf-8"))
            items = raw.get("items") if isinstance(raw, dict) else []
            return [x for x in (items or []) if isinstance(x, dict)]
        except Exception as exc:
            log_exception_rate_limited(_LOG, "roadmap_incomplete_read", exc)
            return []

    def menu_count_suffix(self) -> str:
        projects = self._last_payload.get("projects") or []
        if not projects:
            return ""
        s = projects[0].get("summary") or {}
        tot = int(s.get("total") or 0)
        if tot <= 0:
            return ""
        return f" ({int(s.get('done') or 0)}/{tot})"


class RoadmapPopup(QWidget):
    """Starry glass Project Feature Roadmap popup synced with Sidecar / .feature-roadmap.json."""

    _fetched = pyqtSignal(dict)

    def __init__(self, store: FeatureRoadmapStore, *, language: str = "auto", parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._store = store
        self._language = language
        self._tab = "roadmap"  # roadmap | todo
        self._selected_project_id = ""
        self._status_filter = "all"
        self._layer_filter = "all"
        self._collapsed_layers: set[str] = set()
        self._confirm_delete_id = ""
        self._editing_item: dict[str, Any] | None = None
        self._feedback = ""
        self._payload: dict[str, Any] = store.cached_payload()
        self._incomplete_items: list[dict[str, Any]] = []
        self._fetched.connect(self._on_fetched)

        self.setWindowFlags(Qt.WindowType.Tool | Qt.WindowType.FramelessWindowHint | Qt.WindowType.WindowStaysOnTopHint)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setFixedWidth(410)
        self.setMaximumHeight(640)

        root = QVBoxLayout(self)
        root.setContentsMargins(14, 12, 14, 12)
        root.setSpacing(6)

        hdr = QHBoxLayout()
        self._title_lbl = QLabel()
        self._title_lbl.setStyleSheet(f"color:#312e81;font-family:{_UI_FONT_CSS};font-size:13px;font-weight:700;")
        self._refresh_btn = self._mk_btn("↻", small=True)
        self._refresh_btn.clicked.connect(lambda: self.refresh(fetch=True))
        self._close_btn = self._mk_btn("×", small=True)
        self._close_btn.clicked.connect(self.hide)
        hdr.addWidget(self._title_lbl, 1)
        hdr.addWidget(self._refresh_btn)
        hdr.addWidget(self._close_btn)
        root.addLayout(hdr)

        tab_row = QHBoxLayout()
        tab_row.setSpacing(5)
        self._tab_todo_btn = self._mk_btn("")
        self._tab_todo_btn.clicked.connect(lambda: self._switch_tab("todo"))
        self._tab_rm_btn = self._mk_btn("")
        self._tab_rm_btn.clicked.connect(lambda: self._switch_tab("roadmap"))
        tab_row.addWidget(self._tab_todo_btn, 1)
        tab_row.addWidget(self._tab_rm_btn, 1)
        root.addLayout(tab_row)

        self._body_host = QVBoxLayout()
        self._body_host.setSpacing(5)
        root.addLayout(self._body_host)

        self._scroll = QScrollArea()
        self._scroll.setWidgetResizable(True)
        self._scroll.setFrameShape(QFrame.Shape.NoFrame)
        self._scroll.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAsNeeded)
        self._scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self._scroll.setStyleSheet(
            "QScrollArea{background:transparent;border:none;}"
            "QAbstractScrollArea::corner{background:transparent;border:none;}"
            "QScrollBar:vertical{width:5px;background:transparent;margin:2px 0;}"
            "QScrollBar::handle:vertical{background:rgba(167,139,250,145);border-radius:2px;min-height:20px;}"
            "QScrollBar::add-line:vertical,QScrollBar::sub-line:vertical{height:0;border:none;background:none;}"
        )
        self._scroll.setMaximumHeight(360)
        self._list_container = QWidget()
        self._list_container.setStyleSheet("background:transparent;")
        self._list_layout = QVBoxLayout(self._list_container)
        self._list_layout.setContentsMargins(0, 0, 2, 0)
        self._list_layout.setSpacing(5)
        self._scroll.setWidget(self._list_container)
        root.addWidget(self._scroll, 1)

        self._form_frame = QFrame()
        self._form_frame.setObjectName("rmForm")
        self._form_frame.setStyleSheet("QFrame#rmForm{background:rgba(255,255,255,238);border:1px solid #c4b5fd;border-radius:10px;}")
        fl = QVBoxLayout(self._form_frame)
        fl.setContentsMargins(8, 8, 8, 8)
        fl.setSpacing(5)
        self._f_title = QLineEdit()
        self._f_title.setStyleSheet(self._input_qss())
        fl.addWidget(self._f_title)
        fg = QHBoxLayout()
        fg.setSpacing(4)
        self._f_layer = QComboBox()
        self._f_status = QComboBox()
        self._f_prio = QComboBox()
        self._f_source = QComboBox()
        for cb in (self._f_layer, self._f_status, self._f_prio, self._f_source):
            cb.setStyleSheet(self._input_qss())
            fg.addWidget(cb, 1)
        fl.addLayout(fg)
        self._f_target = QLineEdit()
        self._f_target.setStyleSheet(self._input_qss())
        fl.addWidget(self._f_target)
        self._f_detail = QTextEdit()
        self._f_detail.setFixedHeight(48)
        self._f_detail.setStyleSheet(self._input_qss())
        fl.addWidget(self._f_detail)
        fa = QHBoxLayout()
        self._f_cancel = self._mk_btn("")
        self._f_cancel.clicked.connect(self._cancel_form)
        self._f_save = self._mk_btn("", primary=True)
        self._f_save.clicked.connect(self._save_form)
        fa.addStretch(1)
        fa.addWidget(self._f_cancel)
        fa.addWidget(self._f_save)
        fl.addLayout(fa)
        self._form_frame.hide()
        root.addWidget(self._form_frame)

        foot = QHBoxLayout()
        self._add_btn = self._mk_btn("", primary=True)
        self._add_btn.clicked.connect(self._open_add_form)
        self._export_btn = self._mk_btn("")
        self._export_btn.clicked.connect(self._on_export)
        self._fb_lbl = QLabel()
        self._fb_lbl.setStyleSheet(f"color:#047857;font-family:{_UI_FONT_CSS};font-size:10.5px;font-weight:600;")
        foot.addWidget(self._add_btn)
        foot.addWidget(self._export_btn)
        foot.addWidget(self._fb_lbl, 1)
        root.addLayout(foot)

        self._rebuild()

    def _en(self) -> bool:
        return resolve_language(self._language) == "en"

    def _tr(self, zh: str, en: str) -> str:
        return en if self._en() else zh

    def _input_qss(self) -> str:
        return (
            "background:#ffffff;color:#1e1b4b;border:1px solid #d8cffc;border-radius:6px;"
            f"padding:3px 6px;font-family:{_UI_FONT_CSS};font-size:11px;"
        )

    def _mk_btn(self, text: str, *, primary: bool = False, small: bool = False, danger: bool = False) -> QPushButton:
        btn = QPushButton(text)
        if danger:
            bg, fg, bd, hbg = "#fff1f2", "#be123c", "#fda4af", "#ffe4e6"
        elif primary:
            bg, fg, bd, hbg = "#4f46e5", "#ffffff", "#4338ca", "#4338ca"
        else:
            bg, fg, bd, hbg = "#eef2ff", "#4338ca", "#c4b5fd", "#e0e7ff"
        pad = "2px 6px" if small else "3px 9px"
        btn.setStyleSheet(
            f"QPushButton{{background:{bg};color:{fg};border:1px solid {bd};border-radius:7px;"
            f"padding:{pad};font-family:{_UI_FONT_CSS};font-size:11px;font-weight:600;}}"
            f"QPushButton:hover{{background:{hbg};}}"
        )
        if small:
            btn.setFixedWidth(26)
        return btn

    def paintEvent(self, _ev: Any) -> None:
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        rect = QRectF(self.rect()).adjusted(1.5, 1.5, -1.5, -1.5)
        path = QPainterPath()
        path.addRoundedRect(rect, 16, 16)
        grad = QLinearGradient(0, 0, rect.width() * 0.6, rect.height())
        grad.setColorAt(0.0, QColor(255, 255, 255, 244))
        grad.setColorAt(0.55, QColor(244, 247, 255, 236))
        grad.setColorAt(1.0, QColor(250, 245, 255, 240))
        p.fillPath(path, grad)
        p.setPen(QPen(QColor(167, 139, 250, 120), 1.2))
        p.drawPath(path)

    def _clear_layout(self, layout: Any) -> None:
        while layout.count():
            item = layout.takeAt(0)
            w = item.widget()
            sub = item.layout()
            if w is not None:
                w.hide()
                w.setParent(None)
                w.deleteLater()
            elif sub is not None:
                self._clear_layout(sub)
                sub.setParent(None)
                sub.deleteLater()

    def _active_project(self) -> dict[str, Any] | None:
        projs = self._payload.get("projects") or []
        if not projs:
            return None
        return next((p for p in projs if p["projectId"] == self._selected_project_id), projs[0])

    def _on_fetched(self, payload: dict[str, Any]) -> None:
        if isinstance(payload, dict):
            self._payload = payload
            projs = payload.get("projects") or []
            if projs and not any(p["projectId"] == self._selected_project_id for p in projs):
                self._selected_project_id = projs[0]["projectId"]
        self._incomplete_items = self._store.read_incomplete_tasks_disk()
        self._rebuild()

    def refresh(self, language: str | None = None, *, fetch: bool = True) -> None:
        if language is not None:
            self._language = language
        self._incomplete_items = self._store.read_incomplete_tasks_disk()
        if fetch:
            self._store.fetch_async(self._fetched.emit)
        else:
            self._payload = self._store.cached_payload()
            projs = self._payload.get("projects") or []
            if projs and not any(p["projectId"] == self._selected_project_id for p in projs):
                self._selected_project_id = projs[0]["projectId"]
        self._rebuild()

    def _switch_tab(self, tab: str) -> None:
        self._tab = tab
        self._editing_item = None
        self._form_frame.hide()
        self._rebuild()

    def _set_feedback(self, text: str) -> None:
        self._feedback = text
        self._fb_lbl.setText(text)

    def _copy_prompt(self, text: str) -> None:
        cb = QApplication.clipboard()
        if cb is not None:
            cb.setText(text)
        self._set_feedback(self._tr("已复制指令", "Prompt copied"))

    def _open_add_form(self) -> None:
        proj = self._active_project()
        if not proj:
            return
        self._editing_item = {"mode": "add", "layer": (proj.get("layers") or [{}])[0].get("id", "feature"), "status": "todo", "priority": 1, "dataSource": "design", "title": "", "target": "", "detail": ""}
        self._populate_form(proj)
        self._form_frame.show()
        self.adjustSize()

    def _open_edit_form(self, item: dict[str, Any]) -> None:
        proj = self._active_project()
        if not proj:
            return
        self._editing_item = {"mode": "edit", **item}
        self._populate_form(proj)
        self._form_frame.show()
        self.adjustSize()

    def _populate_form(self, proj: dict[str, Any]) -> None:
        it = self._editing_item or {}
        self._f_title.setPlaceholderText(self._tr("功能标题（必填）", "Title (required)"))
        self._f_title.setText(str(it.get("title") or ""))
        self._f_target.setPlaceholderText(self._tr("关联路径（可选）", "Target path (optional)"))
        self._f_target.setText(str(it.get("target") or ""))
        self._f_detail.setPlaceholderText(self._tr("验收标准或备注（可选）", "Details / criteria"))
        self._f_detail.setPlainText(str(it.get("detail") or ""))
        self._f_layer.clear()
        for l in proj.get("layers") or []:
            self._f_layer.addItem(l["labelEn"] if self._en() else l["label"], l["id"])
        idx = self._f_layer.findData(it.get("layer"))
        if idx >= 0:
            self._f_layer.setCurrentIndex(idx)
        self._f_status.clear()
        for st in VALID_STATUSES:
            zh, en, _ = STATUS_LABELS[st]
            self._f_status.addItem(en if self._en() else zh, st)
        idx = self._f_status.findData(it.get("status", "todo"))
        if idx >= 0:
            self._f_status.setCurrentIndex(idx)
        self._f_prio.clear()
        for p in (1, 2, 3):
            self._f_prio.addItem(f"P{p - 1}", p)
        idx = self._f_prio.findData(int(it.get("priority") or 2))
        if idx >= 0:
            self._f_prio.setCurrentIndex(idx)
        self._f_source.clear()
        self._f_source.addItem(self._tr("无标签", "None"), "")
        for k, (zh, en) in SOURCE_LABELS.items():
            self._f_source.addItem(en if self._en() else zh, k)
        idx = self._f_source.findData(it.get("dataSource") or "")
        if idx >= 0:
            self._f_source.setCurrentIndex(idx)
        self._f_cancel.setText(self._tr("取消", "Cancel"))
        self._f_save.setText(self._tr("保存", "Save"))

    def _cancel_form(self) -> None:
        self._editing_item = None
        self._form_frame.hide()
        self.adjustSize()

    def _save_form(self) -> None:
        proj = self._active_project()
        if not proj:
            return
        title = self._f_title.text().strip()
        if not title:
            self._set_feedback(self._tr("请填写标题", "Title required"))
            return
        item: dict[str, Any] = {
            "title": title,
            "layer": str(self._f_layer.currentData() or "feature"),
            "status": str(self._f_status.currentData() or "todo"),
            "priority": int(self._f_prio.currentData() or 2),
            "dataSource": str(self._f_source.currentData() or ""),
            "target": self._f_target.text().strip(),
            "detail": self._f_detail.toPlainText().strip(),
        }
        if self._editing_item and self._editing_item.get("mode") == "edit" and self._editing_item.get("id"):
            item["id"] = self._editing_item["id"]
        try:
            self._payload = self._store.upsert_item(proj["projectId"], item)
            self._editing_item = None
            self._form_frame.hide()
            self._set_feedback(self._tr("已保存", "Saved"))
            self._rebuild()
        except Exception as exc:
            self._set_feedback(str(exc)[:36])

    def _on_toggle_status(self, proj_id: str, item_id: str, next_status: str) -> None:
        try:
            self._payload = self._store.set_status(proj_id, item_id, next_status)
            self._set_feedback(self._tr("已更新状态", "Status updated"))
            self._rebuild()
        except Exception as exc:
            self._set_feedback(str(exc)[:36])

    def _on_delete(self, proj_id: str, item_id: str) -> None:
        if self._confirm_delete_id != item_id:
            self._confirm_delete_id = item_id
            self._rebuild()
            return
        self._confirm_delete_id = ""
        try:
            self._payload = self._store.delete_item(proj_id, item_id)
            self._set_feedback(self._tr("已删除", "Deleted"))
            self._rebuild()
        except Exception as exc:
            self._set_feedback(str(exc)[:36])

    def _on_export(self) -> None:
        proj = self._active_project()
        if not proj:
            return
        res = self._store.export_md(proj["projectId"])
        if res.get("ok"):
            self._set_feedback(self._tr(f"已导出 {res.get('filename', 'ROADMAP.md')}", f"Exported {res.get('filename', 'ROADMAP.md')}"))
        else:
            self._set_feedback(str(res.get("error") or self._tr("导出失败", "Export failed"))[:32])

    def _rebuild(self) -> None:
        self._title_lbl.setText(self._tr("项目功能清单", "Project Roadmap"))
        proj = self._active_project()
        sum_info = (proj or {}).get("summary") or {"total": 0, "done": 0, "todo": 0, "doing": 0, "blocked": 0, "pct": 0, "byLayer": {}}
        todo_n = len(self._incomplete_items)
        self._tab_todo_btn.setText(self._tr(f"待改 ({todo_n})", f"Fixes ({todo_n})"))
        self._tab_rm_btn.setText(self._tr(f"清单 ({sum_info['done']}/{sum_info['total']})", f"Roadmap ({sum_info['done']}/{sum_info['total']})"))
        active_tab_qss = f"QPushButton{{background:#4f46e5;color:#fff;border:1px solid #4338ca;border-radius:7px;padding:3px 8px;font-family:{_UI_FONT_CSS};font-size:11px;font-weight:700;}}"
        idle_tab_qss = f"QPushButton{{background:#f5f3ff;color:#4338ca;border:1px solid #ddd6fe;border-radius:7px;padding:3px 8px;font-family:{_UI_FONT_CSS};font-size:11px;font-weight:600;}}"
        self._tab_todo_btn.setStyleSheet(active_tab_qss if self._tab == "todo" else idle_tab_qss)
        self._tab_rm_btn.setStyleSheet(active_tab_qss if self._tab == "roadmap" else idle_tab_qss)
        self._add_btn.setText(self._tr("+ 新增功能", "+ Add"))
        self._export_btn.setText(self._tr("导出 MD", "Export MD"))
        self._fb_lbl.setText(self._feedback)

        self._clear_layout(self._body_host)
        self._clear_layout(self._list_layout)

        if self._tab == "todo":
            self._add_btn.setEnabled(False)
            self._export_btn.setEnabled(False)
            self._form_frame.hide()
            if not self._incomplete_items:
                empty = QLabel(self._tr("当前没有待改的临时任务喵 ✨", "No pending fixes right now nya ✨"))
                empty.setStyleSheet(f"color:#475569;padding:18px;font-family:{_UI_FONT_CSS};font-size:11.5px;")
                empty.setAlignment(Qt.AlignmentFlag.AlignCenter)
                self._list_layout.addWidget(empty)
            else:
                for it in self._incomplete_items:
                    card = QFrame()
                    card.setObjectName("rmTodoCard")
                    card.setStyleSheet("QFrame#rmTodoCard{background:rgba(255,255,255,238);border:1px solid #e2dcfb;border-radius:9px;}")
                    cl = QHBoxLayout(card)
                    cl.setContentsMargins(8, 6, 8, 6)
                    lbl = QLabel(str(it.get("title") or it.get("text") or ""))
                    lbl.setWordWrap(True)
                    lbl.setStyleSheet(f"color:#1e1b4b;font-family:{_UI_FONT_CSS};font-size:11.5px;font-weight:600;border:none;background:transparent;")
                    btn = self._mk_btn(self._tr("复制", "Copy"))
                    prompt = str(it.get("prompt") or it.get("title") or "")
                    btn.clicked.connect(lambda _c=False, t=prompt: self._copy_prompt(t))
                    cl.addWidget(lbl, 1)
                    cl.addWidget(btn)
                    self._list_layout.addWidget(card)
            self._list_layout.addStretch(1)
            self.adjustSize()
            return

        if proj is None:
            self._add_btn.setEnabled(False)
            self._export_btn.setEnabled(False)
            hint = QLabel(self._tr("暂未发现 .feature-roadmap.json，请输入工作区路径注册：", "No .feature-roadmap.json found. Register a root folder:"))
            hint.setWordWrap(True)
            hint.setStyleSheet(f"color:#475569;font-family:{_UI_FONT_CSS};font-size:11px;")
            self._body_host.addWidget(hint)
            row = QHBoxLayout()
            reg_in = QLineEdit()
            reg_in.setPlaceholderText(self._tr("例如 D:\\claude vibe coding", "e.g. D:\\projects"))
            reg_in.setStyleSheet(self._input_qss())
            reg_btn = self._mk_btn(self._tr("注册", "Add"), primary=True)
            reg_btn.clicked.connect(lambda: self._on_register(reg_in.text().strip()))
            row.addWidget(reg_in, 1)
            row.addWidget(reg_btn)
            self._body_host.addLayout(row)
            self._list_layout.addStretch(1)
            self.adjustSize()
            return

        self._add_btn.setEnabled(True)
        self._export_btn.setEnabled(True)

        projs = self._payload.get("projects") or []
        p_row = QHBoxLayout()
        if len(projs) > 1:
            cb = QComboBox()
            cb.setStyleSheet(self._input_qss())
            for p in projs:
                ps = p.get("summary") or {}
                cb.addItem(f"{p['nameEn'] if self._en() else p['name']} ({ps.get('done', 0)}/{ps.get('total', 0)})", p["projectId"])
            idx = cb.findData(proj["projectId"])
            if idx >= 0:
                cb.setCurrentIndex(idx)
            cb.currentIndexChanged.connect(lambda _i, box=cb: self._on_project_changed(str(box.currentData() or "")))
            p_row.addWidget(cb, 1)
        else:
            pl = QLabel(proj["nameEn"] if self._en() else proj["name"])
            pl.setStyleSheet(f"color:#1e1b4b;font-family:{_UI_FONT_CSS};font-size:12px;font-weight:700;")
            p_row.addWidget(pl, 1)
        pct_lbl = QLabel(f"{sum_info['done']}/{sum_info['total']} · {sum_info['pct']}%")
        pct_lbl.setStyleSheet(f"color:#4f46e5;font-family:{_UI_FONT_CSS};font-size:11px;font-weight:700;")
        p_row.addWidget(pct_lbl)
        self._body_host.addLayout(p_row)

        bar = QProgressBar()
        bar.setRange(0, 100)
        bar.setValue(int(sum_info["pct"]))
        bar.setTextVisible(False)
        bar.setFixedHeight(6)
        bar.setStyleSheet(
            "QProgressBar{background:#e0e7ff;border:none;border-radius:3px;}"
            "QProgressBar::chunk{background:#6366f1;border-radius:3px;}"
        )
        self._body_host.addWidget(bar)

        for meta_txt in (proj.get("storyline"), proj.get("uiDirection")):
            if meta_txt:
                ml = QLabel(meta_txt)
                ml.setWordWrap(True)
                ml.setStyleSheet(f"color:#475569;font-family:{_UI_FONT_CSS};font-size:10px;")
                self._body_host.addWidget(ml)

        st_row = QHBoxLayout()
        st_row.setSpacing(3)
        for st in ("all", *VALID_STATUSES):
            cnt = sum_info["total"] if st == "all" else sum_info.get(st, 0)
            txt = self._tr("全部", "All") if st == "all" else (STATUS_LABELS[st][1] if self._en() else STATUS_LABELS[st][0])
            b = QPushButton(f"{txt} {cnt}")
            on = self._status_filter == st
            b.setStyleSheet(
                f"QPushButton{{background:{'#4f46e5' if on else '#f5f3ff'};color:{'#fff' if on else '#475569'};"
                f"border:1px solid {'#4338ca' if on else '#ddd6fe'};border-radius:8px;padding:2px 6px;font-size:10px;font-weight:600;}}"
            )
            b.clicked.connect(lambda _c=False, s=st: self._set_status_filter(s))
            st_row.addWidget(b)
        st_row.addStretch(1)
        self._body_host.addLayout(st_row)

        layers = proj.get("layers") or []
        ly_row = QHBoxLayout()
        ly_row.setSpacing(3)
        for lid, llbl in [("all", self._tr("全部层", "All"))] + [(l["id"], l["labelEn"] if self._en() else l["label"]) for l in layers]:
            b = QPushButton(llbl)
            on = self._layer_filter == lid
            b.setStyleSheet(
                f"QPushButton{{background:{'#312e81' if on else '#eef2ff'};color:{'#fff' if on else '#4338ca'};"
                f"border:1px solid {'#312e81' if on else '#c7d2fe'};border-radius:8px;padding:2px 6px;font-size:10px;font-weight:600;}}"
            )
            b.clicked.connect(lambda _c=False, x=lid: self._set_layer_filter(x))
            ly_row.addWidget(b)
        ly_row.addStretch(1)
        self._body_host.addLayout(ly_row)

        for l in layers:
            if self._layer_filter != "all" and self._layer_filter != l["id"]:
                continue
            g_items = [
                it for it in (proj.get("items") or [])
                if it["layer"] == l["id"] and (self._status_filter == "all" or it["status"] == self._status_filter)
            ]
            if not g_items and (self._status_filter != "all" or self._layer_filter != "all"):
                continue
            ls = (sum_info.get("byLayer") or {}).get(l["id"]) or {"done": 0, "total": 0}
            folded = l["id"] in self._collapsed_layers
            gbtn = QPushButton(f"{'▸' if folded else '▾'} {l['labelEn'] if self._en() else l['label']}  ({ls['done']}/{ls['total']})")
            gbtn.setMinimumHeight(24)
            gbtn.setStyleSheet(
                "QPushButton{text-align:left;background:rgba(238,242,255,220);color:#312e81;"
                f"border:1px solid #d8cffc;border-radius:7px;padding:4px 8px;font-family:{_UI_FONT_CSS};font-size:11px;font-weight:700;}}"
            )
            gbtn.clicked.connect(lambda _c=False, x=l["id"]: self._toggle_fold(x))
            self._list_layout.addWidget(gbtn)
            if folded:
                continue
            for it in g_items:
                self._list_layout.addWidget(self._build_item_card(proj["projectId"], it))
        self._list_layout.addStretch(1)
        self.adjustSize()

    def _build_item_card(self, proj_id: str, it: dict[str, Any]) -> QFrame:
        st = it["status"]
        accent = {"done": "#10b981", "doing": "#6366f1", "blocked": "#f43f5e", "todo": "#a78bfa"}.get(st, "#a78bfa")
        card = QFrame()
        card.setObjectName("rmItemCard")
        card.setStyleSheet(
            f"QFrame#rmItemCard{{background:rgba(255,255,255,240);border:1px solid #e2dcfb;border-left:3.5px solid {accent};border-radius:9px;}}"
        )
        hl = QHBoxLayout(card)
        hl.setContentsMargins(7, 6, 7, 6)
        hl.setSpacing(6)

        chk = QPushButton("✓" if st == "done" else "")
        chk.setFixedSize(20, 20)
        chk.setStyleSheet(
            f"QPushButton{{background:{'#10b981' if st == 'done' else '#fff'};color:#fff;"
            f"border:1.5px solid {'#059669' if st == 'done' else '#a78bfa'};border-radius:10px;font-size:11px;font-weight:800;padding:0;}}"
        )
        next_toggle = "todo" if st == "done" else "done"
        chk.clicked.connect(lambda _c=False, pid=proj_id, iid=it["id"], ns=next_toggle: self._on_toggle_status(pid, iid, ns))
        hl.addWidget(chk, 0, Qt.AlignmentFlag.AlignTop)

        mid = QVBoxLayout()
        mid.setSpacing(3)
        zh_st, en_st, icon = STATUS_LABELS.get(st, STATUS_LABELS["todo"])
        meta = QHBoxLayout()
        meta.setSpacing(4)
        st_btn = QPushButton(f"{icon} {en_st if self._en() else zh_st}")
        next_cyc = VALID_STATUSES[(VALID_STATUSES.index(st) + 1) % len(VALID_STATUSES)] if st in VALID_STATUSES else "doing"
        st_btn.setStyleSheet(
            f"QPushButton{{background:#eef2ff;color:#4338ca;border:1px solid #c7d2fe;border-radius:6px;padding:1px 6px;font-family:{_UI_FONT_CSS};font-size:9.5px;font-weight:700;}}"
        )
        st_btn.clicked.connect(lambda _c=False, pid=proj_id, iid=it["id"], ns=next_cyc: self._on_toggle_status(pid, iid, ns))
        meta.addWidget(st_btn, 0)
        prio_lbl = QLabel(f"P{max(0, int(it.get('priority', 2)) - 1)}")
        prio_lbl.setStyleSheet(f"color:{'#be123c' if int(it.get('priority', 2)) == 1 else '#4f46e5'};font-family:{_UI_FONT_CSS};font-size:9.5px;font-weight:800;border:none;background:transparent;")
        meta.addWidget(prio_lbl, 0)
        src = it.get("dataSource") or ""
        if src in SOURCE_LABELS:
            src_styles = {
                "public": ("#1d4ed8", "#eff6ff", "#bfdbfe"),
                "field": ("#b45309", "#fffbeb", "#fde68a"),
                "design": ("#047857", "#ecfdf5", "#a7f3d0"),
            }
            fg, bg, bd = src_styles.get(src, ("#047857", "#ecfdf5", "#a7f3d0"))
            sl = QLabel(SOURCE_LABELS[src][1] if self._en() else SOURCE_LABELS[src][0])
            sl.setStyleSheet(f"color:{fg};background:{bg};border:1px solid {bd};border-radius:5px;padding:1px 5px;font-family:{_UI_FONT_CSS};font-size:9px;font-weight:600;")
            meta.addWidget(sl, 0)
        meta.addStretch(1)
        mid.addLayout(meta)

        title = QLabel(it["title"])
        title.setWordWrap(True)
        title.setStyleSheet(
            f"color:{'#64748b' if st == 'done' else '#1e1b4b'};"
            f"font-family:{_UI_FONT_CSS};font-size:11px;font-weight:700;border:none;background:transparent;"
        )
        mid.addWidget(title)
        if it.get("detail"):
            det = QLabel(it["detail"])
            det.setWordWrap(True)
            det.setStyleSheet(f"color:#475569;font-family:{_UI_FONT_CSS};font-size:10px;border:none;background:transparent;")
            mid.addWidget(det)
        hl.addLayout(mid, 1)

        acts = QVBoxLayout()
        acts.setSpacing(3)
        cp = self._mk_btn(self._tr("复制", "Copy"), small=False)
        cp.setFixedHeight(20)
        cp.setMinimumWidth(40)
        cp.clicked.connect(lambda _c=False, p=it["prompt"]: self._copy_prompt(p))
        ed = self._mk_btn(self._tr("改", "Edit"), small=False)
        ed.setFixedHeight(20)
        ed.setMinimumWidth(40)
        ed.clicked.connect(lambda _c=False, x=it: self._open_edit_form(x))
        is_conf = self._confirm_delete_id == it["id"]
        dl = self._mk_btn(self._tr("确认", "Sure?") if is_conf else self._tr("删", "Del"), danger=is_conf)
        dl.setFixedHeight(20)
        dl.setMinimumWidth(40)
        dl.clicked.connect(lambda _c=False, pid=proj_id, iid=it["id"]: self._on_delete(pid, iid))
        acts.addWidget(cp)
        acts.addWidget(ed)
        acts.addWidget(dl)
        acts.addStretch(1)
        hl.addLayout(acts, 0)
        return card

    def _on_register(self, path: str) -> None:
        if not path:
            return
        res = self._store.register_root(path)
        if isinstance(res, dict) and res.get("ok") is False:
            self._set_feedback(str(res.get("error") or "Invalid path")[:32])
            return
        self._payload = res
        self._set_feedback(self._tr("已注册", "Registered"))
        self._rebuild()

    def _on_project_changed(self, pid: str) -> None:
        self._selected_project_id = pid
        self._editing_item = None
        self._form_frame.hide()
        self._rebuild()

    def _set_status_filter(self, st: str) -> None:
        self._status_filter = st
        self._rebuild()

    def _set_layer_filter(self, lid: str) -> None:
        self._layer_filter = lid
        self._rebuild()

    def _toggle_fold(self, lid: str) -> None:
        if lid in self._collapsed_layers:
            self._collapsed_layers.remove(lid)
        else:
            self._collapsed_layers.add(lid)
        self._rebuild()


def toggle_roadmap_popup_for(win: Any) -> None:
    if getattr(win, "_roadmap_popup", None) is None:
        win._roadmap_popup = RoadmapPopup(win._roadmap_store, language=win.language)
    if win._roadmap_popup.isVisible():
        win._roadmap_popup.hide()
        return
    win._roadmap_popup.refresh(win.language, fetch=bool(getattr(win, "enable_global_hooks", True)))
    win._place_side_popup(win._roadmap_popup, 410, 560)
