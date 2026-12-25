"""Transparent, borderless, freely draggable PyQt6 desktop pet for Gemini Cat PowerTools."""

from __future__ import annotations

import argparse
from datetime import datetime
import json
import logging
import os
import sys
import time
from pathlib import Path

from PyQt6.QtCore import QPoint, QPointF, QRectF, Qt, QTimer, pyqtSignal
from PyQt6.QtGui import QCursor, QPainter
from PyQt6.QtWidgets import QApplication, QMenu, QSystemTrayIcon, QWidget

DESKTOP_DIR = Path(__file__).resolve().parent
PLUGIN_ROOT = DESKTOP_DIR.parent
if str(DESKTOP_DIR) not in sys.path:
    sys.path.insert(0, str(DESKTOP_DIR))

from pet_core import (  # noqa: E402
    EXTENDED_KEYS, I18N_BUNDLE, OwnerStyleStore, PetConfigStore, RigSimulation, SHARED_RULES, TypingStatsTracker,
    VALID_FRAMINGS, VALID_KEY_HUD_MODES, VALID_LANGUAGES, VALID_SCENES,
    _get_win_long, _set_win_long, _user32,
    clamp_position, clamp_position_screens, compute_desktop_target_fps, compute_event_total_tokens,
    compute_input_poll_interval_ms, default_plugin_data_dir,
    detect_scene_persona, ensure_single_instance_pet as ensure_single_instance,
    format_companion_rank_whisper,
    get_foreground_window_info as _get_foreground_window_info,
    get_window_dpi_scale,
    is_allowed_key_poll_foreground,
    is_error_task_event, is_fullscreen_app_active, is_vk_down as _is_vk_down, load_rig_manifest,
    normalize_skin_id, physical_rect_to_logical, pick_latest_task_event,
    read_agent_state, read_quota_snapshot, request_jump_to_conversation,
    resolve_companion_rank, resolve_language, resolve_milestone_stage, resolve_skin_assets,
    should_auto_squeeze, should_simplify_props, summarize_today_tasks, sync_lifetime_tokens,
)
from pet_menu import populate_pet_context_menu, setup_pet_tray_icon  # noqa: E402
from pet_mesh_renderer import CharacterStageRenderer  # noqa: E402
from pet_overlays import (  # noqa: E402
    PrivacyNoticeDialog, TypingStatsPopup, apply_owner_style_toggle_for, build_layer_pixmaps_and_icon,
    clear_owner_style_for, paint_capsule, paint_desk_keyboard_overlay, paint_hud_and_bubbles,
    paint_micro_bubble, paint_squeezed_peek, paint_stage_backdrop_overlays,
    paint_stage_foreground_overlays, paint_stage_with_bottom_fade, show_owner_style_notice_for,
    toggle_owner_style_popup_for,
)

GWL_EXSTYLE, WS_EX_TRANSPARENT, WS_EX_LAYERED = -20, 0x00000020, 0x00080000
SWP_FLAGS = 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020
VK_LBUTTON, VK_CONTROL, VK_SHIFT, VK_MENU = 0x01, 0x11, 0x10, 0x12

_LOG = logging.getLogger("gemini_cat.pet")
_FRAMING_LABELS = (I18N_BUNDLE.get("framingLabels") or {}).get("zh") or {"full": "全身坐姿", "half": "半身特写", "micro": "头部特写", "capsule": "迷你胶囊"}
_HUD_LABELS = (I18N_BUNDLE.get("hudLabels") or {}).get("zh") or {"desk": "融合电竞桌键盘投影模式喵 ✨", "compact": "紧凑 2 行按键条", "full": "完整 21 键星光 HUD", "bubble": "极简按键气泡模式", "hidden": "纯人物无按键条"}
_SCENE_LABELS = (I18N_BUNDLE.get("sceneLabels") or {}).get("zh") or {"auto": "场景已切回自动感知喵 ✨", "academic": "专注思考模式：认真推演中喵 ✨", "turbo": "涡轮冲刺模式：耳朵通电加速喵 ⚡", "night": "深夜睡帽模式：陪主人熬夜写代码喵 🌙", "comfort": "星光奶茶模式：大任务辛苦啦喝口甜茶喵 🧋", "casual": "日常悠闲模式：和主人一起摸鱼喵 ✨"}
_EXP_PRESETS = {
    k: (str(v.get("mode", "auto")), float(v.get("duration", 6.0)), str(v.get("zh", "")), str(v.get("en", "")))
    for k, v in ((I18N_BUNDLE.get("expPresets") or {}).items())
} or {"exp1": ("auto", 6.0, "切回自然眼神喵 ✨", "Natural gaze restored nya ✨"), "exp2": ("happy", 9.0, "星星眼开心模式喵 ✨", "Starry happy eyes nya ✨"), "exp3": ("blink", 6.0, "眯眼休息一下喵~", "Resting my eyes for a sec nya~"), "exp4": ("cozy", 9.0, "靠着星光电竞椅懒洋洋喵 🌙", "Cozy gaming-chair chill mode nya 🌙")}
_HOTKEY_SPECS = (("lock", True, False, 0x54), ("focus", True, False, 0x44), ("bubble", True, False, 0x42), ("hud", True, False, 0x4B), ("frame", True, False, 0x46), ("squeeze", True, False, 0x53), ("goodnight", True, False, 0x47), ("exp1", False, True, 0x31), ("exp2", False, True, 0x32), ("exp3", False, True, 0x33), ("exp4", False, True, 0x34), ("exp5", False, True, 0x35))

def _get_foreground_title() -> tuple[int, str]:
    hwnd, title, _, _ = _get_foreground_window_info()
    return hwnd, title


