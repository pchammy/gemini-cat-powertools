"""Light-starry 2-level nested QMenu builder for Gemini Cat Desktop Pet."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

from PyQt6 import sip
from PyQt6.QtCore import Qt
from PyQt6.QtGui import QAction
from PyQt6.QtWidgets import QMenu, QSystemTrayIcon, QWidgetAction

from pet_core import IDLE_MICRO_ACTIONS, resolve_language
from pet_platform import get_ui_font_family
from pet_wardrobe import WardrobeGalleryAction

_LOG = logging.getLogger("gemini_cat.menu")
_PLUGIN_ROOT = Path(__file__).resolve().parent.parent
_MENU_SPEC_PATH = _PLUGIN_ROOT / "media" / "menuSpec.json"
_FALLBACK_MENU_SPEC: dict[str, Any] = {
    "version": 2,
    "root": [
        {"id": "lock", "zh": "锁定位置（鼠标穿透）", "en": "Lock (click-through)", "key": "Ctrl+Alt+Shift+T"},
        {"id": "focusMode", "zh": "专注模式（勿扰）", "en": "Focus Mode (DND)", "key": "Ctrl+Alt+Shift+D"},
        {"id": "visible", "zh": "显示桌宠", "en": "Show pet", "only": "desktop"},
        {"type": "sep"},
        {"id": "reset", "zh": "重置位置", "en": "Reset position"},
        {"id": "privacy", "zh": "关于与隐私说明", "en": "About & Privacy"},
        {"id": "quit", "zh": "退出", "en": "Quit", "only": "desktop"},
    ],
}


def _load_menu_spec(path: Path) -> dict[str, Any]:
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(parsed, dict) and isinstance(parsed.get("root"), list):
            return parsed
    except Exception as exc:
        _LOG.warning("Failed to load menuSpec.json (%s); using fallback menu.", exc)
    return _FALLBACK_MENU_SPEC


_MENU_SPEC: dict[str, Any] = _load_menu_spec(_MENU_SPEC_PATH)
_UI_FONT = get_ui_font_family()

STARRY_MENU_QSS = f"""
QMenu {{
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
    font-family: "{_UI_FONT}", "PingFang SC", "Noto Sans CJK SC", sans-serif;
    font-size: 12px;
    font-weight: 500;
}}
QMenu::item {{
    padding: 6px 26px 6px 14px;
    min-height: 20px;
    border-radius: 10px;
    background: transparent;
    border: 1px solid transparent;
    color: rgba(15, 23, 42, 236);
}}
QMenu::item:selected {{
    background-color: rgba(255, 255, 255, 206);
    border: 1px solid rgba(199, 210, 254, 210);
    color: #0f172a;
}}
QMenu::item:disabled {{
    color: rgba(15, 23, 42, 138);
    font-size: 11px;
    font-weight: 600;
    padding: 6px 14px;
}}
QMenu::separator {{
    height: 1px;
    background: rgba(15, 23, 42, 24);
    margin: 5px 10px;
}}
QMenu::indicator {{
    width: 14px;
    height: 14px;
    margin-left: 4px;
}}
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

_SFX_VOLUME_PRESETS: dict[str, float] = {
    "v25": 0.25,
    "v50": 0.50,
    "v75": 0.75,
    "v100": 1.00,
}


def _sfx_volume_preset(volume: Any) -> str:
    try:
        v = float(0.35 if volume is None else volume)
    except (TypeError, ValueError):
        return ""
    if v <= 0.37:
        return "v25"
    if v <= 0.62:
        return "v50"
    if v <= 0.87:
        return "v75"
    return "v100"


def _audio_channel_enabled(window: Any, channel: str) -> bool:
    audio = getattr(window, "audio", None)
    ch_map = getattr(window, "sfx_channels", None)
    if not isinstance(ch_map, dict) and audio is not None:
        ch_map = getattr(audio, "channels", None)
    if isinstance(ch_map, dict) and channel in ch_map:
        return bool(ch_map[channel])
    return True


def _toggle_audio_channel(window: Any, channel: str) -> None:
    nxt = not _audio_channel_enabled(window, channel)
    setter = getattr(window, "set_audio_channel", None)
    if callable(setter):
        setter(channel, nxt)
        return
    audio = getattr(window, "audio", None)
    if audio is not None and callable(getattr(audio, "set_channel_enabled", None)):
        audio.set_channel_enabled(channel, nxt)


def _current_audio_volume(window: Any) -> float:
    audio = getattr(window, "audio", None)
    for raw in (
        getattr(audio, "volume", None) if audio is not None else None,
        getattr(window, "sfx_volume", None),
        getattr(window, "audio_volume", None),
    ):
        if isinstance(raw, (int, float)) and not isinstance(raw, bool):
            return max(0.0, min(1.0, float(raw)))
    return 0.35


def _set_audio_volume(window: Any, vol: float) -> None:
    setter = getattr(window, "set_audio_volume", None)
    if callable(setter):
        setter(float(vol))


