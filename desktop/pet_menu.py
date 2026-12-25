"""Light-starry 2-level nested QMenu builder for Gemini Cat Desktop Pet."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from PyQt6.QtCore import Qt
from PyQt6.QtGui import QAction
from PyQt6.QtWidgets import QMenu, QSystemTrayIcon

from pet_core import IDLE_MICRO_ACTIONS, resolve_language

_MENU_SPEC_PATH = Path(__file__).resolve().parent.parent / "media" / "menuSpec.json"
_MENU_SPEC: dict[str, Any] = json.loads(_MENU_SPEC_PATH.read_text(encoding="utf-8"))

STARRY_MENU_QSS = """
QMenu {
    background-color: qlineargradient(
        x1:0, y1:0, x2:0.65, y2:1,
        stop:0 rgba(255, 255, 255, 236),
        stop:0.52 rgba(244, 248, 255, 212),
        stop:1 rgba(255, 250, 255, 224)
    );
    border: 1px solid rgba(15, 23, 42, 34);
    border-radius: 16px;
    padding: 6px;
    color: #0f172a;
    font-family: "Microsoft YaHei UI";
    font-size: 12px;
    font-weight: 500;
}
QMenu::item {
    padding: 6px 26px 6px 12px;
    border-radius: 10px;
    background: transparent;
    border: 1px solid transparent;
    color: rgba(15, 23, 42, 232);
}
QMenu::item:selected {
    background-color: rgba(255, 255, 255, 198);
    border: 1px solid rgba(255, 255, 255, 238);
    color: #0f172a;
}
QMenu::item:disabled {
    color: rgba(15, 23, 42, 130);
    font-size: 11px;
    font-weight: 600;
}
QMenu::separator {
    height: 1px;
    background: rgba(15, 23, 42, 24);
    margin: 5px 10px;
}
QMenu::indicator {
    width: 14px;
    height: 14px;
    margin-left: 4px;
}
"""


def _apply_liquid_glass_menu(menu: QMenu) -> None:
    """Configure frameless translucent menu surface so rounded corners have zero black halo on Windows."""
    menu.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
    menu.setWindowFlags(
        menu.windowFlags()
        | Qt.WindowType.FramelessWindowHint
        | Qt.WindowType.NoDropShadowWindowHint
    )
    menu.setStyleSheet(STARRY_MENU_QSS)


def _add_action(
    menu: QMenu,
    label: str,
    slot: Any,
    *,
    checkable: bool = False,
    checked: bool = False,
) -> QAction:
    act = QAction(label, menu, checkable=checkable, checked=checked)
    act.triggered.connect(lambda _c=False, fn=slot: fn())
    menu.addAction(act)
    return act


def _format_label(entry: dict[str, Any], vars_map: dict[str, Any] | None = None, lang: str = "zh") -> str:
    text = str((entry.get("en") or entry.get("zh") or "") if lang == "en" else (entry.get("zh") or ""))
    if vars_map:
        for k, v in vars_map.items():
            text = text.replace(f"{{{k}}}", str(v))
    key = entry.get("key")
    return f"{text}\t{key}" if key else text


_SCALE_PRESET_VALUES: dict[str, float] = {
    "mini": 0.75,
    "standard": 0.9,
    "large": 1.1,
}


def scale_preset_from_value(scale: Any) -> str:
    try:
        s = float(0.9 if scale is None else scale)
    except (TypeError, ValueError):
        return ""
    if abs(s - 0.75) < 0.05:
        return "mini"
    if abs(s - 0.9) < 0.05:
        return "standard"
    if abs(s - 1.1) < 0.05:
        return "large"
    return ""


def _exp_current(window: Any) -> str:
    ov = str(getattr(window.sim, "expression_override", "auto") or "auto")
    return {"auto": "exp1", "happy": "exp2", "blink": "exp3", "cozy": "exp4"}.get(ov, "exp1")


def _owner_style_status_text(window: Any) -> str:
    lang = resolve_language(getattr(window, "language", "auto"))
    en = lang == "en"
    payload = getattr(window, "_owner_style_payload", None) or {}
    cfg = payload.get("config") or {}
    prof = payload.get("profile") or {}
    on = bool(window.is_owner_style_enabled())
    ai_on = on and bool(cfg.get("aiDistillEnabled"))
    lines = int(payload.get("personaTotalLines") or prof.get("personaTotalLines") or 0)
    if not on:
        return "OFF (Stock)" if en else "已关闭（原生台词）"
    if ai_on:
        return f"ON · AI ({lines} lines)" if en else f"已开启 · AI提炼（{lines} 条）"
    return f"ON · Local ({lines} lines)" if en else f"已开启 · 本地学习（{lines} 条）"


def _build_handlers(window: Any) -> dict[str, dict[str, Any]]:
    return {
        "lock": {"run": lambda: window.set_locked(not window.locked), "checked": bool(window.locked)},
        "focusMode": {
            "run": lambda: window.set_focus_mode(not getattr(window, "focus_mode", False)),
            "checked": bool(getattr(window, "focus_mode", False)),
        },
        "taskBubble": {"run": window.toggle_task_bubble, "checked": bool(window.bubble_visible)},
        "framing": {"select": window.set_framing, "current": window.framing},
        "scalePreset": {
            "select": lambda pid: window.set_scale(_SCALE_PRESET_VALUES.get(str(pid), 0.9)),
            "current": scale_preset_from_value(getattr(window, "scale_factor", 0.9)),
        },
        "hud": {"select": window.set_key_hud_mode, "current": window.key_hud_mode},
        "keyBubbles": {
            "run": lambda: window.set_show_key_bubbles(not window.show_key_bubbles),
            "checked": bool(window.show_key_bubbles),
        },
        "heatmap": {
            "run": lambda: window.set_show_key_heatmap(not getattr(window, "show_key_heatmap", False)),
            "checked": bool(getattr(window, "show_key_heatmap", False)),
        },
        "stats": {"run": window.toggle_stats_popup},
        "ownerStyleStatusLabel": {"vars": {"status": _owner_style_status_text(window)}},
        "ownerStyleOpen": {"run": window.toggle_owner_style_popup},
        "ownerStyleOpenMd": {"run": window.open_owner_style_md},
        "ownerStyleToggle": {
            "run": lambda: (
                window.set_owner_style_enabled(False)
                if window.is_owner_style_enabled()
                else window.request_enable_owner_style()
            ),
            "checked": bool(window.is_owner_style_enabled()),
        },
        "ownerStyleDistill": {"run": window.open_owner_style_distill},
        "ownerStyleClear": {"run": window.clear_owner_style_traces},
        "mouseTrack": {
            "run": lambda: window.set_mouse_tracking(not getattr(window, "mouse_tracking", True)),
            "checked": bool(getattr(window, "mouse_tracking", True)),
        },
        "squeeze": {"run": lambda: window.set_squeezed(not window.squeezed), "checked": bool(window.squeezed)},
        "autoSqueeze": {
            "run": lambda: window.set_auto_squeeze(not window.auto_squeeze),
            "checked": bool(window.auto_squeeze),
        },
        "headpat": {"run": window.sim.trigger_headpat},
        "bellyPet": {"run": window.sim.trigger_belly_pet},
        "tailPet": {"run": window.sim.trigger_tail_pet},
        "cuteFists": {"run": window.sim.trigger_cute_fist_pose},
        "fishFeast": {"run": window.sim.trigger_starlight_fish_feast},
        "randomIdle": {"run": lambda: (window.sim.trigger_idle_action(None), window.update())},
        "goodnight": {"run": window.start_goodnight},
        "scene": {"select": window.set_scene_override, "current": window.scene_override},
        "pounce": {"run": window.sim.trigger_cursor_pounce},
        "dizzy": {"run": window.sim.trigger_cursor_dizzy},
        "bugSwat": {"run": lambda: window.sim.trigger_bug_swat("Simulated Error")},
        "entrance": {"run": window.replay_entrance},
        "expression": {"select": window._handle_hotkey, "current": _exp_current(window)},
        "language": {"select": window.set_language, "current": getattr(window, "language", "auto")},
        "followAntigravity": {
            "run": lambda: window._toggle_follow_antigravity(not window.follow_antigravity),
            "checked": bool(window.follow_antigravity),
        },
        "autoHideFullscreen": {
            "run": lambda: window.set_auto_hide_fullscreen(not getattr(window, "auto_hide_fullscreen", True)),
            "checked": bool(getattr(window, "auto_hide_fullscreen", True)),
        },
        "reset": {"run": window.reset_to_bottom_right},
        "privacy": {"run": window.show_privacy_notice},
        "visible": {"run": window._toggle_visibility, "checked": bool(window.isVisible())},
        "quit": {"run": window.quit_requested.emit},
    }


def _render_entries(
    menu: QMenu,
    entries: list[dict[str, Any]] | tuple[dict[str, Any], ...],
    handlers: dict[str, dict[str, Any]],
    window: Any,
    lang: str = "zh",
) -> None:
    for entry in entries:
        if entry.get("only") == "overlay":
            continue
        kind = entry.get("type", "item")
        if kind == "sep":
            menu.addSeparator()
        elif kind == "label":
            h = handlers.get(str(entry.get("id") or "")) or {}
            txt = _format_label(entry, h.get("vars"), lang)
            act = QAction(txt, menu)
            act.setEnabled(False)
            menu.addAction(act)
        elif kind == "folder":
            txt = str((entry.get("en") or entry.get("zh") or "") if lang == "en" else (entry.get("zh") or ""))
            sub = menu.addMenu(txt)
            _apply_liquid_glass_menu(sub)
            _render_entries(sub, entry.get("items", ()), handlers, window, lang)
        elif kind == "group":
            h = handlers.get(str(entry.get("id") or "")) or {}
            select = h.get("select")
            has_current = "current" in h
            current = h.get("current")
            for opt in entry.get("options", ()):
                if opt.get("only") == "overlay":
                    continue
                oid = opt["id"]
                _add_action(
                    menu,
                    _format_label(opt, h.get("vars"), lang),
                    lambda v=oid, fn=select: fn(v) if fn else None,
                    checkable=has_current,
                    checked=(has_current and current == oid),
                )
        elif kind == "dynamic":
            did = entry.get("id")
            if did == "idleActions":
                idle_lbl = str((entry.get("en") or "Idle Actions") if lang == "en" else (entry.get("zh") or "待机动作"))
                idle_sub = menu.addMenu(idle_lbl)
                _apply_liquid_glass_menu(idle_sub)
                cur_idle = str(getattr(window, "_latest_frame", {}).get("idle_action") or "none")
                for item in IDLE_MICRO_ACTIONS:
                    aid = str(item["id"])
                    lbl = str(item.get("label_en") or item.get("label_zh") or aid) if lang == "en" else str(item.get("label_zh") or aid)
                    _add_action(
                        idle_sub,
                        lbl,
                        lambda target_id=aid: (window.sim.trigger_idle_action(target_id), window.update()),
                        checkable=True,
                        checked=(cur_idle == aid),
                    )
        else:
            h = handlers.get(str(entry.get("id") or ""))
            if h is None:
                continue
            is_checkable = "checked" in h
            _add_action(
                menu,
                _format_label(entry, h.get("vars"), lang),
                h.get("run") or (lambda: None),
                checkable=is_checkable,
                checked=(bool(h["checked"]) if is_checkable else False),
            )


def populate_pet_context_menu(menu: QMenu, window: Any) -> None:
    """Populate a shared-spec Liquid Glass context/tray menu."""
    menu.clear()
    _apply_liquid_glass_menu(menu)
    lang = resolve_language(getattr(window, "language", "auto"))
    _render_entries(menu, _MENU_SPEC.get("root", ()), _build_handlers(window), window, lang)


def setup_pet_tray_icon(window: Any) -> QSystemTrayIcon | None:
    """Attach a shared-spec system tray icon to the desktop pet window."""
    if not QSystemTrayIcon.isSystemTrayAvailable():
        return None
    tray = QSystemTrayIcon(window.avatar_icon, window)
    tray.setToolTip("Gemini Cat 悬浮桌宠 (Ctrl+Shift+T 锁定穿透 / Ctrl+Shift+D 专注模式)")

    def _on_activated(reason: QSystemTrayIcon.ActivationReason) -> None:
        if reason in (QSystemTrayIcon.ActivationReason.Trigger, QSystemTrayIcon.ActivationReason.DoubleClick):
            if window.isVisible():
                window.set_locked(not window.locked)
            else:
                window.show()
                window.raise_()

    tray.activated.connect(_on_activated)
    menu = QMenu(window)
    menu.aboutToShow.connect(lambda: populate_pet_context_menu(menu, window))
    populate_pet_context_menu(menu, window)
    tray.setContextMenu(menu)
    tray.show()
    return tray
