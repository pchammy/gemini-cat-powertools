"""Companion translucent roaming walker window for Windows Desktop Pet."""

from __future__ import annotations

from collections import OrderedDict
import math
import random
import time
from pathlib import Path
from typing import Any, Callable

from PyQt6.QtCore import QPointF, QRectF, Qt, QTimer
from PyQt6.QtGui import (
    QColor,
    QCursor,
    QFont,
    QFontMetricsF,
    QPainter,
    QPainterPath,
    QPen,
    QPixmap,
    QRadialGradient,
)
from PyQt6.QtWidgets import QWidget

from pet_core import ROAM_ACTION_SPECS, SHARED_RULES, load_outfit_manifest, normalize_outfit_id
from pet_platform import get_ui_font_family

_UI_FONT = get_ui_font_family()
_ROAM_CFG = SHARED_RULES.get("roam") or {}
_WALK_SPEED = float(_ROAM_CFG.get("idleWalkSpeedPxPerSec") or 74.0)
_WALK_DUR_MIN = float(_ROAM_CFG.get("idleWalkDurMinSec") or 2.2)
_WALK_DUR_MAX = float(_ROAM_CFG.get("idleWalkDurMaxSec") or 6.2)
_STRIDE_HALF_PX = float(_ROAM_CFG.get("strideHalfPx") or 66.0)
_CRAWL_SPEED = float(_ROAM_CFG.get("crawlSpeedPxPerSec") or 68.0)
_CRAWL_STRIDE_HALF_PX = float(_ROAM_CFG.get("crawlStrideHalfPx") or 42.0)
_CRAWL_DUR_MIN = float(_ROAM_CFG.get("crawlDurMinSec") or 0.9)
_CRAWL_DUR_MAX = float(_ROAM_CFG.get("crawlDurMaxSec") or 2.8)
_TURN_HOLD_SEC = float(_ROAM_CFG.get("returnTurnHoldSec") or 1.35)
_EXIT_HOP_SEC = float(_ROAM_CFG.get("idleStandWalkOutSec") or 0.72)
_ENTER_HOP_SEC = float(_ROAM_CFG.get("idleReturnEnterSec") or 0.68)


def _ease_in_out_cubic(u: float) -> float:
    x = max(0.0, min(1.0, u))
    return 4.0 * x * x * x if x < 0.5 else 1.0 - ((-2.0 * x + 2.0) ** 3) / 2.0