def _current_reduced_motion(window: Any) -> bool:
    return (
        getattr(window, "reduced_motion_manual", False) is True
        or getattr(window, "reduced_motion", False) is True
        or getattr(window, "_reduced_motion", False) is True
    )


def _toggle_reduced_motion(window: Any) -> None:
    nxt = not _current_reduced_motion(window)
    setter = getattr(window, "set_reduced_motion", None)
    if callable(setter):
        setter(nxt)


def _open_onboarding(window: Any) -> None:
    replayer = getattr(window, "replay_onboarding", None)
    if callable(replayer):
        replayer()
    else:
        setter = getattr(window, "set_onboarding_dismissed", None)
        if callable(setter):
            setter(False)
    opener = getattr(window, "toggle_control_panel", None)
    if callable(opener):
        opener()
        panel = getattr(window, "_control_panel", None)
        if panel is not None and callable(getattr(panel, "show_onboarding_guide", None)):
            panel.show_onboarding_guide()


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
    handlers: dict[str, dict[str, Any]] = {
        "lock": {"run": lambda: window.set_locked(not window.locked), "checked": bool(window.locked)},
        "focusMode": {
            "run": lambda: window.set_focus_mode(not getattr(window, "focus_mode", False)),
            "checked": bool(getattr(window, "focus_mode", False)),
        },
        "taskBubble": {"run": window.toggle_task_bubble, "checked": bool(window.bubble_visible)},
        "roadmap": {
            "run": lambda: window.toggle_roadmap_popup() if callable(getattr(window, "toggle_roadmap_popup", None)) else None,
            "vars": {"count": str((window.roadmap_menu_suffix() if callable(getattr(window, "roadmap_menu_suffix", None)) else "") or "")},
        },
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
        "roamIdle": {"run": lambda: window.start_idle_roam(manual=True)},
        "autoIdleRoam": {
            "run": lambda: window.set_auto_idle_roam(not getattr(window, "auto_idle_roam", True)),
            "checked": bool(getattr(window, "auto_idle_roam", True)),
        },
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
        "sfxMute": {
            "run": lambda: window.set_audio_muted(not (getattr(window, "audio_muted", False) is True))
            if callable(getattr(window, "set_audio_muted", None))
            else None,
            "checked": getattr(window, "audio_muted", False) is True,
        },
        "sfxVolume": {
            "select": lambda pid: _set_audio_volume(window, _SFX_VOLUME_PRESETS.get(str(pid), 0.75)),
            "current": _sfx_volume_preset(_current_audio_volume(window)),
        },
        "sfxTyping": {
            "run": lambda: _toggle_audio_channel(window, "typing"),
            "checked": _audio_channel_enabled(window, "typing"),
        },
        "sfxPurr": {
            "run": lambda: _toggle_audio_channel(window, "purr"),
            "checked": _audio_channel_enabled(window, "purr"),
        },
        "sfxChime": {
            "run": lambda: _toggle_audio_channel(window, "chime"),
            "checked": _audio_channel_enabled(window, "chime"),
        },
        "reducedMotion": {
            "run": lambda: _toggle_reduced_motion(window),
            "checked": _current_reduced_motion(window),
        },
        "onboarding": {"run": lambda: _open_onboarding(window)},
        "reset": {"run": window.reset_to_bottom_right},
        "privacy": {"run": window.show_privacy_notice},
        "visible": {"run": window._toggle_visibility, "checked": bool(window.isVisible())},
        "quit": {"run": window.quit_requested.emit},
    }
    if bool(getattr(window, "is_owner_machine", False)):
        handlers["debugInspector"] = {
            "run": lambda: window.toggle_debug_inspector()
            if callable(getattr(window, "toggle_debug_inspector", None))
            else None,
        }
    return handlers


def _render_entries(
    menu: QMenu,
    entries: list[dict[str, Any]] | tuple[dict[str, Any], ...],
    handlers: dict[str, dict[str, Any]],
    window: Any,
    lang: str = "zh",
) -> None:
    is_owner = bool(getattr(window, "is_owner_machine", False))
    for entry in entries:
        if entry.get("only") == "overlay":
            continue
        if entry.get("ownerOnly") and not is_owner:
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
                if opt.get("ownerOnly") and not is_owner:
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
            if did == "wardrobeGallery":
                menu.addAction(
                    WardrobeGalleryAction(
                        menu,
                        plugin_root=_PLUGIN_ROOT,
                        current_outfit=str(getattr(window, "outfit", "starry-dress")),
                        lang=lang,
                        on_select=window.set_outfit,
                    )
                )
            elif did == "idleActions":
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


