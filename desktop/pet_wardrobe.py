"""Visual portrait wardrobe gallery widget embedded directly inside the PyQt6 context menu."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, Callable

_LOG = logging.getLogger("gemini_cat.wardrobe")

from PyQt6.QtCore import QSize, Qt, pyqtSignal
from PyQt6.QtGui import QColor, QCursor, QFont, QPainter, QPainterPath, QPen, QPixmap
from PyQt6.QtWidgets import (
    QGridLayout,
    QLabel,
    QScrollArea,
    QVBoxLayout,
    QWidget,
    QWidgetAction,
)

from pet_core import load_outfit_manifest, normalize_outfit_id
from pet_platform import get_ui_font_family

_UI_FONT = get_ui_font_family()
_PORTRAIT_THUMB_CACHE: dict[tuple[str, int, int, int, int], QPixmap] = {}


def _load_portrait_thumbnail(portrait_path: Path | None, width: int = 108, height: int = 122) -> tuple[QPixmap | None, QPixmap | None]:
    """Load and cache scaled portrait thumbnails keyed by path + mtime_ns + file size."""
    if portrait_path is None or not portrait_path.exists():
        return None, None
    try:
        st = portrait_path.stat()
        key = (str(portrait_path.resolve()), int(st.st_mtime_ns), int(st.st_size), int(width), int(height))
    except OSError:
        return None, None
    cached = _PORTRAIT_THUMB_CACHE.get(key)
    if cached is not None:
        return cached, cached
    pm = QPixmap(str(portrait_path))
    if pm.isNull():
        return None, None
    scaled = pm.scaled(
        QSize(width, height),
        Qt.AspectRatioMode.KeepAspectRatio,
        Qt.TransformationMode.SmoothTransformation,
    )
    if len(_PORTRAIT_THUMB_CACHE) > 24:
        _PORTRAIT_THUMB_CACHE.clear()
    _PORTRAIT_THUMB_CACHE[key] = scaled
    return scaled, scaled


def _outfit_is_preview(entry: dict[str, Any] | None) -> bool:
    if not isinstance(entry, dict):
        return False
    if entry.get("atlasBuilt") is False:
        return True
    if entry.get("hasFullExpressions") is False:
        return True
    return False


class _OutfitPortraitCard(QWidget):
    clicked = pyqtSignal(str)

    def __init__(
        self,
        outfit_id: str,
        label: str,
        desc: str,
        portrait_path: Path | None,
        *,
        active: bool = False,
        is_preview: bool = False,
        parent: QWidget | None = None,
    ) -> None:
        super().__init__(parent)
        self.outfit_id = outfit_id
        self.active = active
        self.is_preview = bool(is_preview)
        self._hovered = False
        self.setFixedSize(124, 178)
        self.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))
        self.setToolTip(desc)
        self.setMouseTracking(True)

        self._pixmap, scaled = _load_portrait_thumbnail(portrait_path, 108, 122)

        layout = QVBoxLayout(self)
        layout.setContentsMargins(6, 8, 6, 8)
        layout.setSpacing(4)

        self._img_label = QLabel(self)
        self._img_label.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._img_label.setFixedHeight(124)
        self._img_label.setStyleSheet("background: transparent;")
        if scaled is not None:
            self._img_label.setPixmap(scaled)
        else:
            self._img_label.setText(label[:2])
            self._img_label.setFont(QFont(_UI_FONT, 12, QFont.Weight.Bold))
        layout.addWidget(self._img_label)

        self._title_lbl = QLabel(label, self)
        self._title_lbl.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._title_lbl.setFont(QFont(_UI_FONT, 9, QFont.Weight.DemiBold))
        self._title_lbl.setStyleSheet(
            f"color: {'#4f46e5' if active else '#1e1b4b'}; background: transparent;"
        )
        layout.addWidget(self._title_lbl)

        self._badge_lbl = QLabel("当前穿着" if active else ("预览" if self.is_preview else "点击换装"), self)
        self._badge_lbl.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._badge_lbl.setFont(QFont(_UI_FONT, 7))
        self._badge_lbl.setStyleSheet(
            f"color: {'#ffffff' if active else ('#4338ca' if self.is_preview else '#64748b')};"
            f"background: {'rgba(99, 102, 241, 0.92)' if active else ('rgba(224, 231, 255, 0.85)' if self.is_preview else 'rgba(226, 232, 240, 0.65)')};"
            "border-radius: 7px; padding: 1px 6px;"
        )
        layout.addWidget(self._badge_lbl, alignment=Qt.AlignmentFlag.AlignCenter)

    def set_lang_badge(self, lang: str) -> None:
        if lang == "en":
            txt = "Active" if self.active else ("Preview" if self.is_preview else "Switch")
        else:
            txt = "当前穿着" if self.active else ("预览" if self.is_preview else "点击换装")
        self._badge_lbl.setText(txt)

    def enterEvent(self, event) -> None:  # noqa: N802
        self._hovered = True
        self.update()
        super().enterEvent(event)

    def leaveEvent(self, event) -> None:  # noqa: N802
        self._hovered = False
        self.update()
        super().leaveEvent(event)

    def mouseReleaseEvent(self, event) -> None:  # noqa: N802
        if event.button() == Qt.MouseButton.LeftButton:
            self.clicked.emit(self.outfit_id)
            event.accept()
            return
        super().mouseReleaseEvent(event)

    def paintEvent(self, _event) -> None:  # noqa: N802
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        rect = self.rect().adjusted(1, 1, -1, -1)
        path = QPainterPath()
        path.addRoundedRect(rect.x(), rect.y(), rect.width(), rect.height(), 12.0, 12.0)

        if self.active:
            p.fillPath(path, QColor(238, 242, 255, 245))
            p.setPen(QPen(QColor(99, 102, 241, 225), 1.8))
        elif self._hovered:
            p.fillPath(path, QColor(245, 243, 255, 245))
            p.setPen(QPen(QColor(129, 140, 248, 200), 1.4))
        else:
            p.fillPath(path, QColor(255, 255, 255, 232))
            p.setPen(QPen(QColor(199, 210, 254, 185), 1.1))
        p.drawPath(path)


class WardrobeGalleryAction(QWidgetAction):
    """QWidgetAction hosting interactive outfit portrait cards inside QMenu."""

    def __init__(
        self,
        parent_menu: Any,
        *,
        plugin_root: Path | str,
        current_outfit: str,
        lang: str,
        on_select: Callable[[str], None],
    ) -> None:
        super().__init__(parent_menu)
        self._parent_menu = parent_menu
        self._on_select = on_select

        container = QWidget(None)
        container.setStyleSheet("background: transparent;")
        root_lay = QVBoxLayout(container)
        root_lay.setContentsMargins(8, 6, 8, 8)
        root_lay.setSpacing(6)

        hdr = QLabel(
            "Click a portrait to switch outfit" if lang == "en" else "点击立绘立即切换形象",
            container,
        )
        hdr.setFont(QFont(_UI_FONT, 8))
        hdr.setStyleSheet("color: #64748b; background: transparent; padding-left: 2px;")
        root_lay.addWidget(hdr)

        manifest = load_outfit_manifest(plugin_root)
        media_dir = Path(plugin_root) / "media"
        cur_id = normalize_outfit_id(current_outfit)
        items = [it for it in (manifest.get("outfits") or []) if isinstance(it, dict) and str(it.get("id") or "").strip()]
        cols = 2 if len(items) > 2 else max(1, len(items))

        grid_host = QWidget(container)
        grid_host.setStyleSheet("background: transparent;")
        grid = QGridLayout(grid_host)
        grid.setContentsMargins(0, 0, 0, 0)
        grid.setSpacing(8)

        for idx, item in enumerate(items):
            oid = str(item.get("id") or "").strip()
            label = str(item.get("labelEn") or oid) if lang == "en" else str(item.get("labelZh") or oid)
            desc = str(item.get("descEn") or "") if lang == "en" else str(item.get("descZh") or "")
            port_rel = str(item.get("portraitUrl") or "").strip()
            port_path = (media_dir / port_rel) if port_rel else None
            card = _OutfitPortraitCard(
                oid,
                label,
                desc,
                port_path,
                active=(oid == cur_id),
                is_preview=_outfit_is_preview(item),
                parent=grid_host,
            )
            card.set_lang_badge(lang)
            card.clicked.connect(self._handle_pick)
            grid.addWidget(card, idx // cols, idx % cols)

        if len(items) > 4:
            scroll = QScrollArea(container)
            scroll.setWidgetResizable(True)
            scroll.setFrameShape(QScrollArea.Shape.NoFrame)
            scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
            scroll.setStyleSheet("QScrollArea { background: transparent; border: none; }")
            scroll.setWidget(grid_host)
            scroll.setFixedHeight(374)
            scroll.setMinimumWidth(274)
            root_lay.addWidget(scroll)
        else:
            root_lay.addWidget(grid_host)
        self.setDefaultWidget(container)

    def _handle_pick(self, outfit_id: str) -> None:
        try:
            menu = self._parent_menu
            while menu is not None:
                if hasattr(menu, "close"):
                    menu.close()
                menu = menu.parent() if hasattr(menu, "parent") and hasattr(menu.parent(), "close") and menu.parent().__class__.__name__ == "QMenu" else None
        except Exception as exc:
            _LOG.debug("Wardrobe menu close skipped: %s", exc)
        self._on_select(outfit_id)


def apply_outfit_switch(window: Any, outfit: str, plugin_root: Path | str) -> None:
    """Switch active outfit rig via squat/sparkle outfit_switch peak-swap transition."""
    import time
    from pet_core import load_rig_manifest, resolve_language, resolve_outfit_assets

    root = Path(plugin_root)
    norm = normalize_outfit_id(outfit)
    window.cancel_idle_roam(immediate=True)
    window.outfit = norm
    window.config.update({"outfit": norm})
    atlas_p, manifest_p = resolve_outfit_assets(root, norm)

    def _swap_assets() -> None:
        window.stage_renderer.set_outfit(norm)
        if (atlas_p, manifest_p) != getattr(window, "_loaded_skin_assets", None):
            window.manifest = load_rig_manifest(manifest_p)
            window.sim.set_manifest(window.manifest)
            window._load_atlas(atlas_p, window.manifest)
            if getattr(window, "tray_icon", None) is not None:
                window.tray_icon.setIcon(window.avatar_icon)
            window._loaded_skin_assets = (atlas_p, manifest_p)
        walker = getattr(window, "_roam_walker", None)
        if walker is not None:
            walker.reload_manifest()
        window.sim.trigger_event_pose("outfit_switch", 2.8)
        window.update()

    anim_timer = getattr(window, "_anim_timer", None)
    if anim_timer is not None and anim_timer.isActive() and callable(getattr(window.sim, "trigger_outfit_switch_transition", None)):
        window.sim.trigger_outfit_switch_transition(_swap_assets)
    else:
        _swap_assets()
        if callable(getattr(window.sim, "trigger_outfit_switch_transition", None)):
            window.sim.trigger_outfit_switch_transition(None)
    en = resolve_language(window.language) == "en"
    manifest_data = load_outfit_manifest(root)
    entry = next(
        (it for it in (manifest_data.get("outfits") or []) if isinstance(it, dict) and str(it.get("id") or "") == norm),
        None,
    )
    label = str((entry.get("labelEn") if en else entry.get("labelZh")) or norm) if entry else norm
    atlas_url = str((entry or {}).get("atlasUrl") or "").strip()
    atlas_ready = bool(atlas_url and (root / "media" / atlas_url).exists()) or atlas_p.exists()
    layers = (window.manifest.get("layers") or {}) if isinstance(window.manifest, dict) else {}
    has_full = atlas_ready and not _outfit_is_preview(entry) and any(str(k).startswith("expr_") for k in layers)
    if has_full:
        msg = f"Switched to {label} nya ✨" if en else f"已换上「{label}」喵 ✨"
    elif atlas_ready:
        msg = (
            f"Switched to {label} (Preview rig; extra expressions/actions unavailable) nya ✨"
            if en
            else f"已换上「{label}」（预览形象，部分表情/动作暂未收录）喵 ✨"
        )
    else:
        msg = (
            f"Selected {label} (Preview portrait only; rig assets unavailable) nya ✨"
            if en
            else f"已选中「{label}」（仅预览立绘，完整形象资源暂不可用）喵 ✨"
        )
    window.sim.set_whisper(msg, 2.8, "happy", force=True)
    window._next_auto_roam_at = time.monotonic() + 55.0
    window.update()


def set_window_auto_idle_roam(window: Any, enabled: bool) -> None:
    import time
    from pet_core import resolve_language

    window.auto_idle_roam = bool(enabled)
    window.config.update({"auto_idle_roam": window.auto_idle_roam})
    if not window.auto_idle_roam:
        window.cancel_idle_roam(immediate=True)
    else:
        window._next_auto_roam_at = time.monotonic() + 36.0
    en = resolve_language(window.language) == "en"
    msg = (
        ("Auto idle stroll ON nya ✨" if window.auto_idle_roam else "Auto idle stroll paused nya")
        if en else ("空闲自动离座散步已开启喵 ✨" if window.auto_idle_roam else "空闲自动离座散步已暂停喵")
    )
    window.sim.set_whisper(msg, 2.4, "happy", force=True)
    window.update()


def start_window_idle_roam(window: Any, action_id: str | None = None, *, manual: bool = False) -> bool:
    import time
    from pet_core import resolve_language

    walker = getattr(window, "_roam_walker", None)
    if (
        walker is None or walker.is_roaming or window.squeezed or window.framing == "capsule"
        or window.locked or window.focus_mode or not window.isVisible()
    ):
        return False
    geo = window.geometry()
    m = window._compute_layout_metrics()
    home_rect = (geo.x(), geo.y() + m["stage_y"], m["w"], max(1, m["stage_h"]))
    avail = window._available_screen_tuple(geo.center())
    ok = walker.start_roam(
        home_rect=home_rect,
        work_area=avail,
        outfit=window.outfit,
        lang=resolve_language(window.language),
        scale=window.scale_factor,
        action_id=action_id,
    )
    if ok:
        window._next_auto_roam_at = time.monotonic() + 58.0
    elif manual:
        en = resolve_language(window.language) == "en"
        manifest_data = load_outfit_manifest(getattr(walker, "plugin_root", Path(__file__).resolve().parent.parent))
        entry = next(
            (it for it in (manifest_data.get("outfits") or []) if isinstance(it, dict) and str(it.get("id") or "") == normalize_outfit_id(window.outfit)),
            None,
        )
        if entry is not None and not (entry.get("roamFrames") or {}):
            label = str((entry.get("labelEn") if en else entry.get("labelZh")) or window.outfit)
            window.sim.set_whisper(
                f"{label} does not include stroll frames yet nya ✨" if en else f"「{label}」当前暂不支持离座散步喵 ✨",
                2.8,
                "happy",
                force=True,
            )
            window.update()
    return ok


def maybe_auto_start_idle_roam(window: Any, now: float) -> None:
    if (
        window.auto_idle_roam
        and window.isVisible()
        and not window._dragging
        and not window.locked
        and not window.focus_mode
        and not window.squeezed
        and window.framing != "capsule"
        and not window._roam_walker.is_roaming
        and window.sim.goodnight_phase == "none"
        and window.sim.bug_phase == "none"
        and window.sim.fish_phase == "none"
        and not window.sim._entrance_active
        and (window.sim.t - window.sim.last_activity_at) >= 32.0
        and now >= window._next_auto_roam_at
    ):
        window.start_idle_roam()