class RoamWalkerWindow(QWidget):
    """Frameless, non-focus-stealing, click-through companion walker window."""

    def __init__(
        self,
        *,
        plugin_root: Path | str,
        on_phase_change: Callable[[bool], None] | None = None,
        on_finished: Callable[[], None] | None = None,
        on_interact: Callable[[str], None] | None = None,
        interactive: bool = False,
    ) -> None:
        super().__init__(None)
        self.plugin_root = Path(plugin_root)
        self._on_phase_change = on_phase_change
        self._on_finished = on_finished
        self._on_interact = on_interact
        self._interactive = bool(interactive)

        flags = (
            Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
            | Qt.WindowType.Tool
            | Qt.WindowType.WindowDoesNotAcceptFocus
        )
        if not self._interactive:
            flags |= Qt.WindowType.WindowTransparentForInput
        self.setWindowFlags(flags)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, not self._interactive)
        if self._interactive:
            self.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))

        self._outfit = "starry-dress"
        self._lang = "zh"
        self._scale = 0.9
        self._box_size = 240
        self._bubble_h = 66
        self._pix_cache: OrderedDict[str, tuple[QPixmap, float, float]] = OrderedDict()
        self._max_pix_cache_entries: int = 48
        self._outfit_manifest = load_outfit_manifest(self.plugin_root)

        self.phase = "none"
        self._elapsed = 0.0
        self._last_tick_at = 0.0
        self._pet_bounce = 0.0
        self._plan: dict[str, Any] | None = None
        self._active_frame_key = "roam_walk-a"
        self._facing_right = False
        self._walk_phase = 0.0
        self._lean_deg = 0.0
        self._alpha = 1.0
        self._jump_frac = 0.0
        self._tr_squash_x = 1.0
        self._tr_squash_y = 1.0
        self._dust_burst = 0.0
        self._bubble_text = ""

        self._timer = QTimer(self)
        self._timer.setInterval(33)
        self._timer.timeout.connect(self._tick)

    def set_interactive(self, enabled: bool) -> None:
        """Toggle clickability so unlocked users can pet or recall the roaming companion."""
        target = bool(enabled)
        if target == self._interactive:
            return
        self._interactive = target
        was_visible = self.isVisible()
        # Clear WA_TransparentForMouseEvents before updating WindowTransparentForInput (Qt6 caches the coupling).
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, not target)
        self.setWindowFlag(Qt.WindowType.WindowTransparentForInput, not target)
        if target:
            self.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))
        else:
            self.unsetCursor()
        if was_visible:
            self.show()

    def mousePressEvent(self, event) -> None:  # noqa: N802
        if not self._interactive or self.phase == "none":
            super().mousePressEvent(event)
            return
        if event.button() == Qt.MouseButton.RightButton:
            if self._on_interact:
                self._on_interact("recall")
            self.cancel_and_return()
            event.accept()
            return
        if event.button() == Qt.MouseButton.LeftButton:
            self._pet_bounce = 1.0
            self._bubble_text = (
                "Pat-pat! Heading back whenever you double-click nya ♡"
                if self._lang == "en"
                else "被捉到摸摸头啦~ 双击我就回椅子上喵 ♡"
            )
            if self._on_interact:
                self._on_interact("pet")
            self.update()
            event.accept()
            return
        super().mousePressEvent(event)

    def mouseDoubleClickEvent(self, event) -> None:  # noqa: N802
        if self._interactive and self.phase != "none" and event.button() == Qt.MouseButton.LeftButton:
            if self._on_interact:
                self._on_interact("recall")
            self.cancel_and_return()
            event.accept()
            return
        super().mouseDoubleClickEvent(event)

    @property
    def is_roaming(self) -> bool:
        return self.phase != "none"

    def reload_manifest(self) -> None:
        self._outfit_manifest = load_outfit_manifest(self.plugin_root)
        self._pix_cache.clear()

    def _outfit_entry(self, outfit_id: str) -> dict[str, Any] | None:
        oid = normalize_outfit_id(outfit_id)
        for item in self._outfit_manifest.get("outfits") or []:
            if isinstance(item, dict) and item.get("id") == oid:
                return item
        return None

    def _frame_draw_scale(self, outfit_id: str, key: str) -> float:
        oid = normalize_outfit_id(outfit_id)
        entry = self._outfit_entry(oid) or {}
        roam_meta = (entry.get("roamFrames") or {}).get(key) or {}
        raw = roam_meta.get("drawScale")
        if raw is not None:
            return float(raw)
        return 1.0

    def _resolve_walk_frame_key(self, outfit_id: str, walk_phase: float) -> str:
        oid = normalize_outfit_id(outfit_id)
        entry = self._outfit_entry(oid) or {}
        roam_frames = entry.get("roamFrames") or {}
        if "roam_walk-0" in roam_frames and "roam_walk-4" in roam_frames:
            idx = int(math.floor(((float(walk_phase) * 0.78) / (math.pi * 2.0)) * 8.0)) % 8
            return f"roam_walk-{idx}"
        use_b = (int(float(walk_phase) / math.pi) % 2) == 1
        return "roam_walk-b" if use_b else "roam_walk-a"

    def _load_frame(self, outfit_id: str, key: str) -> tuple[QPixmap | None, float, float]:
        oid = normalize_outfit_id(outfit_id)
        cache_id = f"{oid}:{key}"
        if cache_id in self._pix_cache:
            self._pix_cache.move_to_end(cache_id)
            return self._pix_cache[cache_id]
        entry = self._outfit_entry(oid) or {}
        roam_meta = (entry.get("roamFrames") or {}).get(key) or {}
        media_dir = self.plugin_root / "media"
        candidates: list[Path] = []
        if roam_meta.get("url"):
            candidates.append(media_dir / str(roam_meta["url"]))
        candidates.append(media_dir / "actions" / oid / f"{key}.webp")
        if oid == "starry-dress" and key in ("roam_walk-a", "roam_walk-b", "roam_pickup", "roam_inspect"):
            candidates.append(media_dir / (key.replace("_", "-") + ".webp"))
        for p in candidates:
            if p.exists():
                pm = QPixmap(str(p))
                if not pm.isNull():
                    shoe_y = float(roam_meta.get("shoeY") or 0.949)
                    anchor_x = float(roam_meta.get("anchorX") or 0.5)
                    self._pix_cache[cache_id] = (pm, shoe_y, anchor_x)
                    self._pix_cache.move_to_end(cache_id)
                    while len(self._pix_cache) > self._max_pix_cache_entries:
                        self._pix_cache.popitem(last=False)
                    return pm, shoe_y, anchor_x
        return None, 0.949, 0.5

    def start_roam(
        self,
        *,
        home_rect: tuple[int, int, int, int],
        work_area: tuple[int, int, int, int],
        outfit: str = "starry-dress",
        lang: str = "zh",
        scale: float = 0.9,
        action_id: str | None = None,
    ) -> bool:
        if self.phase != "none":
            return False
        hx, hy, hw, hh = home_rect
        ax, ay, aw, ah = work_area
        if aw < 360 or ah < 260:
            return False
        self._outfit = normalize_outfit_id(outfit)
        self._lang = "en" if lang == "en" else "zh"
        self._scale = max(0.6, min(1.4, float(scale)))
        self._box_size = round(238 * max(0.8, min(1.22, self._scale)))
        self._bubble_h = 66
        win_w = self._box_size + 36
        win_h = self._box_size + self._bubble_h
        self.resize(win_w, win_h)

        walk_a, _, _ = self._load_frame(self._outfit, "roam_walk-a")
        if walk_a is None:
            return False

        specs = list(ROAM_ACTION_SPECS)
        avail_specs = [s for s in specs if self._load_frame(self._outfit, str(s["id"]))[0] is not None]
        pick_pool = avail_specs if avail_specs else specs
        chosen = next((s for s in specs if s["id"] == action_id), None) if action_id else random.choice(pick_pool)
        if chosen is None:
            chosen = pick_pool[0]
        dest_key = str(chosen["id"])
        dest_pm, _, _ = self._load_frame(self._outfit, dest_key)
        if dest_pm is None:
            fallback = next((s for s in avail_specs if s["id"] == "roam_inspect"), avail_specs[0] if avail_specs else None)
            if fallback is not None:
                chosen = fallback
                dest_key = str(fallback["id"])
            else:
                dest_key = "roam_walk-a"

        home_cx = hx + hw * 0.5
        prefer_left = home_cx >= (ax + aw * 0.45)
        exit_x = (hx - win_w * 0.16) if prefer_left else (hx + hw - win_w * 0.84)
        exit_x = max(float(ax), min(float(ax + aw - win_w), exit_x))
        ground_y = float(ay + ah - self._box_size - self._bubble_h)
        exit_y = max(float(ay), min(ground_y, float(hy + hh - win_h + 10)))

        span = max(140.0, min(520.0, aw * 0.34))
        raw_dest_x = (exit_x - span - random.random() * 90.0) if prefer_left else (exit_x + span + random.random() * 90.0)
        dest_x = max(float(ax + 12), min(float(ax + aw - win_w - 12), raw_dest_x))
        if abs(dest_x - exit_x) < 110.0:
            dest_x = float(ax + 24) if prefer_left else float(ax + aw - win_w - 24)

        walk_dist = abs(dest_x - exit_x)
        # Slow, natural stroll pace synced to sharedRules.roam (~74 px/s)
        walk_dur = max(_WALK_DUR_MIN, min(_WALK_DUR_MAX, walk_dist / _WALK_SPEED))
        hold_dur = float(chosen.get("hold_sec") or 3.4)
        t1 = _EXIT_HOP_SEC
        t2 = t1 + walk_dur
        t3 = t2 + hold_dur
        t4 = t3 + walk_dur
        t5 = t4 + _ENTER_HOP_SEC

        self._plan = {
            "exit": (exit_x, exit_y),
            "dest": (dest_x, ground_y),
            "dest_key": dest_key,
            "bubble": str(chosen["en"] if self._lang == "en" else chosen["zh"]),
            "t1": t1,
            "t2": t2,
            "t3": t3,
            "t4": t4,
            "t5": t5,
        }
        self._elapsed = 0.0
        self._last_tick_at = time.monotonic()
        self._pet_bounce = 0.0
        self.phase = "exit_chair"
        self._bubble_text = ""
        self._alpha = 1.0
        self._dust_burst = 1.0
        self.move(round(exit_x), round(exit_y))
        if self._on_phase_change:
            self._on_phase_change(True)
        self.show()
        self._timer.start()
        self.update()
        return True

    def cancel_and_return(self, *, immediate: bool = False) -> None:
        if self.phase == "none":
            return
        if immediate or self._plan is None:
            self._finish()
            return
        if self.phase in ("walk_back", "enter_chair"):
            return
        cur_x, cur_y = float(self.x()), float(self.y())
        self._plan["dest"] = (cur_x, cur_y)
        self._plan["t3"] = self._elapsed
        rem_walk = max(0.85, min(3.4, abs(self._plan["exit"][0] - cur_x) / max(60.0, _WALK_SPEED * 1.6)))
        self._plan["t4"] = self._elapsed + rem_walk
        self._plan["t5"] = self._plan["t4"] + _ENTER_HOP_SEC
        self._bubble_text = ""
        self.phase = "walk_back"

    def start_composer_crawl(
        self,
        *,
        start_pt: tuple[float, float],
        dest_pt: tuple[float, float],
        word: str = "",
        outfit: str = "starry-dress",
        lang: str = "zh",
        scale: float = 0.9,
    ) -> bool:
        """Play A8 back-facing all-fours crawl down -> turn-around -> hold word sequence."""
        if self.phase != "none":
            return False
        self._outfit = normalize_outfit_id(outfit)
        self._lang = "en" if lang == "en" else "zh"
        self._scale = max(0.6, min(1.4, float(scale)))
        self._box_size = round(238 * max(0.8, min(1.22, self._scale)))
        self._bubble_h = 66
        self.resize(self._box_size + 36, self._box_size + self._bubble_h)
        sx, sy = float(start_pt[0]), float(start_pt[1])
        dx, dy = float(dest_pt[0]), float(dest_pt[1])
        crawl_dist = math.hypot(dx - sx, dy - sy)
        crawl_dur = max(_CRAWL_DUR_MIN, min(_CRAWL_DUR_MAX, crawl_dist / _CRAWL_SPEED))
        self._plan = {
            "mode": "composer_crawl",
            "exit": (sx, sy),
            "dest": (dx, dy),
            "dest_key": "roam_turn_hold",
            "bubble": f"「{word}」" if word else ("Picked up a word nya ✨" if self._lang == "en" else "拾到小词啦喵 ✨"),
            "t1": crawl_dur,
            "t2": crawl_dur + _TURN_HOLD_SEC,
            "t3": crawl_dur + _TURN_HOLD_SEC + 1.2,
            "t4": crawl_dur + _TURN_HOLD_SEC + 1.2,
            "t5": crawl_dur + _TURN_HOLD_SEC + 1.2,
        }
        self._elapsed = 0.0
        self._last_tick_at = time.monotonic()
        self._pet_bounce = 0.0
        self.phase = "return_crawl_down"
        self._bubble_text = ""
        self._alpha = 1.0
        self.move(round(sx), round(sy))
        if self._on_phase_change:
            self._on_phase_change(True)
        self.show()
        self._timer.start()
        self.update()
        return True

    def _resolve_crawl_frame_key(self, outfit_id: str, crawl_phase: float) -> str:
        use_b = (int(float(crawl_phase) / math.pi) % 2) == 1
        has_b = self._load_frame(outfit_id, "roam_crawl_back-b")[0] is not None
        if use_b and has_b:
            return "roam_crawl_back-b"
        # Stay on back-facing roam_crawl_back-a (with climb bob/sway, NEVER mirror-flipped) while -b is pending
        if self._load_frame(outfit_id, "roam_crawl_back-a")[0] is not None:
            return "roam_crawl_back-a"
        return "roam_walk-b" if use_b else "roam_walk-a"

    def _finish(self) -> None:
        self._timer.stop()
        self.phase = "none"
        self._plan = None
        self._bubble_text = ""
        self.hide()
        if self._on_phase_change:
            self._on_phase_change(False)
        if self._on_finished:
            self._on_finished()

    def _tick(self) -> None:
        if self._plan is None:
            self._finish()
            return
        now = time.monotonic()
        dt = max(0.004, min(0.1, now - self._last_tick_at)) if self._last_tick_at > 0.0 else 0.033
        self._last_tick_at = now
        self._elapsed += dt
        if self._pet_bounce > 0.0:
            self._pet_bounce = max(0.0, self._pet_bounce - dt * 3.8)
        self._apply_elapsed(self._elapsed)

    def _apply_elapsed(self, el: float) -> None:
        plan = self._plan
        if plan is None:
            return
        ex_x, ex_y = plan["exit"]
        ds_x, ds_y = plan["dest"]
        t1, t2, t3, t4, t5 = plan["t1"], plan["t2"], plan["t3"], plan["t4"], plan["t5"]
        self._jump_frac = 0.0
        self._walk_phase = 0.0
        self._lean_deg = 0.0
        self._tr_squash_x = 1.0
        self._tr_squash_y = 1.0
        self._dust_burst = 0.0
        self._bubble_text = ""
        self._alpha = 1.0

        if plan.get("mode") == "composer_crawl":
            if el < t1:
                u = el / max(0.01, t1)
                k = _ease_in_out_cubic(u)
                self.phase = "return_crawl_down"
                cx = ex_x + (ds_x - ex_x) * k
                cy = ex_y + (ds_y - ex_y) * k
                dist = math.hypot(cx - ex_x, cy - ex_y)
                self._walk_phase = (dist / _CRAWL_STRIDE_HALF_PX) * math.pi
                self._facing_right = False
                self._active_frame_key = self._resolve_crawl_frame_key(self._outfit, self._walk_phase)
                # Gentle sway while climbing with single roam_crawl_back-a frame (never mirror-flip asymmetric hair/garter)
                if self._active_frame_key == "roam_crawl_back-a" and self._load_frame(self._outfit, "roam_crawl_back-b")[0] is None:
                    self._lean_deg = math.sin(self._walk_phase) * 2.2
                self.move(round(cx), round(cy))
            elif el < t2:
                self.phase = "return_turn_hold"
                self._facing_right = False
                if self._load_frame(self._outfit, "roam_turn_hold")[0] is not None:
                    self._active_frame_key = "roam_turn_hold"
                else:
                    self._active_frame_key = "roam_pickup" if self._load_frame(self._outfit, "roam_pickup")[0] is not None else "roam_wave"
                self._bubble_text = plan["bubble"]
                u_t = (el - t1) / max(0.01, t2 - t1)
                if u_t < 0.2:
                    sq = (u_t / 0.2)
                    self._tr_squash_x = 1.0 + 0.06 * (1.0 - sq)
                    self._tr_squash_y = 1.0 - 0.07 * (1.0 - sq)
                self.move(round(ds_x), round(ds_y))
            elif el < t3:
                self.phase = "arrive_action"
                self._facing_right = False
                self._active_frame_key = "roam_turn_hold" if self._load_frame(self._outfit, "roam_turn_hold")[0] is not None else "roam_wave"
                self._bubble_text = plan["bubble"]
                self.move(round(ds_x), round(ds_y))
            else:
                self._finish()
                return
            self.update()
            return

        if el < t1:
            # Hop-out anticipation + arc + dust burst (ZERO window opacity fade!)
            u = el / max(0.01, t1)
            self.phase = "exit_chair"
            self._facing_right = ds_x > ex_x
            self._active_frame_key = "roam_walk-a"
            hop = math.sin(u * math.pi)
            self._jump_frac = hop * 0.65
            self._dust_burst = max(0.0, 1.0 - u * 1.4)
            if u < 0.28:
                sq = u / 0.28
                self._tr_squash_x = 1.0 + 0.08 * sq
                self._tr_squash_y = 1.0 - 0.10 * sq
            elif u < 0.72:
                self._tr_squash_x = 0.94
                self._tr_squash_y = 1.08
            else:
                lu = (u - 0.72) / 0.28
                self._tr_squash_x = 1.0 + 0.10 * (1.0 - lu)
                self._tr_squash_y = 1.0 - 0.10 * (1.0 - lu)
            self.move(round(ex_x), round(ex_y - hop * 24.0))
        elif el < t2:
            u = (el - t1) / max(0.01, t2 - t1)
            k = _ease_in_out_cubic(u)
            self.phase = "walk_out"
            dx = ds_x - ex_x
            self._facing_right = dx > 0
            cur_x = ex_x + dx * k
            dist_traveled = abs(cur_x - ex_x)
            self._walk_phase = (dist_traveled / _STRIDE_HALF_PX) * math.pi
            self._lean_deg = (2.2 if dx > 0 else -2.2) * math.sin(u * math.pi)
            self._active_frame_key = self._resolve_walk_frame_key(self._outfit, self._walk_phase)
            cur_y = ex_y + (ds_y - ex_y) * k - math.sin(u * math.pi) * max(0.0, min(22.0, abs(ds_y - ex_y) * 0.38))
            self._jump_frac = math.sin(u * math.pi) * (0.30 if abs(ds_y - ex_y) > 8.0 else 0.0)
            self.move(round(cur_x), round(cur_y))
        elif el < t3:
            # 90ms crouch anticipation -> binary peak swap into roam action -> overshoot settle
            self.phase = "arrive_action"
            el_act = el - t2
            rem_act = t3 - el
            if el_act < 0.09:
                au = el_act / 0.09
                self._active_frame_key = "roam_walk-a"
                self._facing_right = False
                self._tr_squash_x = 1.0 + 0.06 * au
                self._tr_squash_y = 1.0 - 0.08 * au
            elif rem_act < 0.09:
                ru = 1.0 - (rem_act / 0.09)
                self._active_frame_key = plan["dest_key"]
                self._facing_right = False
                self._tr_squash_x = 1.0 + 0.06 * ru
                self._tr_squash_y = 1.0 - 0.07 * ru
            else:
                self._facing_right = False
                self._active_frame_key = plan["dest_key"]
                self._bubble_text = plan["bubble"]
                if el_act < 0.255:
                    ou = (el_act - 0.09) / 0.165
                    decay = (1.0 - ou) * (1.0 - ou)
                    self._tr_squash_x = 1.0 - 0.04 * decay
                    self._tr_squash_y = 1.0 + 0.05 * decay
            self.move(round(ds_x), round(ds_y))
        elif el < t4:
            u = (el - t3) / max(0.01, t4 - t3)
            k = _ease_in_out_cubic(u)
            self.phase = "walk_back"
            dx = ex_x - ds_x
            self._facing_right = dx > 0
            cur_x = ds_x + dx * k
            dist_traveled = abs(cur_x - ds_x)
            self._walk_phase = (dist_traveled / _STRIDE_HALF_PX) * math.pi
            self._lean_deg = (2.2 if dx > 0 else -2.2) * math.sin(u * math.pi)
            self._active_frame_key = self._resolve_walk_frame_key(self._outfit, self._walk_phase)
            cur_y = ds_y + (ex_y - ds_y) * k - math.sin(u * math.pi) * max(0.0, min(22.0, abs(ex_y - ds_y) * 0.38))
            self.move(round(cur_x), round(cur_y))
        elif el < t5:
            # Hop back into chair with landing squash & dust burst (ZERO opacity fade!)
            u = (el - t4) / max(0.01, t5 - t4)
            self.phase = "enter_chair"
            self._facing_right = False
            self._active_frame_key = "roam_walk-a"
            hop = math.sin(u * math.pi)
            self._jump_frac = hop * 0.55
            self._dust_burst = max(0.0, (u - 0.45) / 0.55)
            if u < 0.3:
                sq = u / 0.3
                self._tr_squash_x = 1.0 + 0.08 * sq
                self._tr_squash_y = 1.0 - 0.09 * sq
            elif u < 0.78:
                self._tr_squash_x = 0.95
                self._tr_squash_y = 1.06
            else:
                lu = (u - 0.78) / 0.22
                self._tr_squash_x = 1.0 + 0.10 * (1.0 - lu)
                self._tr_squash_y = 1.0 - 0.10 * (1.0 - lu)
            self.move(round(ex_x), round(ex_y - hop * 22.0))
        else:
            self._finish()
            return
        self.update()

    def set_snapshot(
        self,
        *,
        outfit: str = "starry-dress",
        frame_key: str = "roam_walk-a",
        phase: str = "arrive_action",
        bubble_text: str = "",
        facing_right: bool = False,
        alpha: float = 1.0,
        box_size: int = 238,
    ) -> None:
        self._outfit = normalize_outfit_id(outfit)
        self._active_frame_key = frame_key
        self.phase = phase
        self._bubble_text = bubble_text
        self._facing_right = facing_right
        self._alpha = max(0.0, min(1.0, alpha))
        self._box_size = box_size
        self._bubble_h = 56
        self.resize(self._box_size + 36, self._box_size + self._bubble_h)
        self.update()

    def paintEvent(self, _event) -> None:  # noqa: N802
        if self.phase == "none" or self._alpha <= 0.01:
            return
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        p.setRenderHint(QPainter.RenderHint.TextAntialiasing, True)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)
        p.setOpacity(self._alpha)

        w = float(self.width())
        box = float(self._box_size)
        bx = (w - box) * 0.5
        by = float(self._bubble_h)
        pm, shoe_y_norm, anchor_x_norm = self._load_frame(self._outfit, self._active_frame_key)
        if pm is None:
            return

        baseline_y = by + box - 2.0
        shadow_cx = bx + box * (1.0 - anchor_x_norm if self._facing_right else anchor_x_norm)
        s_scale = 1.0 - self._jump_frac * 0.42
        s_rad = max(18.0, box * 0.23 * s_scale)
        sg = QRadialGradient(QPointF(shadow_cx, baseline_y), s_rad)
        sg.setColorAt(0.0, QColor(49, 46, 129, round(78 * (1.0 - self._jump_frac * 0.55))))
        sg.setColorAt(0.6, QColor(99, 102, 241, round(30 * (1.0 - self._jump_frac * 0.55))))
        sg.setColorAt(1.0, QColor(99, 102, 241, 0))
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(sg)
        p.drawEllipse(QPointF(shadow_cx, baseline_y), s_rad, max(5.0, s_rad * 0.18))

        is_walk = self.phase in ("walk_out", "walk_back")
        is_crawl_single = (
            self.phase == "return_crawl_down"
            and self._active_frame_key == "roam_crawl_back-a"
            and self._load_frame(self._outfit, "roam_crawl_back-b")[0] is None
        )
        is_baked_walk = is_walk and len(self._active_frame_key) == 11 and self._active_frame_key.startswith("roam_walk-") and self._active_frame_key[-1].isdigit()
        s_wave = math.sin(self._walk_phase) if ((is_walk and not is_baked_walk) or is_crawl_single) else 0.0
        climb_bob = (-abs(s_wave) * 4.5) if is_crawl_single else 0.0
        walk_bounce = ((-(s_wave * s_wave) * 6.0 if (is_walk and not is_baked_walk) else climb_bob)) - math.sin(self._pet_bounce * math.pi) * 8.0
        squash_amt = (1.0 - s_wave * s_wave) * (0.018 if is_crawl_single else 0.025) if ((is_walk and not is_baked_walk) or is_crawl_single) else 0.0
        draw_scale = self._frame_draw_scale(self._outfit, self._active_frame_key)
        # Compensate JK roam_sit_edge anchorX drift (0.4146 vs Dress 0.4788) so standing<->sitting stays aligned
        anchor_comp_x = (0.4788 - anchor_x_norm) * box if self._active_frame_key == "roam_sit_edge" else 0.0
        if self._facing_right:
            anchor_comp_x = -anchor_comp_x
        draw_y_offset = baseline_y - box * shoe_y_norm + walk_bounce
        sx_tot = (1.0 + squash_amt) * self._tr_squash_x * draw_scale
        sy_tot = (1.0 - squash_amt * 0.85) * self._tr_squash_y * draw_scale

        if self._dust_burst > 0.04:
            p.setPen(Qt.PenStyle.NoPen)
            for idx in range(5):
                spread = (idx - 2) * 16.0 * (1.1 - self._dust_burst * 0.4)
                dr = (6.0 + (idx % 2) * 3.0) * self._dust_burst
                p.setBrush(QColor(226, 232, 240, round(190 * self._dust_burst)))
                p.drawEllipse(QPointF(shadow_cx + spread, baseline_y - 4.0 - (1.0 - self._dust_burst) * 10.0), dr * 1.2, dr * 0.8)

        p.save()
        p.translate(w * 0.5 + anchor_comp_x, baseline_y + walk_bounce)
        p.scale((-1.0 if self._facing_right else 1.0) * sx_tot, sy_tot)
        if (is_walk or is_crawl_single) and abs(self._lean_deg) > 0.01:
            p.rotate(self._lean_deg * 0.25 if is_baked_walk else self._lean_deg)
        p.translate(-w * 0.5, -(baseline_y + walk_bounce))
        p.drawPixmap(QRectF(bx, draw_y_offset, box, box), pm, QRectF(pm.rect()))
        p.restore()

        if self._bubble_text:
            self._paint_bubble(p, w, by)

    def _paint_bubble(self, p: QPainter, w: float, by: float) -> None:
        font = QFont(_UI_FONT, 8)
        font.setPointSizeF(8.6)
        font.setWeight(QFont.Weight.DemiBold)
        p.setFont(font)
        fm = QFontMetricsF(font)
        max_tw = max(136.0, w - 24.0)
        flags = Qt.AlignmentFlag.AlignCenter | Qt.TextFlag.TextWordWrap
        text_bounds = fm.boundingRect(QRectF(0.0, 0.0, max_tw - 18.0, 56.0), int(flags), self._bubble_text)
        line_h = fm.lineSpacing()
        max_h = line_h * 2.0 + 4.0
        text_h = min(max_h, max(line_h, text_bounds.height() + 2.0))
        tw = min(max_tw, max(84.0, text_bounds.width() + 22.0))
        th = text_h + 12.0
        rect = QRectF((w - tw) * 0.5, max(2.0, by - th - 8.0), tw, th)
        path = QPainterPath()
        path.addRoundedRect(rect, 11.0, 11.0)
        p.fillPath(path, QColor(255, 255, 255, 240))
        p.setPen(QPen(QColor(165, 180, 252, 220), 1.3))
        p.drawPath(path)

        tail = QPainterPath()
        cx = w * 0.5
        tail.moveTo(cx - 5.0, rect.bottom() - 0.5)
        tail.lineTo(cx, rect.bottom() + 6.0)
        tail.lineTo(cx + 5.0, rect.bottom() - 0.5)
        tail.closeSubpath()
        p.fillPath(tail, QColor(255, 255, 255, 240))
        p.drawLine(QPointF(cx - 5.0, rect.bottom() - 0.5), QPointF(cx, rect.bottom() + 6.0))
        p.drawLine(QPointF(cx, rect.bottom() + 6.0), QPointF(cx + 5.0, rect.bottom() - 0.5))

        p.setPen(QColor(49, 46, 129))
        text_rect = rect.adjusted(8.0, 4.0, -8.0, -4.0)
        p.drawText(text_rect, int(flags), self._bubble_text)


def paint_roam_away_cue(p: QPainter, srect: QRectF, sc: float, lang: str) -> None:
    """Draw a subtle starry status pill while the pet is away strolling."""
    pill = QRectF(srect.center().x() - 62.0 * sc, srect.bottom() - 48.0 * sc, 124.0 * sc, 24.0 * sc)
    p.save()
    p.setBrush(QColor(255, 255, 255, 210))
    p.setPen(QPen(QColor(165, 180, 252, 200), 1.1))
    p.drawRoundedRect(pill, 12.0 * sc, 12.0 * sc)
    p.setPen(QColor(67, 56, 202))
    p.setFont(QFont("Segoe UI", max(7, round(8.5 * sc)), QFont.Weight.DemiBold))
    p.drawText(pill, Qt.AlignmentFlag.AlignCenter, "Out strolling~" if lang == "en" else "离座散步中~")
    p.restore()