class GeminiCatPetWindow(QWidget):
    """Frameless per-pixel translucent floating Gemini Cat (Gemini 娘) companion."""

    quit_requested = pyqtSignal()

    BASE_STAGE_W, BASE_STAGE_H = 236, 188
    BASE_TOP_HUD_H, BASE_BUBBLE_SLOT_H = 74, 132
    BASE_HUD_FULL_H, BASE_HUD_COMPACT_H, BASE_HUD_DESK_H = 152, 94, 30
    BASE_CAPSULE_W, BASE_CAPSULE_H = 204, 36
    BASE_SQUEEZE_W, BASE_SQUEEZE_H = 240, 136

    def __init__(self, *, config_store: PetConfigStore | None = None, task_events_path: Path | None = None, enable_global_hooks: bool = True, skip_entrance: bool = False) -> None:
        super().__init__(None)
        self.setWindowTitle("Gemini Cat Desktop Pet")
        self.setWindowFlags(
            Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
            | Qt.WindowType.Tool
            | Qt.WindowType.WindowDoesNotAcceptFocus
        )
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setAttribute(Qt.WidgetAttribute.WA_NoSystemBackground, True)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
        self.setMouseTracking(True)

        self.config = config_store or PetConfigStore()
        self.task_events_path = task_events_path if task_events_path is not None else default_plugin_data_dir() / "task-events.json"
        self.enable_global_hooks = enable_global_hooks
        st = self.config.state
        self.skin = normalize_skin_id(st.get("skin"))
        self.show_key_heatmap = bool(st.get("show_key_heatmap", False))
        self.mouse_tracking = bool(st.get("mouse_tracking", True))
        self.language = str(st.get("language") or "auto")
        self.milestone_override = st.get("milestone_override")
        self._lifetime_tokens = max(0, int(st.get("lifetime_tokens") or 0))
        init_stage = resolve_milestone_stage(self._lifetime_tokens, override_id=self.milestone_override)
        atlas_p, manifest_p = resolve_skin_assets(PLUGIN_ROOT, self.skin, milestone_id=int(init_stage["id"]))
        self._loaded_skin_assets = (atlas_p, manifest_p)
        self.manifest = load_rig_manifest(manifest_p)
        self.sim = RigSimulation(self.manifest)
        self.sim.set_language(self.language)
        self.sim.set_mouse_tracking(self.mouse_tracking)
        self.stage_renderer = CharacterStageRenderer(self)
        self._load_atlas(atlas_p, self.manifest)
        self.typing_stats = TypingStatsTracker()
        self._owner_style_store = OwnerStyleStore(self.task_events_path.parent)
        self._owner_style_payload: dict = self._owner_style_store.cached_payload()
        self.sim.set_owner_style_profile(self._owner_style_payload.get("profile"))
        self._stats_popup = self._owner_style_popup = self._owner_style_notice = None
        self._last_owner_style_poll_at, self._prev_lbutton = 0.0, False
        self._cached_key_counts: dict[str, int] = dict(self.typing_stats.load_stats().get("keyCounts") or {})

        self._ctx_menu: QMenu | None = None
        self.framing, self.key_hud_mode = st["framing"], st["key_hud_mode"]
        self.scale_factor = max(0.35, min(2.0, float(st.get("scale", 0.9) or 0.9)))
        self.follow_antigravity, self.locked, self.show_key_bubbles = bool(st["follow_antigravity"]), bool(st["locked"]), bool(st["show_key_bubbles"])
        self.auto_hide_fullscreen = bool(st.get("auto_hide_fullscreen", True))
        self.focus_mode = bool(st.get("focus_mode", False))
        self._companion_rank_seen = max(1, int(st.get("companion_rank_seen") or 1))
        self.sim.set_focus_mode(self.focus_mode)
        self.auto_squeeze, self.squeezed = bool(st.get("auto_squeeze", True)), bool(st.get("squeezed", False))
        self.scene_override = str(st.get("scene_override") or "auto")
        self._saved_normal_pos: tuple[int, int] | None = (int(st["x"]), int(st["y"])) if (st.get("x") is not None and st.get("y") is not None) else None

        self.bubble_event: dict | None = None
        self.bubble_visible = self.bubble_pinned = False
        self.bubble_shown_at, self.bubble_duration_sec = 0.0, 15.0
        self._last_seen_event_id, self._last_fg_title = "", ""
        self._last_key_poll_cache: tuple[int, int, bool, float] = (0, 0, False, 0.0)
        self._last_task_mtime = self._last_scene_eval_at = 0.0
        self._last_task_completed_at: float | None = None
        self._task_events_data: dict | None = None
        self._last_auto_squeeze_decision: bool | None = None

        self._load_initial_task_event()
        if self.skin == "auto":
            self._apply_skin_assets()
        self.sim.set_scene_override(self.scene_override)
        self._refresh_active_scene(time.monotonic())
        self.sim.set_compact_perch(False)
        if self.squeezed:
            self.sim.skip_entrance()
            self.sim.set_squeezed(True)
        elif not skip_entrance and self.framing != "capsule":
            self.sim.start_entrance()
        else:
            self.sim.skip_entrance()
            self.sim.set_camera_preset(self.framing if self.framing in ("full", "half", "micro") else "full", instant=True)

        self._dragging = self._drag_moved = self._hidden_by_follow = self._hidden_by_fullscreen = False
        self._last_input_poll_ms = 20
        self._drag_press_global, self._drag_start_pos = QPoint(), QPoint()
        self._press_local, self._last_drag_global = QPointF(), QPointF()
        self._last_drag_sample_at = self._lock_toast_until = 0.0
        self._lock_toast_override = ""
        self._bubble_pin_rect, self._bubble_close_rect, self._agent_badge_rect, self._listener_badge_rect = QRectF(), QRectF(), QRectF(), QRectF()
        self._agent_state: dict = read_agent_state(self.task_events_path.parent)
        self._quota_snapshot: dict = read_quota_snapshot()
        self._privacy_dialog: PrivacyNoticeDialog | None = None
        self._hotkey_latched: dict[str, bool] = {}
        self._last_cursor_global: tuple[int, int] | None = None
        self._last_cursor_change_at = -10.0
        self._last_anim_fps = 60
        self._last_frame_at = time.monotonic()
        self._latest_frame = self.sim.step(0.016)

        self._apply_window_geometry(initial=True)
        self.tray_icon = setup_pet_tray_icon(self)
        if self.locked:
            QTimer.singleShot(40, lambda: self._apply_win32_click_through(True))

        self._anim_timer = self._start_timer(16, self._on_tick, start=True)
        self._input_timer = self._start_timer(20, self._on_poll_inputs, start=self.enable_global_hooks)
        self._task_timer = self._start_timer(800, self._poll_task_events, start=self.enable_global_hooks)
        if self.enable_global_hooks and (not st.get("privacy_notice_shown") or int(st.get("privacy_notice_version") or 0) < int(SHARED_RULES.get("privacyNoticeVersion") or 1)):
            QTimer.singleShot(900, self.show_privacy_notice)
        elif self.enable_global_hooks and bool(self._owner_style_payload.get("noticeRequired")):
            QTimer.singleShot(1100, self.show_owner_style_notice)

    def _start_timer(self, interval_ms: int, slot, *, start: bool) -> QTimer:
        timer = QTimer(self); timer.setInterval(interval_ms); timer.timeout.connect(slot)
        if start: timer.start()
        return timer

    def _load_atlas(self, atlas_path: Path, manifest: dict) -> None:
        resolved, atlas, layer_pixmaps, icon = build_layer_pixmaps_and_icon(atlas_path, manifest)
        self.atlas, self.layer_pixmaps, self.avatar_icon = atlas, layer_pixmaps, icon
        self.setWindowIcon(icon); self.stage_renderer.set_atlas(resolved, manifest)

    def _read_task_events_json(self, *, check_mtime: bool) -> dict | None:
        if not self.task_events_path.exists():
            return None
        mtime = self.task_events_path.stat().st_mtime
        if check_mtime and mtime <= self._last_task_mtime:
            return None
        parsed = json.loads(self.task_events_path.read_text(encoding="utf-8"))
        self._last_task_mtime = mtime
        return parsed if isinstance(parsed, dict) else None

    def _load_initial_task_event(self) -> None:
        try:
            data = self._read_task_events_json(check_mtime=False)
            if data is not None:
                self._task_events_data = data
                raw_last = data.get("lastEvent")
                if isinstance(raw_last, dict) and raw_last.get("eventId"):
                    self._last_seen_event_id = str(raw_last["eventId"])
                chosen = pick_latest_task_event(data, allow_zero_fallback=False)
                if chosen:
                    self.bubble_event = chosen
            tokens, stage, _ = sync_lifetime_tokens(data, self.config)
            self._lifetime_tokens = tokens
            self.sim.set_milestone_stage(stage)
        except Exception as exc:
            _LOG.warning("Failed to load initial task event: %s", exc)
            self.sim.set_milestone_stage(resolve_milestone_stage(self._lifetime_tokens, override_id=self.milestone_override))

    def show_privacy_notice(self) -> None:
        pver = int(SHARED_RULES.get("privacyNoticeVersion") or 1)
        if self._privacy_dialog is None:
            self._privacy_dialog = PrivacyNoticeDialog(language=self.language, on_accept=lambda: self.config.update({"privacy_notice_shown": True, "privacy_notice_version": pver}))
        self._privacy_dialog.show()
        self._privacy_dialog.raise_()

    def _apply_owner_style_payload(self, payload: dict) -> None:
        self._owner_style_payload = payload
        self.sim.set_owner_style_profile(payload.get("profile"))
        self.update()
    def is_owner_style_enabled(self) -> bool: return bool((self._owner_style_payload.get("config") or {}).get("enabled", False))
    def set_owner_style_enabled(self, enabled: bool) -> None: apply_owner_style_toggle_for(self, enabled)
    def request_enable_owner_style(self) -> None: show_owner_style_notice_for(self, pending_enable=True)
    def open_owner_style_md(self) -> None:
        res = self._owner_style_store.open_persona_md()
        if res.get("ok"):
            en = resolve_language(self.language) == "en"
            self.sim.set_whisper("Opened catgirl-persona.md nya ✨" if en else "已打开本地专属人设文件 (catgirl-persona.md) 喵 ✨", 2.8, "happy")
            self.update()
    def clear_owner_style_traces(self) -> None: clear_owner_style_for(self)
    def show_owner_style_notice(self) -> None: show_owner_style_notice_for(self)
    def toggle_owner_style_popup(self) -> None: toggle_owner_style_popup_for(self)
    def open_owner_style_distill(self) -> None: toggle_owner_style_popup_for(self, distill=True)
    def _place_side_popup(self, popup: QWidget, w: int, h: int) -> None:
        p, avail = self.pos(), self._available_screen_tuple()
        sx = p.x() - (w + 8)
        popup.move(*clamp_position(sx if sx >= avail[0] + 12 else p.x() + self.width() + 8, p.y() + 12, w, h, avail))
        popup.show(); popup.raise_()

    def _poll_task_events(self) -> None:
        try:
            self._agent_state = read_agent_state(self.task_events_path.parent)
            self._quota_snapshot = read_quota_snapshot()
            now_m = time.monotonic()
            if (now_m - self._last_owner_style_poll_at) >= 5.0:
                self._last_owner_style_poll_at = now_m
                self._apply_owner_style_payload(self._owner_style_store.fetch())
            data = self._read_task_events_json(check_mtime=True)
            if data is None:
                return
            self._task_events_data = data
            tokens, stage, _leveled = sync_lifetime_tokens(data, self.config)
            self._lifetime_tokens = tokens
            self.sim.set_milestone_stage(stage)
            self._check_companion_rank_up()

            ev = data.get("lastEvent")
            eid = str(ev.get("eventId") or "") if isinstance(ev, dict) else ""
            if not isinstance(ev, dict) or not eid or eid == self._last_seen_event_id:
                return
            self._last_seen_event_id = eid

            has_usage = compute_event_total_tokens(ev) > 0 or float(ev.get("totalCostUsd") or 0.0) > 0.0
            if is_error_task_event(ev):
                self._last_task_completed_at = time.monotonic()
                if has_usage:
                    self.bubble_event = ev
                if not self.focus_mode:
                    self.sim.trigger_bug_swat(str(ev.get("terminationReason") or ev.get("status") or "Error"))
                    custom_err = self.sim._pick_persona_line("errorComfort")
                    if custom_err:
                        self.sim.set_whisper(custom_err, 4.5, "cozy")
                    if has_usage:
                        self.show_task_bubble(ev, persist=False)
                self._refresh_active_scene(time.monotonic())
            elif has_usage:
                self._last_task_completed_at = time.monotonic()
                self.bubble_event = ev
                if not self.focus_mode:
                    self.show_task_bubble(ev, persist=False)
                    self.sim.trigger_task_celebration(float(ev.get("totalCostUsd") or 0.0))
                self._refresh_active_scene(self._last_task_completed_at)
        except Exception as exc:
            _LOG.debug("Task event poll error: %s", exc)

    def start_goodnight(self) -> None:
        if self.squeezed:
            self.set_squeezed(False, persist=False)
        if self.framing == "capsule":
            self.set_framing("half")
        summary = summarize_today_tasks(self._task_events_data)
        if summary["task_count"] == 0 and isinstance(self.bubble_event, dict):
            summary = {
                "task_count": 1,
                "total_tokens": compute_event_total_tokens(self.bubble_event),
                "total_cost_usd": float(self.bubble_event.get("totalCostUsd") or 0.0),
            }
        self.bubble_visible = False
        self.sim.start_goodnight_ritual(summary)
        self.update()

    def _refresh_active_scene(self, now: float) -> None:
        recent_sec = max(0.0, now - self._last_task_completed_at) if self._last_task_completed_at is not None else None
        detected = detect_scene_persona(
            self.bubble_event,
            keys_per_5s=self.sim.get_keys_per_5s(),
            local_hour=datetime.now().hour,
            idle_sec=max(0.0, self.sim.t - self.sim.last_activity_at),
            fg_title=self._last_fg_title,
            recent_complete_sec=recent_sec,
        )
        self.sim.set_active_scene(detected)

    def show_task_bubble(self, event: dict, *, persist: bool = False) -> None:
        was = self.bubble_visible
        self.bubble_event, self.bubble_visible, self.bubble_pinned, self.bubble_shown_at = event, True, bool(persist), time.monotonic()
        if not was:
            self._apply_window_geometry(initial=False)
        self.update()

    def toggle_task_bubble(self) -> None:
        if self.bubble_visible:
            self.bubble_visible = self.bubble_pinned = False
            self._apply_window_geometry(initial=False)
            self.update()
        elif self.bubble_event is not None:
            self.show_task_bubble(self.bubble_event, persist=True)
        else:
            self.sim.set_whisper("暂无任务账单记录喵，完成一轮对话后会自弹 ✨", 2.8)
            self.update()

    def _compute_layout_metrics(self) -> dict[str, int]:
        sc = self.scale_factor
        if self.squeezed:
            w, h = round(self.BASE_SQUEEZE_W * sc), round(self.BASE_SQUEEZE_H * sc)
            return {"w": w, "h": h, "bubble_h": 0, "stage_y": 0, "stage_h": h, "hud_y": h, "hud_h": 0}
        if self.framing == "capsule":
            w, bh, hh = round(self.BASE_CAPSULE_W * sc), round(42 * sc), round(self.BASE_CAPSULE_H * sc)
            return {"w": w, "h": bh + hh, "bubble_h": bh, "stage_y": bh, "stage_h": 0, "hud_y": bh, "hud_h": hh}
        bh_base = self.BASE_BUBBLE_SLOT_H if self.bubble_visible else self.BASE_TOP_HUD_H
        w, bh, sh = round(self.BASE_STAGE_W * sc), round(bh_base * sc), round(self.BASE_STAGE_H * sc)
        overlap = 0 if (self.framing == "half" and self.key_hud_mode == "desk") else (round(8 * sc) if self.key_hud_mode in ("full", "compact", "desk") else 0)
        hh = round({"full": self.BASE_HUD_FULL_H, "compact": self.BASE_HUD_COMPACT_H, "desk": self.BASE_HUD_DESK_H}.get(self.key_hud_mode, 10) * sc)
        return {"w": w, "h": bh + sh + max(0, hh - overlap), "bubble_h": bh, "stage_y": bh, "stage_h": sh, "hud_y": bh + sh - overlap, "hud_h": hh}

    def _all_available_screen_tuples(self) -> list[tuple[int, int, int, int]]:
        out = [(g.x(), g.y(), g.width(), g.height()) for s in (QApplication.screens() or []) for g in (s.availableGeometry(),) if g.width() > 0 and g.height() > 0]
        return out or [(0, 0, 1920, 1040)]

    def _available_screen_tuple(self, global_pos: QPoint | None = None) -> tuple[int, int, int, int]:
        screen = (QApplication.screenAt(global_pos) if global_pos is not None else None) or self.screen() or QApplication.primaryScreen()
        geo = screen.availableGeometry() if screen else None
        return (geo.x(), geo.y(), geo.width(), geo.height()) if geo is not None else (0, 0, 1920, 1040)

    def _apply_window_geometry(self, *, initial: bool = False) -> None:
        old_geo, m, avail, all_screens = self.geometry(), self._compute_layout_metrics(), self._available_screen_tuple(), self._all_available_screen_tuples()
        ax, ay, aw, ah = avail
        if self.squeezed:
            cx, cy = clamp_position(ax + aw - m["w"] - 14, ay + ah - m["h"], m["w"], m["h"], avail)
        elif initial:
            sx, sy = self.config.state.get("x"), self.config.state.get("y")
            cx, cy = clamp_position(ax + aw - m["w"] - 16, ay + ah - m["h"] - 88, m["w"], m["h"], avail) if (sx is None or sy is None) else clamp_position_screens(int(sx), int(sy), m["w"], m["h"], all_screens)
        elif self._saved_normal_pos is not None and old_geo.height() <= round(self.BASE_SQUEEZE_H * 1.5):
            cx, cy = clamp_position_screens(self._saved_normal_pos[0], self._saved_normal_pos[1], m["w"], m["h"], all_screens)
        else:
            cx, cy = clamp_position_screens(old_geo.x() + old_geo.width() - m["w"], old_geo.y() + old_geo.height() - m["h"], m["w"], m["h"], all_screens)
        self.setFixedSize(m["w"], m["h"]); self.move(cx, cy)

    def reset_to_bottom_right(self) -> None:
        if self.squeezed: self.set_squeezed(False, persist=True)
        m, avail = self._compute_layout_metrics(), self._available_screen_tuple()
        cx, cy = clamp_position(avail[0] + avail[2] - m["w"] - 16, avail[1] + avail[3] - m["h"] - 88, m["w"], m["h"], avail)
        self.move(cx, cy); self._saved_normal_pos = (cx, cy); self.config.update({"x": None, "y": None})
        self.sim.set_whisper("已重置回右下角工作区喵 ✨", 2.4)

    def _apply_win32_click_through(self, enabled: bool) -> None:
        if _user32 is None or not self.isVisible(): return
        hwnd = int(self.winId())
        if not hwnd: return
        ex_style = int(_get_win_long(hwnd, GWL_EXSTYLE)) | WS_EX_LAYERED
        _set_win_long(hwnd, GWL_EXSTYLE, (ex_style | WS_EX_TRANSPARENT) if enabled else (ex_style & ~WS_EX_TRANSPARENT))
        _user32.SetWindowPos(hwnd, 0, 0, 0, 0, 0, SWP_FLAGS)

    def set_locked(self, locked: bool, *, toast: bool = True) -> None:
        self.locked = bool(locked); self.config.update({"locked": self.locked}); self._apply_win32_click_through(self.locked)
        if toast:
            msg = "已锁定 · 穿透开启喵 (Ctrl+Shift+T 解锁)" if self.locked else "已解锁 · 左键拖动 / 滚轮缩放喵"
            self._lock_toast_override, self._lock_toast_until = msg, time.monotonic() + 2.8
            self.sim.set_whisper(msg, 2.8, "happy" if not self.locked else "cozy", force=True)
        self.update()

    def set_focus_mode(self, enabled: bool, *, toast: bool = True) -> None:
        self.focus_mode = bool(enabled); self.config.update({"focus_mode": self.focus_mode}); self.sim.set_focus_mode(self.focus_mode)
        if self.focus_mode and self.bubble_visible and not self.bubble_pinned:
            self.bubble_visible = False; self._apply_window_geometry(initial=False)
        if toast:
            en = resolve_language(self.language) == "en"
            msg = ("Focus Mode ON · quiet companion (Ctrl+Shift+D)" if en else "专注模式已开启 · 安静陪伴不打扰喵 (Ctrl+Shift+D)") if self.focus_mode else ("Focus Mode OFF · lively mode restored nya ✨" if en else "专注模式已关闭 · 恢复元气陪伴喵 ✨")
            self.sim.set_whisper(msg, 2.6, "cozy" if self.focus_mode else "happy", force=True)
        self.update()

    def set_auto_hide_fullscreen(self, enabled: bool) -> None:
        self.auto_hide_fullscreen = bool(enabled); self.config.update({"auto_hide_fullscreen": self.auto_hide_fullscreen})
        if not self.auto_hide_fullscreen and self._hidden_by_fullscreen:
            self._hidden_by_fullscreen = False
            if not self._hidden_by_follow:
                self.show()
                if self.locked: self._apply_win32_click_through(True)
        en = resolve_language(self.language) == "en"
        msg = ("Fullscreen auto-hide ON nya ✨" if en else "全屏应用自动避让已开启喵 ✨") if self.auto_hide_fullscreen else ("Fullscreen auto-hide OFF nya" if en else "全屏应用自动避让已关闭喵")
        self.sim.set_whisper(msg, 2.4, "happy", force=True); self.update()

    def _check_companion_rank_up(self) -> None:
        stats = self.typing_stats.load_stats()
        rank_info = resolve_companion_rank(self._lifetime_tokens, int(stats.get("totalKeystrokes") or 0))
        new_rank = int(rank_info["rank"])
        if new_rank > self._companion_rank_seen:
            self._companion_rank_seen = new_rank; self.config.update({"companion_rank_seen": new_rank})
            if not self.focus_mode:
                self.sim.spawn_sparkles(self.sim.anchor_head[0], self.sim.anchor_head[1], count=10, speed=46.0)
                self.sim.set_whisper(format_companion_rank_whisper(rank_info, self.language), 3.8, "happy")

    def set_framing(self, framing: str) -> None:
        if framing not in VALID_FRAMINGS: return
        if self.squeezed: self.set_squeezed(False, persist=True)
        self.framing = framing; self.config.update({"framing": framing}); self.sim.set_compact_perch(False)
        if framing in ("full", "half", "micro"): self.sim.set_camera_preset(framing)
        self._apply_window_geometry(initial=False); self.sim.set_whisper(f"已切换：{_FRAMING_LABELS.get(framing, framing)}喵", 2.2); self.update()

    def cycle_framing(self) -> None:
        order = VALID_FRAMINGS; self.set_framing(order[(order.index(self.framing) + 1) % len(order) if self.framing in order else 0])

    def set_key_hud_mode(self, mode: str) -> None:
        if mode not in VALID_KEY_HUD_MODES: return
        self.key_hud_mode = mode; self.config.update({"key_hud_mode": mode}); self._apply_window_geometry(initial=False)
        self.sim.set_whisper(_HUD_LABELS.get(mode, mode), 2.2); self.update()

    def cycle_key_hud_mode(self) -> None:
        order = VALID_KEY_HUD_MODES; self.set_key_hud_mode(order[(order.index(self.key_hud_mode) + 1) % len(order)])
    def set_show_key_bubbles(self, enabled: bool) -> None:
        self.show_key_bubbles = bool(enabled); self.config.update({"show_key_bubbles": self.show_key_bubbles}); self.update()
    def set_scale(self, scale: float, *, persist: bool = True) -> None:
        clamped = round(max(0.35, min(2.0, float(scale))), 3)
        if abs(clamped - self.scale_factor) < 1e-4: return
        self.scale_factor = clamped
        if persist: self.config.update({"scale": clamped, "scale_half_migrated": True, "scale_125_migrated": True, "scale_100_migrated": True, "scale_09_migrated": True, "scale_110_migrated": True})
        self._apply_window_geometry(initial=False)
        self.sim.set_whisper(f"缩放 {round(clamped * 100)}% 喵" if resolve_language(self.language) != "en" else f"Scale {round(clamped * 100)}% nya", 1.8)
        self.update()
    def _apply_skin_assets(self, stage_id: int | None = None) -> bool:
        sid = stage_id if stage_id is not None else int((self.sim.milestone or {}).get("id") or resolve_milestone_stage(self._lifetime_tokens, override_id=self.milestone_override)["id"])
        atlas_p, manifest_p = resolve_skin_assets(PLUGIN_ROOT, self.skin, milestone_id=sid)
        if (atlas_p, manifest_p) == getattr(self, "_loaded_skin_assets", None): return False
        self.manifest = load_rig_manifest(manifest_p); self.sim.set_manifest(self.manifest); self._load_atlas(atlas_p, self.manifest)
        if getattr(self, "tray_icon", None) is not None: self.tray_icon.setIcon(self.avatar_icon)
        self._loaded_skin_assets = (atlas_p, manifest_p); return True
    def set_skin(self, skin: str) -> None:
        norm = normalize_skin_id(skin); self.skin = norm; self._apply_skin_assets(); self.config.update({"skin": norm})
        en = resolve_language(self.language) == "en"
        w_tbl = (I18N_BUNDLE.get("whispers") or {}).get("en" if en else "zh") or {}
        self.sim.set_whisper(str(w_tbl.get("adultSkin") or ("Locked to Gemini Cat adult form nya ✨" if en else "已锁定为 Gemini 娘成年形态喵 ✨")), 2.4, "happy")
        self.update()
    def set_show_key_heatmap(self, enabled: bool) -> None:
        self.show_key_heatmap = bool(enabled); self._cached_key_counts = dict(self.typing_stats.load_stats().get("keyCounts") or {})
        self.config.update({"show_key_heatmap": self.show_key_heatmap}); self.update()
    def set_mouse_tracking(self, enabled: bool) -> None:
        self.mouse_tracking = bool(enabled); self.sim.set_mouse_tracking(self.mouse_tracking); self.config.update({"mouse_tracking": self.mouse_tracking})
        en = resolve_language(self.language) == "en"
        self.sim.set_whisper(("Mouse gaze tracking ON nya ✨" if self.mouse_tracking else "Mouse gaze tracking paused nya 💤") if en else ("鼠标眼神跟随已开启喵 ✨" if self.mouse_tracking else "鼠标眼神跟随已暂停喵 💤"), 2.2)
        self.update()
    def set_language(self, lang: str) -> None:
        if lang not in VALID_LANGUAGES: return
        self.language = lang; self.sim.set_language(lang); self.config.update({"language": lang})
        if self._stats_popup is not None: self._stats_popup.refresh_stats(lang)
        if self._owner_style_popup is not None and self._owner_style_popup.isVisible(): self._owner_style_popup.refresh(lang, fetch=False)
        self.sim.set_whisper("Language set to English nya ✨" if resolve_language(lang) == "en" else "语言已切换为简体中文喵 ✨", 2.4, "happy")
        self.update()
    def toggle_stats_popup(self) -> None:
        if self._stats_popup is None: self._stats_popup = TypingStatsPopup(self.typing_stats, language=self.language)
        if self._stats_popup.isVisible(): self._stats_popup.hide(); return
        self._cached_key_counts = dict(self.typing_stats.load_stats().get("keyCounts") or {})
        self._stats_popup.refresh_stats(self.language, lifetime_tokens=self._lifetime_tokens); self._place_side_popup(self._stats_popup, 340, 340)

    def set_milestone_override(self, stage_id: int | None) -> None:
        self.milestone_override = None; self.config.update({"milestone_override": None})
        self.sim.set_milestone_stage(resolve_milestone_stage(self._lifetime_tokens, override_id=None)); self.update()

    def set_scene_override(self, scene: str) -> None:
        if scene not in VALID_SCENES: return
        self.scene_override = scene; self.config.update({"scene_override": scene}); self.sim.set_scene_override(scene)
        self.sim.set_whisper(_SCENE_LABELS.get(scene, scene), 2.8, "happy" if scene != "night" else "cozy"); self.update()

    def set_squeezed(self, squeezed: bool, *, quote: str | None = None, persist: bool = True) -> None:
        target = bool(squeezed)
        if target and not self.squeezed:
            pos = self.pos(); self._saved_normal_pos = (pos.x(), pos.y())
            if persist: self.config.update({"x": pos.x(), "y": pos.y()})
        self.squeezed = target; self.sim.set_squeezed(target, quote=quote); self.sim.set_compact_perch(False)
        if persist: self.config.update({"squeezed": self.squeezed})
        self._apply_window_geometry(initial=False); self.update()

    def set_auto_squeeze(self, enabled: bool) -> None:
        self.auto_squeeze = bool(enabled); self.config.update({"auto_squeeze": self.auto_squeeze}); self._last_auto_squeeze_decision = None
        self.sim.set_whisper("已开启窄窗口自动避让挤出喵" if self.auto_squeeze else "已关闭自动避让挤出喵", 2.4); self.update()

    def replay_entrance(self) -> None:
        if self.squeezed: self.set_squeezed(False, persist=True)
        if self.framing == "capsule":
            self.framing = "full"; self.config.update({"framing": "full"}); self._apply_window_geometry(initial=False)
        self.sim.start_entrance(); self.update()

    def _on_poll_inputs(self) -> None:
        if _user32 is None:
            return
        fg_hwnd, fg_title, fg_rect, fg_pid = _get_foreground_window_info()
        self._last_fg_title = fg_title
        own_hwnd = int(self.winId()) if self.isVisible() else 0
        is_own = (
            bool(own_hwnd and fg_hwnd == own_hwnd)
            or bool(fg_pid == os.getpid())
            or bool(self._ctx_menu is not None and self._ctx_menu.isVisible())
            or bool(self._stats_popup is not None and self._stats_popup.isVisible() and self._stats_popup.isActiveWindow())
            or bool(self._owner_style_popup is not None and self._owner_style_popup.isVisible() and self._owner_style_popup.isActiveWindow())
        )
        is_agy = ("antigravity" in fg_title.lower()) or is_own

        if self.auto_hide_fullscreen and not self._dragging and not is_own:
            fs_active = is_fullscreen_app_active(fg_hwnd, fg_rect, own_hwnd=own_hwnd, own_pid=os.getpid(), fg_pid=fg_pid)
            if fs_active and not self._hidden_by_fullscreen:
                self._hidden_by_fullscreen = True
                if self.isVisible(): self.hide()
                self._sync_input_poll_interval(); return
            if not fs_active and self._hidden_by_fullscreen:
                self._hidden_by_fullscreen = False
                if not self._hidden_by_follow:
                    self.show()
                    if self.locked: self._apply_win32_click_through(True)
        if self.follow_antigravity:
            if is_agy and self._hidden_by_follow:
                self._hidden_by_follow = False
                if not self._hidden_by_fullscreen:
                    self.show()
                    if self.locked: self._apply_win32_click_through(True)
            elif not is_agy and not self._hidden_by_follow and not self._dragging:
                self._hidden_by_follow = True; self.hide(); self._sync_input_poll_interval(); return
        if not self.isVisible():
            self._sync_input_poll_interval(); return
        if self.auto_squeeze and not self._dragging and not is_own and fg_rect is not None and ("antigravity" in fg_title.lower()):
            screen = self.screen() or QApplication.primaryScreen()
            dpr = get_window_dpi_scale(fg_hwnd, fallback_dpr=float(screen.devicePixelRatio()) if screen is not None else 1.0)
            fg_logical = physical_rect_to_logical(fg_rect, dpr)
            fg_center = QPoint(round(fg_logical[0] + fg_logical[2] * 0.5), round(fg_logical[1] + fg_logical[3] * 0.5)) if fg_logical is not None else None
            want_sq = should_auto_squeeze(fg_logical, self._available_screen_tuple(fg_center), round(self.BASE_STAGE_W * self.scale_factor), enabled=True, currently_squeezed=self.squeezed)
            if want_sq != self._last_auto_squeeze_decision:
                self._last_auto_squeeze_decision = want_sq
                if want_sq != self.squeezed: self.set_squeezed(want_sq, persist=True)

        now_m = time.monotonic()
        c_hwnd, c_pid, c_allow, c_at = self._last_key_poll_cache
        if fg_hwnd != c_hwnd or fg_pid != c_pid or (now_m - c_at) >= 0.25:
            c_allow = is_own or is_allowed_key_poll_foreground(fg_hwnd, fg_title, fg_pid, own_pid=os.getpid())
            self._last_key_poll_cache = (fg_hwnd, fg_pid, c_allow, now_m)
        allow_key_poll = bool(is_own or c_allow)
        polled_codes = (
            {m["code"] for m in EXTENDED_KEYS if _is_vk_down(int(m["vk"]))}
            if allow_key_poll
            else set()
        )
        newly = self.sim.apply_extended_pressed_codes(polled_codes)
        if newly:
            self._wake_anim_timer()
        lb_now = _is_vk_down(VK_LBUTTON) if allow_key_poll else False
        if lb_now and not self._prev_lbutton and not self._dragging and self.mouse_tracking and not self.squeezed:
            self.sim.notify_mouse_click()
            self._wake_anim_timer()
        self._prev_lbutton = lb_now
        for code in newly:
            self.typing_stats.record_key(code, fg_is_antigravity=is_agy)
        if self.typing_stats.flush():
            self._cached_key_counts = dict(self.typing_stats.load_stats().get("keyCounts") or {})
            self._check_companion_rank_up()
            if self._stats_popup is not None and self._stats_popup.isVisible():
                self._stats_popup.refresh_stats(self.language, lifetime_tokens=self._lifetime_tokens)
        ctrl, shift, alt = _is_vk_down(VK_CONTROL), _is_vk_down(VK_SHIFT), _is_vk_down(VK_MENU)
        for name, need_cs, need_alt, vk in _HOTKEY_SPECS:
            active = ((ctrl and shift) if need_cs else (alt and not ctrl if need_alt else True)) and _is_vk_down(vk)
            prev = self._hotkey_latched.get(name, False)
            self._hotkey_latched[name] = active
            if active and not prev:
                self._wake_anim_timer()
                self._handle_hotkey(name)
        self._sync_input_poll_interval()

    def _sync_input_poll_interval(self) -> None:
        if not self.enable_global_hooks or not self._input_timer.isActive(): return
        want_ms = compute_input_poll_interval_ms(self.sim, visible=self.isVisible(), hidden_by_follow=self._hidden_by_follow, hidden_by_fullscreen=self._hidden_by_fullscreen, dragging=self._dragging, focus_mode=self.focus_mode)
        if want_ms != self._last_input_poll_ms:
            self._last_input_poll_ms = want_ms; self._input_timer.setInterval(want_ms)

    def _handle_hotkey(self, name: str) -> None:
        dispatch = {"lock": lambda: self.set_locked(not self.locked), "focus": lambda: self.set_focus_mode(not self.focus_mode), "bubble": self.toggle_task_bubble, "hud": self.cycle_key_hud_mode, "frame": self.cycle_framing, "squeeze": lambda: self.set_squeezed(not self.squeezed), "goodnight": self.start_goodnight, "exp5": self.sim.trigger_headpat}
        if name in dispatch: dispatch[name]()
        elif name in _EXP_PRESETS:
            mode, dur, q_zh, q_en = _EXP_PRESETS[name]
            self.sim.set_expression(mode, dur, q_en if resolve_language(self.language) == "en" else q_zh)

    def _wake_anim_timer(self) -> None:
        if self._last_anim_fps != 60:
            self._last_anim_fps = 60; self._anim_timer.setInterval(16)
        if self.enable_global_hooks and self._input_timer.isActive() and self._last_input_poll_ms != 20:
            self._last_input_poll_ms = 20; self._input_timer.setInterval(20)

    def _on_tick(self) -> None:
        now = time.monotonic()
        raw_dt = max(0.004, now - self._last_frame_at)
        self._last_frame_at = now
        dt = min(0.25, raw_dt)
        if self.enable_global_hooks and self.isVisible():
            self.sim.record_work_activity(min(0.05, dt))

        m = self._compute_layout_metrics()
        if m["stage_h"] > 0 and not self.squeezed and self.mouse_tracking:
            cursor = QCursor.pos()
            cur_xy = (cursor.x(), cursor.y())
            if self._last_cursor_global is None or (abs(cur_xy[0] - self._last_cursor_global[0]) + abs(cur_xy[1] - self._last_cursor_global[1])) >= 6:
                if self._last_cursor_global is not None:
                    self._last_cursor_change_at = now
                self._last_cursor_global = cur_xy
                head_global = self.mapToGlobal(QPointF(m["w"] * 0.5, m["stage_y"] + m["stage_h"] * 0.25).toPoint())
                rx, ry = cursor.x() - head_global.x(), cursor.y() - head_global.y()
                self.sim.set_target_gaze(max(-1.0, min(1.0, rx / 380.0)), max(-1.0, min(1.0, ry / 260.0)))
                stage_top_left = self.mapToGlobal(QPointF(0.0, m["stage_y"]).toPoint())
                bnx, bny = self.sim.widget_to_base_norm(
                    cursor.x() - stage_top_left.x(),
                    cursor.y() - stage_top_left.y(),
                    m["w"],
                    m["stage_h"],
                )
                self.sim.set_cursor_stage_target(bnx * self.sim.base_w, bny * self.sim.base_h)
                if self.enable_global_hooks and self.isVisible():
                    self.sim.feed_cursor_motion(rx, ry, min(0.05, dt))

        if (now - self._last_scene_eval_at) >= 0.45:
            self._last_scene_eval_at = now
            self._refresh_active_scene(now)
        if self.bubble_visible and not self.bubble_pinned and (now - self.bubble_shown_at) >= self.bubble_duration_sec:
            self.bubble_visible = False
            self._apply_window_geometry(initial=False)

        rem = dt
        while rem > 0.0:
            chunk = min(0.05, rem)
            self._latest_frame = self.sim.step(chunk)
            rem -= chunk
        if self.sim.entrance_phase == "zoom_in" and self.framing == "full":
            self.framing = "half"
        if self._latest_frame.get("goodnight_finished"):
            self.sim.cancel_goodnight()
            self.hide()
            if self.tray_icon is not None:
                en = resolve_language(self.language) == "en"
                self.tray_icon.showMessage("Gemini Cat Goodnight" if en else "Gemini 娘晚安休眠", "Signing off for today~ Double-click tray icon to wake me nya 🌙" if en else "今日收工啦~ 双击系统托盘小头像随时唤醒我喵 🌙", QSystemTrayIcon.MessageIcon.Information, 3000)
        target_fps = compute_desktop_target_fps(
            self.sim,
            dragging=self._dragging,
            visible=self.isVisible(),
            framing=self.framing,
            agent_state=str(getattr(self, "_agent_state", {}).get("state") or "idle"),
            whisper_active=bool(self._latest_frame.get("whisper_active")),
            bubble_visible=self.bubble_visible,
            gaze_settling=(now - self._last_cursor_change_at) < 0.6,
            focus_mode=self.focus_mode,
        )
        if target_fps != self._last_anim_fps:
            self._last_anim_fps = target_fps
            self._anim_timer.setInterval(max(16, round(1000.0 / target_fps)))
        self.update()

    def paintEvent(self, _event) -> None:  # noqa: N802
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.TextAntialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)

        frame = self._latest_frame
        simplify_props = frame["simplify_props"] = should_simplify_props(self.scale_factor)
        gn_alpha = max(0.0, min(1.0, float(frame.get("goodnight_alpha", 1.0))))
        if gn_alpha < 0.999:
            painter.setOpacity(gn_alpha)
        m, sc = self._compute_layout_metrics(), self.scale_factor

        if self.squeezed:
            paint_squeezed_peek(painter, QRectF(0, 0, m["w"], m["h"]), frame, sim=self.sim, layer_pixmaps=self.layer_pixmaps, scale_factor=sc)
            return
        if self.framing == "capsule":
            if self.bubble_visible and self.bubble_event is not None:
                paint_micro_bubble(painter, QRectF(4, 4, m["w"] - 8, m["bubble_h"] - 8), self.bubble_event, scale_factor=sc)
            paint_capsule(painter, QRectF(4, m["hud_y"] + 2, m["w"] - 8, m["hud_h"] - 4), bubble_event=self.bubble_event, locked=self.locked, scale_factor=sc, lang=resolve_language(self.language))
            return

        stage_rect = QRectF(0, m["stage_y"], m["w"], m["stage_h"])

        def _draw_stage(p: QPainter, srect: QRectF) -> None:
            paint_stage_backdrop_overlays(p, srect, frame, sim=self.sim, manifest=self.manifest, layer_pixmaps=self.layer_pixmaps, scale_factor=sc, compact_perch=False)
            cat_vis = bool(frame.get("cat_visible", True))
            split_kb = cat_vis and (not simplify_props) and self.key_hud_mode == "desk" and bool(frame.get("key_press_anim"))
            if split_kb:
                kb_drop = 0.0 if abs(float(frame.get("entrance_offset_x", 0.0))) > 1.5 else (
                    max(float(frame.get("left_tap_pulse", 0.0)), float(frame.get("right_tap_pulse", 0.0))) * 0.55
                    + float(frame.get("kb_tap_offset", 0.0))
                )
                self.stage_renderer.render_to_painter(p, srect, frame, compact_perch=False, pass_stage="under_hands")
                paint_desk_keyboard_overlay(p, srect, frame, sim=self.sim, manifest=self.manifest, layer_pixmaps=self.layer_pixmaps, scale_factor=sc, kb_drop=kb_drop, show_key_heatmap=self.show_key_heatmap, key_counts=self._cached_key_counts)
                self.stage_renderer.render_to_painter(p, srect, frame, compact_perch=False, pass_stage="hands_only")
            elif cat_vis:
                self.stage_renderer.render_to_painter(p, srect, frame, compact_perch=False)
            paint_stage_foreground_overlays(
                p, srect, frame, sim=self.sim, manifest=self.manifest, layer_pixmaps=self.layer_pixmaps,
                key_hud_mode=self.key_hud_mode, show_key_bubbles=self.show_key_bubbles, scale_factor=sc, compact_perch=False,
                arm_joints=getattr(self.stage_renderer, "last_arm_joints", None),
                show_key_heatmap=self.show_key_heatmap, key_counts=self._cached_key_counts,
                skip_desk_overlay=split_kb,
            )

        paint_stage_with_bottom_fade(painter, stage_rect, _draw_stage, enabled=(self.framing in ("half", "micro")))
        self._bubble_pin_rect, self._bubble_close_rect = paint_hud_and_bubbles(
            painter, self, m, stage_rect, frame, compact_perch=False,
            show_key_heatmap=self.show_key_heatmap, key_counts=self._cached_key_counts,
        )

    def mousePressEvent(self, event) -> None:  # noqa: N802
        if self.locked:
            return
        if event.button() == Qt.MouseButton.LeftButton:
            self._wake_anim_timer()
            pos = event.position()
            if not self.squeezed and self._agent_badge_rect.contains(pos) and self._agent_state.get("conversationId"):
                request_jump_to_conversation(self.task_events_path.parent, self._agent_state.get("conversationId"))
                return
            if self.bubble_visible and self.bubble_event is not None and not self.squeezed:
                if self._bubble_close_rect.contains(pos):
                    self.bubble_visible = self.bubble_pinned = False
                    self.update()
                    return
                if self._bubble_pin_rect.contains(pos):
                    self.bubble_pinned = not self.bubble_pinned
                    self.update()
                    return
            self._dragging, self._drag_moved = True, False
            gpos = event.globalPosition()
            self._drag_press_global, self._drag_start_pos, self._press_local = gpos.toPoint(), self.pos(), pos
            self._last_drag_global, self._last_drag_sample_at = QPointF(gpos.x(), gpos.y()), time.monotonic()
            event.accept()
        elif event.button() == Qt.MouseButton.RightButton:
            self._build_context_menu().exec(event.globalPosition().toPoint())
            event.accept()

    def mouseMoveEvent(self, event) -> None:  # noqa: N802
        if self._dragging and (event.buttons() & Qt.MouseButton.LeftButton):
            gpos, now = event.globalPosition(), time.monotonic()
            dt_drag = max(0.004, now - self._last_drag_sample_at)
            self.sim.feed_drag_velocity((gpos.x() - self._last_drag_global.x()) / dt_drag, (gpos.y() - self._last_drag_global.y()) / dt_drag)
            self._last_drag_global, self._last_drag_sample_at = QPointF(gpos.x(), gpos.y()), now
            delta = gpos.toPoint() - self._drag_press_global
            if delta.manhattanLength() > 4:
                self._drag_moved = True
            m = self._compute_layout_metrics()
            nx, ny = clamp_position_screens(
                self._drag_start_pos.x() + delta.x(),
                self._drag_start_pos.y() + delta.y(),
                m["w"],
                m["h"],
                self._all_available_screen_tuples(),
            )
            self.move(nx, ny)
            event.accept()

    def mouseReleaseEvent(self, event) -> None:  # noqa: N802
        if event.button() == Qt.MouseButton.LeftButton and self._dragging:
            self._dragging = False
            if self._drag_moved:
                self.sim.trigger_drag_release()
                if not self.squeezed:
                    pos = self.pos()
                    self._saved_normal_pos = (pos.x(), pos.y())
                    self.config.update({"x": pos.x(), "y": pos.y()})
            else:
                self._handle_short_click(self._press_local)
            event.accept()

    def wheelEvent(self, event) -> None:  # noqa: N802
        if self.locked:
            return
        dy = event.angleDelta().y()
        if dy != 0:
            self.set_scale(self.scale_factor + (0.06 if dy > 0 else -0.06))
            event.accept()

    def _handle_short_click(self, pos: QPointF) -> None:
        if self.squeezed:
            self.set_squeezed(False, persist=True)
            return
        if self.framing == "capsule":
            self.set_framing("full")
            return
        m = self._compute_layout_metrics()
        if m["stage_y"] <= pos.y() <= m["stage_y"] + m["stage_h"]:
            part = self.sim.hit_test_part(pos.x(), pos.y() - m["stage_y"], float(m["w"]), float(m["stage_h"]))
            if self.sim.trigger_part_hit(part) == "outside":
                self.sim.spawn_sparkles(self.sim.anchor_head[0], self.sim.anchor_head[1], count=4)
            self.update()

    def _build_context_menu(self) -> QMenu:
        if self._ctx_menu is None:
            self._ctx_menu = QMenu(self)
        else:
            self._ctx_menu.clear()
        self._populate_context_menu(self._ctx_menu)
        return self._ctx_menu

    def _populate_context_menu(self, menu: QMenu) -> None:
        populate_pet_context_menu(menu, self)

    def _toggle_follow_antigravity(self, checked: bool) -> None:
        self.follow_antigravity = bool(checked)
        self.config.update({"follow_antigravity": self.follow_antigravity})
        if not self.follow_antigravity and self._hidden_by_follow:
            self._hidden_by_follow = False
            self.show()

    def _toggle_visibility(self) -> None:
        if self.isVisible(): self.hide()
        else:
            self._hidden_by_follow = False; self.show(); self.raise_()
            if self.locked: self._apply_win32_click_through(True)
    def hideEvent(self, event) -> None:  # noqa: N802
        for timer in (self._anim_timer, self._task_timer):
            if timer.isActive(): timer.stop()
        if (self._hidden_by_follow or self._hidden_by_fullscreen) and self.enable_global_hooks:
            self._last_input_poll_ms = 300
            self._input_timer.setInterval(300)
        elif self._input_timer.isActive():
            self._input_timer.stop()
        super().hideEvent(event)
    def showEvent(self, event) -> None:  # noqa: N802
        self._last_frame_at = time.monotonic()
        if not self._anim_timer.isActive(): self._anim_timer.start()
        if self.enable_global_hooks:
            self._last_input_poll_ms = 20
            self._input_timer.setInterval(20)
            for t_obj in (self._input_timer, self._task_timer):
                if not t_obj.isActive(): t_obj.start()
        super().showEvent(event)

    def closeEvent(self, event) -> None:  # noqa: N802
        for timer in (self._anim_timer, self._input_timer, self._task_timer):
            if timer.isActive(): timer.stop()
        self.typing_stats.flush(force=True)
        for pop in (self._stats_popup, self._owner_style_popup, self._owner_style_notice, self._privacy_dialog):
            if pop is not None: pop.close()
        self.stage_renderer.cleanup(); super().closeEvent(event)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Gemini Cat Transparent Desktop Pet")
    parser.add_argument("--no-singleton", action="store_true", help="Skip single-instance PID takeover")
    parser.add_argument("--skip-entrance", action="store_true", help="Skip startup entrance choreography")
    args = parser.parse_args(argv)
    if not args.no_singleton:
        ensure_single_instance(default_plugin_data_dir() / "desktop-pet.pid")
    app = QApplication(sys.argv[:1])
    app.setQuitOnLastWindowClosed(False)
    win = GeminiCatPetWindow(enable_global_hooks=True, skip_entrance=args.skip_entrance)
    win.quit_requested.connect(app.quit)
    win.show()
    if win.locked:
        QTimer.singleShot(40, lambda: win._apply_win32_click_through(True))
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