def _dispose_menu_children(menu: QMenu) -> None:
    """Safely remove and schedule deletion of previous QMenu/QAction/QWidgetAction children."""
    for act in list(menu.actions()):
        try:
            if sip.isdeleted(act):
                continue
            menu.removeAction(act)
            if isinstance(act, QWidgetAction):
                widget = act.defaultWidget()
                if widget is not None and not sip.isdeleted(widget):
                    act.releaseWidget(widget)
                    widget.deleteLater()
            else:
                sub = act.menu()
                if sub is not None and not sip.isdeleted(sub):
                    act.setMenu(None)
                    _dispose_menu_children(sub)
                    sub.deleteLater()
            act.deleteLater()
        except RuntimeError:
            continue
    # Clean orphaned child QMenus/QActions left when callers invoke menu.clear() externally.
    for child in list(menu.children()):
        try:
            if sip.isdeleted(child):
                continue
            if isinstance(child, QMenu):
                _dispose_menu_children(child)
                child.deleteLater()
            elif isinstance(child, QWidgetAction):
                widget = child.defaultWidget()
                if widget is not None and not sip.isdeleted(widget):
                    child.releaseWidget(widget)
                    widget.deleteLater()
                child.deleteLater()
            elif isinstance(child, QAction):
                sub = child.menu()
                if sub is not None and not sip.isdeleted(sub):
                    child.setMenu(None)
                child.deleteLater()
        except RuntimeError:
            continue


def format_tray_tooltip(lang: str = "auto") -> str:
    en = resolve_language(lang) == "en"
    return (
        "Gemini Cat Desktop Pet (Click to show/focus)"
        if en
        else "Gemini Cat 悬浮桌宠（点击显示/置前）"
    )


def refresh_pet_tray_tooltip(window: Any) -> None:
    tray = getattr(window, "tray_icon", None)
    if tray is not None and callable(getattr(tray, "setToolTip", None)):
        tray.setToolTip(format_tray_tooltip(getattr(window, "language", "auto")))


def _spec_has_id(entries: list[dict[str, Any]] | tuple[dict[str, Any], ...], target_id: str) -> bool:
    for entry in entries:
        if entry.get("id") == target_id:
            return True
        sub = entry.get("items")
        if isinstance(sub, (list, tuple)) and _spec_has_id(sub, target_id):
            return True
    return False


def populate_pet_context_menu(menu: QMenu, window: Any) -> None:
    """Populate a shared-spec Liquid Glass context/tray menu without leaking child QObjects."""
    _dispose_menu_children(menu)
    _apply_liquid_glass_menu(menu)
    lang = resolve_language(getattr(window, "language", "auto"))
    refresh_pet_tray_tooltip(window)
    root_entries = _MENU_SPEC.get("root", ())
    _render_entries(menu, root_entries, _build_handlers(window), window, lang)
    # Expose optional Wave 2 host toggles only when genuinely implemented on the window class.
    win_cls = type(window)
    en = lang == "en"
    extra_items: list[tuple[str, Any, bool]] = []
    if callable(getattr(win_cls, "set_audio_muted", None)) and not _spec_has_id(root_entries, "sfxMute"):
        muted = bool(getattr(window, "audio_muted", False))
        extra_items.append((
            "Mute SFX" if en else "静音音效",
            lambda fn=window.set_audio_muted, cur=muted: fn(not cur),
            muted,
        ))
    if callable(getattr(win_cls, "set_key_poll_enabled", None)):
        kp_on = bool(getattr(window, "key_poll_enabled", True))
        extra_items.append((
            "No-Key-Listen Mode" if en else "纯陪伴无监听",
            lambda fn=window.set_key_poll_enabled, cur=kp_on: fn(not cur),
            not kp_on,
        ))
    if extra_items:
        anchor = next((a for a in menu.actions() if a.text() in ("退出", "Quit")), None)
        sep = QAction(menu)
        sep.setSeparator(True)
        if anchor is not None:
            menu.insertAction(anchor, sep)
        else:
            menu.addAction(sep)
        for lbl, slot, checked in extra_items:
            act = QAction(lbl, menu, checkable=True, checked=checked)
            act.triggered.connect(lambda _c=False, fn=slot: fn())
            if anchor is not None:
                menu.insertAction(anchor, act)
            else:
                menu.addAction(act)


def setup_pet_tray_icon(
    window: Any,
    *,
    reapply_click_through: Any = None,
) -> QSystemTrayIcon | None:
    """Attach a shared-spec system tray icon to the desktop pet window."""
    if not QSystemTrayIcon.isSystemTrayAvailable():
        return None
    tray = QSystemTrayIcon(window.avatar_icon, window)
    tray.setToolTip(format_tray_tooltip(getattr(window, "language", "auto")))

    def _on_activated(reason: QSystemTrayIcon.ActivationReason) -> None:
        if reason in (QSystemTrayIcon.ActivationReason.Trigger, QSystemTrayIcon.ActivationReason.DoubleClick):
            if hasattr(window, "_hidden_by_follow"):
                window._hidden_by_follow = False
            if not window.isVisible():
                window.show()
            window.raise_()
            if getattr(window, "locked", False):
                if callable(reapply_click_through):
                    reapply_click_through(True)
                elif callable(getattr(window, "_apply_win32_click_through", None)):
                    window._apply_win32_click_through(True)

    tray.activated.connect(_on_activated)
    menu = QMenu(window)
    menu.aboutToShow.connect(lambda: populate_pet_context_menu(menu, window))
    populate_pet_context_menu(menu, window)
    tray.setContextMenu(menu)
    tray.show()
    return tray
