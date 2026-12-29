"""Prism-style frosted-glass PyQt6 control panel for Gemini Cat Desktop Pet."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Callable
import weakref

from PyQt6 import sip
from PyQt6.QtCore import QObject, QPoint, QRect, Qt
from PyQt6.QtGui import QColor, QCursor, QFont, QLinearGradient, QPainter, QPainterPath, QPen
from PyQt6.QtWidgets import (
    QGridLayout,
    QHBoxLayout,
    QLabel,
    QLayout,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QSlider,
    QStyle,
    QStyleOptionButton,
    QVBoxLayout,
    QWidget,
)

from pet_core import (
    I18N_BUNDLE,
    IDLE_MICRO_ACTIONS,
    clamp_position,
    format_compact_tokens,
    load_outfit_manifest,
    normalize_outfit_id,
    resolve_language,
)
from pet_menu import scale_preset_from_value
from pet_overlays_hud import (
    _fmt_usage_usd,
    format_last_run_pill_text,
    format_last_run_tooltip,
    merge_freshest_quota_snapshot,
)
from pet_platform import get_ui_font_family
from pet_wardrobe import _load_portrait_thumbnail, _outfit_is_preview

_UI_FONT = get_ui_font_family()
_PLUGIN_ROOT = Path(__file__).resolve().parent.parent

_SCENE_ITEMS: tuple[tuple[str, str, str], ...] = (
    ("auto", "自动", "Auto"),
    ("academic", "专注", "Focus"),
    ("turbo", "冲刺", "Turbo"),
    ("night", "深夜", "Night"),
    ("comfort", "安慰", "Comfort"),
    ("casual", "日常", "Casual"),
)

_HUD_ITEMS: tuple[tuple[str, str, str], ...] = (
    ("desk", "电竞桌", "Desk"),
    ("compact", "紧凑", "Compact"),
    ("full", "完整", "Full"),
    ("bubble", "气泡", "Bubble"),
    ("hidden", "隐藏", "Hidden"),
)

_FRAMING_ITEMS: tuple[tuple[str, str, str], ...] = (
    ("full", "全身", "Full"),
    ("half", "半身", "Half"),
    ("micro", "头像", "Head"),
    ("capsule", "胶囊", "Capsule"),
)

_SCALE_ITEMS: tuple[tuple[str, float, str, str], ...] = (
    ("mini", 0.75, "75%", "75%"),
    ("standard", 0.90, "90% · 默认", "90% · Std"),
    ("large", 1.10, "110%", "110%"),
)

_EXPR_ITEMS: tuple[tuple[str, str, str, str], ...] = (
    ("exp1", "auto", "自然", "Natural"),
    ("exp2", "happy", "开心", "Happy"),
    ("exp3", "blink", "眯眼", "Squint"),
    ("exp4", "cozy", "慵懒", "Lazy"),
)

_PRISM_QSS = f"""
QWidget {{
    font-family: "{_UI_FONT}", "PingFang SC", "Noto Sans CJK SC", sans-serif;
    color: #1e1b4b;
}}
QLabel {{
    background: transparent;
}}
QPushButton.iconBtn {{
    background: rgba(255, 255, 255, 212);
    border: 1px solid rgba(199, 210, 254, 195);
    border-radius: 12px;
    padding: 4px 8px;
    font-size: 11px;
    font-weight: 600;
    color: #312e81;
    min-height: 18px;
    min-width: 14px;
}}
QPushButton.iconBtn:hover {{
    background: rgba(238, 242, 255, 245);
    border-color: rgba(129, 140, 248, 220);
}}
QPushButton.iconBtn[active="true"] {{
    background: rgba(99, 102, 241, 238);
    border-color: rgba(79, 70, 229, 245);
    color: #ffffff;
}}
QPushButton.segBtn {{
    background: transparent;
    border: none;
    border-radius: 9px;
    padding: 5px 7px;
    min-height: 18px;
    font-size: 11px;
    font-weight: 500;
    color: #4338ca;
}}
QPushButton.segBtn:hover {{
    background: rgba(255, 255, 255, 175);
}}
QPushButton.segBtn[active="true"] {{
    background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #6366f1, stop:1 #818cf8);
    color: #ffffff;
    font-weight: 700;
}}
QPushButton.tabBtn {{
    background: rgba(255, 255, 255, 148);
    border: 1px solid rgba(199, 210, 254, 175);
    border-radius: 10px;
    padding: 6px 10px;
    min-height: 18px;
    font-size: 11px;
    font-weight: 600;
    color: #475569;
}}
QPushButton.tabBtn:hover {{
    background: rgba(255, 255, 255, 225);
    color: #1e1b4b;
}}
QPushButton.tabBtn[active="true"] {{
    background: #eef2ff;
    border: 1px solid #818cf8;
    color: #3730a3;
}}
QPushButton.chipBtn {{
    background: rgba(255, 255, 255, 224);
    border: 1.5px solid rgba(199, 210, 254, 195);
    border-radius: 11px;
    padding: 5px 9px;
    min-height: 18px;
    font-size: 11px;
    font-weight: 500;
    color: #1e1b4b;
    text-align: center;
}}
QPushButton.chipBtn:hover {{
    background: rgba(245, 243, 255, 248);
    border-color: rgba(129, 140, 248, 225);
}}
QPushButton.chipBtn[active="true"] {{
    background: #eef2ff;
    border: 1.5px solid #6366f1;
    color: #3730a3;
    font-weight: 700;
}}
QPushButton.dangerBtn {{
    background: rgba(255, 241, 242, 224);
    border: 1px solid rgba(253, 164, 175, 200);
    border-radius: 10px;
    padding: 5px 12px;
    min-height: 18px;
    font-size: 11px;
    font-weight: 600;
    color: #be123c;
}}
QPushButton.dangerBtn:hover {{
    background: rgba(255, 228, 230, 248);
}}
QProgressBar {{
    background: rgba(226, 232, 240, 170);
    border: none;
    border-radius: 4px;
    height: 8px;
    text-align: center;
}}
QProgressBar::chunk {{
    border-radius: 4px;
    background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #6366f1, stop:1 #ec4899);
}}
QSlider::groove:horizontal {{
    height: 6px;
    background: rgba(224, 231, 255, 220);
    border-radius: 3px;
}}
QSlider::sub-page:horizontal {{
    background: #6366f1;
    border-radius: 3px;
}}
QSlider::handle:horizontal {{
    width: 14px;
    height: 14px;
    margin: -4px 0;
    background: #ffffff;
    border: 2px solid #6366f1;
    border-radius: 7px;
}}
QScrollArea {{
    background: transparent;
    border: none;
}}
QScrollBar:vertical {{
    background: transparent;
    width: 5px;
    margin: 2px 0px;
}}
QScrollBar::handle:vertical {{
    background: rgba(165, 180, 252, 165);
    border-radius: 2px;
    min-height: 24px;
}}
QScrollBar::handle:vertical:hover {{
    background: rgba(129, 140, 248, 220);
}}
QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical,
QScrollBar::add-page:vertical, QScrollBar::sub-page:vertical {{
    height: 0px;
    background: transparent;
}}
QWidget#segTrack {{
    background: rgba(224, 231, 255, 145);
    border: 1px solid rgba(199, 210, 254, 185);
    border-radius: 12px;
}}
QWidget#segTrack QPushButton {{
    background: transparent;
    border: none;
    border-radius: 9px;
    padding: 5px 6px;
    min-height: 18px;
    font-size: 11px;
    font-weight: 500;
    color: #4338ca;
}}
QWidget#segTrack QPushButton:hover {{
    background: rgba(255, 255, 255, 195);
}}
QWidget#segTrack QPushButton[active="true"] {{
    background: #6366f1;
    color: #ffffff;
    font-weight: 700;
}}
QWidget#usageCard, QWidget#guideCard, QWidget#audioCard {{
    background: rgba(255, 255, 255, 238);
    border: 1px solid rgba(199, 210, 254, 198);
    border-radius: 13px;
}}
QWidget#usageCard QLabel, QWidget#guideCard QLabel, QWidget#audioCard QLabel, QWidget#segTrack QLabel {{
    background: transparent;
    border: none;
}}
"""


def _px_font(px: int, weight: QFont.Weight = QFont.Weight.Normal) -> QFont:
    f = QFont(_UI_FONT)
    f.setPixelSize(max(11, int(px)))
    f.setWeight(weight)
    return f


class _PlainTextButton(QPushButton):
    """QPushButton that renders '&' literally (no Qt mnemonic stripping) while keeping .text() intact."""

    def paintEvent(self, _event) -> None:  # noqa: N802
        opt = QStyleOptionButton()
        self.initStyleOption(opt)
        text = self.text()
        opt.text = ""
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        self.style().drawControl(QStyle.ControlElement.CE_PushButton, opt, p, self)
        p.setFont(self.font())
        is_active = str(self.property("active") or "") == "true"
        p.setPen(QColor("#3730a3") if is_active else (QColor("#1e1b4b") if self.underMouse() else QColor("#475569")))
        r = self.style().subElementRect(QStyle.SubElement.SE_PushButtonContents, opt, self)
        p.drawText(r, Qt.AlignmentFlag.AlignCenter, text)


def _clear_layout_safe(layout: QLayout) -> None:
    """Detach widgets with setParent(None) before deleteLater() to prevent Qt (0,0) ghost overlap."""
    while layout.count():
        item = layout.takeAt(0)
        if item is None:
            continue
        w = item.widget()
        if w is not None and not sip.isdeleted(w):
            w.setParent(None)
            w.deleteLater()
        sub = item.layout()
        if sub is not None:
            _clear_layout_safe(sub)


def _prism_tr(lang: str) -> dict[str, str]:
    lk = "en" if resolve_language(lang) == "en" else "zh"
    tbl = (I18N_BUNDLE.get("prismPanel") or {}).get(lk)
    return dict(tbl) if isinstance(tbl, dict) else {}


def _agent_state_label(state: str, lang: str) -> tuple[str, str, str]:
    lk = "en" if resolve_language(lang) == "en" else "zh"
    tbl = (I18N_BUNDLE.get("agentStates") or {}).get(lk) or {}
    palette = {
        "idle": ("#64748b", "rgba(100, 116, 139, 90)"),
        "thinking": ("#4f46e5", "rgba(79, 70, 229, 110)"),
        "running_tool": ("#0891b2", "rgba(8, 145, 178, 110)"),
        "waiting_approval": ("#d97706", "rgba(217, 119, 6, 120)"),
        "error": ("#e11d48", "rgba(225, 29, 72, 120)"),
        "done": ("#059669", "rgba(5, 150, 105, 110)"),
    }
    fg, bd = palette.get(state, palette["idle"])
    return str(tbl.get(state) or state), fg, bd


class _OutfitTile(QPushButton):
    def __init__(
        self,
        outfit_id: str,
        label: str,
        desc: str,
        portrait_path: Path | None,
        *,
        active: bool,
        is_preview: bool,
        lang: str,
        on_click: Callable[[str], None],
        parent: QWidget | None = None,
    ) -> None:
        super().__init__(parent)
        self.outfit_id = outfit_id
        self.active = active
        self.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))
        self.setToolTip(desc)
        self.setFixedHeight(124)
        self.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Fixed)
        self.setProperty("active", "true" if active else "false")
        self.setStyleSheet(
            f"QPushButton {{ background: {'rgba(238, 242, 255, 242)' if active else 'rgba(255, 255, 255, 226)'};"
            f" border: {'1.8px solid #6366f1' if active else '1px solid rgba(199, 210, 254, 195)'};"
            " border-radius: 13px; text-align: center; }"
            "QPushButton:hover { background: rgba(245, 243, 255, 250); border-color: #818cf8; }"
        )
        lay = QVBoxLayout(self)
        lay.setContentsMargins(6, 6, 6, 6)
        lay.setSpacing(3)
        img = QLabel(self)
        img.setAlignment(Qt.AlignmentFlag.AlignCenter)
        img.setFixedHeight(64)
        _, scaled = _load_portrait_thumbnail(portrait_path, 58, 62)
        if scaled is not None:
            img.setPixmap(scaled)
        else:
            img.setText(label[:2])
            img.setFont(_px_font(14, QFont.Weight.Bold))
        lay.addWidget(img)
        title = QLabel(("✓ " if active else "") + label, self)
        title.setAlignment(Qt.AlignmentFlag.AlignCenter)
        title.setFont(_px_font(12, QFont.Weight.Bold if active else QFont.Weight.DemiBold))
        title.setStyleSheet(f"color: {'#3730a3' if active else '#1e1b4b'};")
        lay.addWidget(title)
        en = resolve_language(lang) == "en"
        sub_txt = ("Active" if en else "穿着中") if active else (("Preview" if en else "预览") if is_preview else ("Switch" if en else "切换"))
        badge = QLabel(sub_txt, self)
        badge.setAlignment(Qt.AlignmentFlag.AlignCenter)
        badge.setFont(_px_font(11))
        badge.setStyleSheet(
            f"color: {'#ffffff' if active else '#475569'};"
            f"background: {'#6366f1' if active else 'rgba(226, 232, 240, 165)'};"
            "border-radius: 7px; padding: 1px 8px;"
        )
        lay.addWidget(badge, alignment=Qt.AlignmentFlag.AlignCenter)
        self.clicked.connect(lambda _c=False, oid=outfit_id: on_click(oid))


class PrismControlPanel(QWidget):
    """Frameless frosted-glass Quick Prism popover control panel for the desktop pet."""

    PANEL_WIDTH = 448

    def __init__(self, window: Any, *, plugin_root: Path | str = _PLUGIN_ROOT) -> None:
        super().__init__(None)
        self._window = window
        self._plugin_root = Path(plugin_root)
        self._active_tab = 0
        self._onboarding_dismissed_local = False
        self.setObjectName("GeminiCatPrismPanel")
        self.setWindowFlags(
            Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.Popup
            | Qt.WindowType.NoDropShadowWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
        )
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setAttribute(Qt.WidgetAttribute.WA_NoSystemBackground, True)
        self.setFixedWidth(self.PANEL_WIDTH)
        self.setStyleSheet(_PRISM_QSS)

        self._root_layout = QVBoxLayout(self)
        self._root_layout.setContentsMargins(14, 12, 14, 12)
        self._root_layout.setSpacing(8)

        # Persistent shell containers cleanly cleared with setParent(None) before deleteLater()
        self._header_layout = QHBoxLayout()
        self._header_layout.setSpacing(6)
        self._root_layout.addLayout(self._header_layout)

        self._seg_layout = QVBoxLayout()
        self._seg_layout.setSpacing(6)
        self._root_layout.addLayout(self._seg_layout)

        self._tab_bar_layout = QHBoxLayout()
        self._tab_bar_layout.setSpacing(6)
        self._root_layout.addLayout(self._tab_bar_layout)

        self._body_scroll = QScrollArea(self)
        self._body_scroll.setWidgetResizable(True)
        self._body_scroll.setFrameShape(QScrollArea.Shape.NoFrame)
        self._body_scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self._body_scroll.setFixedHeight(376)
        self._body_host = QWidget(self._body_scroll)
        self._body_host.setStyleSheet("background: transparent;")
        self._body_layout = QVBoxLayout(self._body_host)
        self._body_layout.setContentsMargins(0, 2, 2, 4)
        self._body_layout.setSpacing(7)
        self._body_scroll.setWidget(self._body_host)
        self._root_layout.addWidget(self._body_scroll)

        self._footer_layout = QHBoxLayout()
        self._footer_layout.setSpacing(6)
        self._root_layout.addLayout(self._footer_layout)

        self._footer_lbl: QLabel | None = None
        self._scale_btns: dict[str, QPushButton] = {}
        self.rebuild()

    def paintEvent(self, _event) -> None:  # noqa: N802
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        r = self.rect().adjusted(1, 1, -1, -1)
        path = QPainterPath()
        path.addRoundedRect(float(r.x()), float(r.y()), float(r.width()), float(r.height()), 18.0, 18.0)
        grad = QLinearGradient(0.0, 0.0, float(r.width()) * 0.4, float(r.height()))
        grad.setColorAt(0.0, QColor(255, 255, 255, 244))
        grad.setColorAt(0.55, QColor(244, 247, 255, 236))
        grad.setColorAt(1.0, QColor(250, 245, 255, 240))
        p.fillPath(path, grad)
        p.setPen(QPen(QColor(199, 210, 254, 218), 1.3))
        p.drawPath(path)

    def _window_alive(self) -> bool:
        win = self._window
        if win is None or getattr(win, "_closing", False) is True:
            return False
        if isinstance(win, QObject) and sip.isdeleted(win):
            return False
        return True

    def _lang(self) -> str:
        if not self._window_alive():
            return "zh"
        return resolve_language(getattr(self._window, "language", "auto"))

    def _is_owner(self) -> bool:
        if not self._window_alive():
            return False
        return getattr(self._window, "is_owner_machine", False) is True

    def _run_and_refresh(self, fn: Callable[[], Any], *, keep_open: bool = True) -> None:
        if not self._window_alive():
            return
        fn()
        if keep_open and not sip.isdeleted(self) and self._window_alive():
            self.rebuild()
        elif not keep_open and not sip.isdeleted(self):
            self.hide()

    def _cycle_language(self) -> None:
        if not self._window_alive():
            return
        cur = self._lang()
        nxt = "en" if cur == "zh" else "zh"
        if callable(getattr(self._window, "set_language", None)):
            self._window.set_language(nxt)
        self.rebuild()

    def _onboarding_dismissed(self) -> bool:
        if self._onboarding_dismissed_local:
            return True
        if self._window_alive() and getattr(self._window, "onboarding_dismissed", False) is True:
            return True
        return False

    def _set_onboarding_dismissed(self, dismissed: bool) -> None:
        self._onboarding_dismissed_local = bool(dismissed)
        if self._window_alive() and callable(getattr(self._window, "set_onboarding_dismissed", None)):
            self._window.set_onboarding_dismissed(bool(dismissed))

    def show_onboarding_guide(self) -> None:
        self._set_onboarding_dismissed(False)
        self._active_tab = 0
        self.rebuild()

    def _segmented_btn_style(self, active: bool) -> str:
        if active:
            return (
                "QPushButton { background: #6366f1; color: #ffffff; border: none;"
                " border-radius: 9px; padding: 5px 6px; min-height: 18px; font-size: 11px; font-weight: 700; }"
            )
        return (
            "QPushButton { background: transparent; color: #4338ca; border: none;"
            " border-radius: 9px; padding: 5px 6px; min-height: 18px; font-size: 11px; font-weight: 500; }"
            "QPushButton:hover { background: rgba(255, 255, 255, 195); }"
        )

    def sync_scale_display(self) -> None:
        """Update footer scale % and active SIZE preset buttons in-place without rebuilding or stealing focus."""
        if not self._window_alive():
            return
        win = self._window
        lang = self._lang()
        en = lang == "en"
        scale_val = float(getattr(win, "scale_factor", 0.9))
        scale_pct = round(scale_val * 100)
        foot = getattr(self, "_footer_lbl", None)
        if foot is not None and not sip.isdeleted(foot):
            outfit_id = normalize_outfit_id(getattr(win, "outfit", "starry-dress"))
            outfit_lbl = ("Starry JK" if en else "星穹 JK") if outfit_id == "starry-jk" else ("Starry Dress" if en else "星穹礼服")
            usage_snap = getattr(win, "_last_run_usage", None)
            usage_short = format_last_run_pill_text(usage_snap, lang)
            foot.setText(f"{outfit_lbl} · {scale_pct}% · {usage_short}")
        active_preset = scale_preset_from_value(scale_val)
        for pid, btn in list(self._scale_btns.items()):
            if btn is None or sip.isdeleted(btn):
                continue
            btn.setStyleSheet(self._segmented_btn_style(pid == active_preset))

    def _make_segmented_row(
        self,
        title: str,
        options: list[tuple[str, str]],
        current: str,
        on_select: Callable[[str], None],
        *,
        button_map: dict[str, QPushButton] | None = None,
    ) -> QWidget:
        row = QWidget(self)
        row.setStyleSheet("background: transparent;")
        rl = QHBoxLayout(row)
        rl.setContentsMargins(0, 0, 0, 0)
        rl.setSpacing(6)
        lbl = QLabel(title, row)
        lbl.setFixedWidth(50)
        lbl.setFont(_px_font(11, QFont.Weight.Bold))
        lbl.setStyleSheet("color: #6366f1; letter-spacing: 0.4px;")
        rl.addWidget(lbl)
        pill = QWidget(row)
        pill.setObjectName("segTrack")
        pill.setAttribute(Qt.WidgetAttribute.WA_StyledBackground, True)
        pl = QHBoxLayout(pill)
        pl.setContentsMargins(3, 3, 3, 3)
        pl.setSpacing(3)
        for oid, olabel in options:
            is_act = oid == current
            btn = QPushButton(olabel, pill)
            btn.setObjectName(f"seg_{title}_{oid}")
            btn.setMinimumHeight(28)
            btn.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))
            btn.setStyleSheet(self._segmented_btn_style(is_act))
            btn.clicked.connect(lambda _c=False, target=oid: self._run_and_refresh(lambda: on_select(target)))
            if button_map is not None:
                button_map[oid] = btn
            pl.addWidget(btn, stretch=1)
        rl.addWidget(pill, stretch=1)
        return row

    def _make_chip(
        self,
        label: str,
        on_click: Callable[[], None],
        *,
        active: bool = False,
        check: bool = False,
        object_name: str = "",
        keep_open: bool = True,
    ) -> QPushButton:
        txt = f"✓ {label}" if (active and check) else label
        btn = QPushButton(txt, self._body_host)
        if object_name:
            btn.setObjectName(object_name)
        btn.setProperty("class", "chipBtn")
        btn.setProperty("active", "true" if active else "false")
        btn.setMinimumHeight(30)
        btn.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))
        btn.clicked.connect(lambda _c=False: self._run_and_refresh(on_click, keep_open=keep_open))
        return btn

    def set_tab(self, idx: int) -> None:
        self._active_tab = max(0, min(2, int(idx)))
        self.rebuild()

    def rebuild(self) -> None:
        """Rebuild all dynamic rows safely with setParent(None) before deleteLater()."""
        if not self._window_alive():
            return
        self._footer_lbl = None
        self._scale_btns = {}
        for lay in (self._header_layout, self._seg_layout, self._tab_bar_layout, self._body_layout, self._footer_layout):
            _clear_layout_safe(lay)

        win = self._window
        lang = self._lang()
        en = lang == "en"
        tr = _prism_tr(lang)

        # Header bar: dot + title + live state pill + Mute/ZH-EN/Lock/Owner-Debug/Close
        dot = QLabel("●", self)
        dot.setStyleSheet("color: #6366f1; font-size: 12px;")
        self._header_layout.addWidget(dot)
        brand = QLabel("Gemini Cat" if en else "Gemini 娘", self)
        brand.setFont(_px_font(14, QFont.Weight.Bold))
        brand.setStyleSheet("color: #1e1b4b;")
        self._header_layout.addWidget(brand)

        st_key = str((getattr(win, "_agent_state", None) or {}).get("state") or "idle")
        st_lbl, st_col, st_bd = _agent_state_label(st_key, lang)
        st_pill = QLabel(st_lbl, self)
        st_pill.setFont(_px_font(11, QFont.Weight.DemiBold))
        st_pill.setStyleSheet(
            f"color: {st_col}; background: rgba(255,255,255,232);"
            f"border: 1px solid {st_bd}; border-radius: 10px; padding: 3px 9px;"
        )
        self._header_layout.addWidget(st_pill)
        self._header_layout.addStretch(1)

        muted = getattr(win, "audio_muted", False) is True
        mute_btn = QPushButton("🔇" if muted else "🔊", self)
        mute_btn.setObjectName("btn_mute")
        mute_btn.setProperty("class", "iconBtn")
        mute_btn.setProperty("active", "true" if muted else "false")
        mute_btn.setMinimumHeight(28)
        mute_btn.setMinimumWidth(30)
        mute_btn.setToolTip(tr.get("unmute", "Unmute") if muted else tr.get("mute", "Mute"))
        mute_btn.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))
        mute_btn.clicked.connect(lambda: self._run_and_refresh(lambda: win.set_audio_muted(not muted)))
        self._header_layout.addWidget(mute_btn)

        lang_btn = QPushButton("EN" if en else "中", self)
        lang_btn.setObjectName("btn_lang")
        lang_btn.setProperty("class", "iconBtn")
        lang_btn.setMinimumHeight(28)
        lang_btn.setMinimumWidth(34)
        lang_btn.setToolTip("Switch Language / 切换语言")
        lang_btn.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))
        lang_btn.clicked.connect(self._cycle_language)
        self._header_layout.addWidget(lang_btn)

        locked = bool(getattr(win, "locked", False))
        lock_btn = QPushButton("🔒" if locked else "🔓", self)
        lock_btn.setObjectName("btn_lock")
        lock_btn.setProperty("class", "iconBtn")
        lock_btn.setProperty("active", "true" if locked else "false")
        lock_btn.setMinimumHeight(28)
        lock_btn.setMinimumWidth(30)
        lock_btn.setToolTip(tr.get("lock", "Lock"))
        lock_btn.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))
        lock_btn.clicked.connect(lambda: self._run_and_refresh(lambda: win.set_locked(not locked)))
        self._header_layout.addWidget(lock_btn)

        if self._is_owner() and callable(getattr(win, "toggle_debug_inspector", None)):
            dbg_btn = QPushButton("🛠", self)
            dbg_btn.setObjectName("btn_owner_debug")
            dbg_btn.setProperty("class", "iconBtn")
            dbg_btn.setMinimumHeight(28)
            dbg_btn.setMinimumWidth(30)
            dbg_btn.setToolTip(tr.get("debug", "Debug"))
            dbg_btn.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))
            dbg_btn.clicked.connect(lambda: self._run_and_refresh(win.toggle_debug_inspector, keep_open=False))
            self._header_layout.addWidget(dbg_btn)

        close_btn = QPushButton("×", self)
        close_btn.setObjectName("btn_close")
        close_btn.setProperty("class", "iconBtn")
        close_btn.setMinimumHeight(28)
        close_btn.setMinimumWidth(30)
        close_btn.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))
        close_btn.clicked.connect(self.hide)
        self._header_layout.addWidget(close_btn)

        # SCENE & HUD segmented pill rows
        scene_opts = [(k, le if en else lz) for k, lz, le in _SCENE_ITEMS]
        hud_opts = [(k, le if en else lz) for k, lz, le in _HUD_ITEMS]
        self._seg_layout.addWidget(
            self._make_segmented_row(
                tr.get("sceneSection", "SCENE"),
                scene_opts,
                str(getattr(win, "scene_override", "auto")),
                lambda val: win.set_scene_override(val),
            )
        )
        self._seg_layout.addWidget(
            self._make_segmented_row(
                tr.get("hudSection", "HUD"),
                hud_opts,
                str(getattr(win, "key_hud_mode", "desk")),
                lambda val: win.set_key_hud_mode(val),
            )
        )

        # 3 primary tabs (_PlainTextButton keeps exact .text() while drawing '&' literally)
        tab_titles = (
            tr.get("actionsAndOutfits") or ("Actions & Outfits" if en else "动作与换装"),
            tr.get("keyboardAndStats") or ("Keyboard & Stats" if en else "键盘与统计"),
            tr.get("settingsAndAdvanced") or ("Settings & Advanced" if en else "设置与高级"),
        )
        for idx, tlabel in enumerate(tab_titles):
            tb = _PlainTextButton(tlabel, self)
            tb.setObjectName(f"tab_{idx}")
            tb.setProperty("class", "tabBtn")
            tb.setProperty("active", "true" if idx == self._active_tab else "false")
            tb.setMinimumHeight(32)
            tb.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))
            tb.clicked.connect(lambda _c=False, target=idx: self.set_tab(target))
            self._tab_bar_layout.addWidget(tb, stretch=(12 if idx == 2 else 10))

        if self._active_tab == 0:
            self._build_actions_tab(en)
        elif self._active_tab == 1:
            self._build_keyboard_tab(en, tr)
        else:
            self._build_settings_tab(en, tr)

        # Footer bar
        outfit_id = normalize_outfit_id(getattr(win, "outfit", "starry-dress"))
        outfit_lbl = ("Starry JK" if en else "星穹 JK") if outfit_id == "starry-jk" else ("Starry Dress" if en else "星穹礼服")
        scale_pct = round(float(getattr(win, "scale_factor", 0.9)) * 100)
        usage_snap = getattr(win, "_last_run_usage", None)
        usage_short = format_last_run_pill_text(usage_snap, lang)
        foot_lbl = QLabel(f"{outfit_lbl} · {scale_pct}% · {usage_short}", self)
        foot_lbl.setFont(_px_font(11))
        foot_lbl.setStyleSheet("color: #64748b;")
        foot_lbl.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        foot_lbl.setToolTip(format_last_run_tooltip(usage_snap, lang))
        self._footer_lbl = foot_lbl
        self._footer_layout.addWidget(foot_lbl, stretch=1)
        if hasattr(win, "quit_requested"):
            q_btn = QPushButton("Quit" if en else "退出", self)
            q_btn.setObjectName("btn_quit")
            q_btn.setProperty("class", "dangerBtn")
            q_btn.setMinimumHeight(28)
            q_btn.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))
            q_btn.clicked.connect(lambda: (self.hide(), win.quit_requested.emit()))
            self._footer_layout.addWidget(q_btn)

    def _build_onboarding_card(self, en: bool) -> QWidget:
        card = QWidget(self._body_host)
        card.setObjectName("guideCard")
        card.setAttribute(Qt.WidgetAttribute.WA_StyledBackground, True)
        cl = QVBoxLayout(card)
        cl.setContentsMargins(10, 8, 10, 8)
        cl.setSpacing(3)
        hdr = QHBoxLayout()
        title = QLabel("Quick Start (3 steps)" if en else "快速上手（3 步）", card)
        title.setFont(_px_font(12, QFont.Weight.Bold))
        title.setStyleSheet("color: #4338ca;")
        hdr.addWidget(title, stretch=1)
        dismiss_btn = QPushButton("Got it" if en else "知道了", card)
        dismiss_btn.setObjectName("btn_onboarding_dismiss")
        dismiss_btn.setProperty("class", "iconBtn")
        dismiss_btn.setMinimumHeight(28)
        dismiss_btn.setCursor(QCursor(Qt.CursorShape.PointingHandCursor))
        dismiss_btn.clicked.connect(lambda: self._run_and_refresh(lambda: self._set_onboarding_dismissed(True)))
        hdr.addWidget(dismiss_btn)
        cl.addLayout(hdr)
        tips = (
            "1. Drag pet to reposition  ·  2. Right-click for panel  ·  3. Click quota ring or task bubble for details"
            if en
            else "1. 拖动桌宠自由摆位  ·  2. 右键打开面板与换装  ·  3. 点击配额环 / 任务气泡查看详情"
        )
        body = QLabel(tips, card)
        body.setFont(_px_font(11))
        body.setStyleSheet("color: #475569;")
        body.setWordWrap(True)
        cl.addWidget(body)
        return card

    def _build_actions_tab(self, en: bool) -> None:
        win = self._window
        if not self._onboarding_dismissed():
            self._body_layout.addWidget(self._build_onboarding_card(en))
        manifest = load_outfit_manifest(self._plugin_root)
        media_dir = self._plugin_root / "media"
        cur_outfit = normalize_outfit_id(getattr(win, "outfit", "starry-dress"))
        outfits = [it for it in (manifest.get("outfits") or []) if isinstance(it, dict) and str(it.get("id") or "").strip()]
        if outfits:
            ow = QWidget(self._body_host)
            ow.setStyleSheet("background: transparent;")
            og = QGridLayout(ow)
            og.setContentsMargins(0, 0, 0, 0)
            og.setSpacing(6)
            for idx, it in enumerate(outfits):
                oid = str(it["id"]).strip()
                lbl = str((it.get("labelEn") if en else it.get("labelZh")) or oid)
                desc = str((it.get("descEn") if en else it.get("descZh")) or "")
                port = (media_dir / str(it.get("portraitUrl") or "").strip()) if it.get("portraitUrl") else None
                tile = _OutfitTile(
                    oid,
                    lbl,
                    desc,
                    port,
                    active=(oid == cur_outfit),
                    is_preview=_outfit_is_preview(it),
                    lang=("en" if en else "zh"),
                    on_click=lambda target: self._run_and_refresh(lambda: win.set_outfit(target)),
                    parent=ow,
                )
                og.addWidget(tile, idx // 2, idx % 2)
            self._body_layout.addWidget(ow)

        # Quick interactions grid
        iw = QWidget(self._body_host)
        iw.setStyleSheet("background: transparent;")
        ig = QGridLayout(iw)
        ig.setContentsMargins(0, 0, 0, 0)
        ig.setSpacing(5)
        acts: list[tuple[str, Callable[[], None]]] = [
            ("Headpat" if en else "摸头", win.sim.trigger_headpat),
            ("Belly Rub" if en else "揉肚子", win.sim.trigger_belly_pet),
            ("Tail Pet" if en else "摸尾巴", win.sim.trigger_tail_pet),
            ("Cute Fists" if en else "双拳卖萌", win.sim.trigger_cute_fist_pose),
            ("Stroll" if en else "离座散步", lambda: win.start_idle_roam(manual=True)),
            ("Fish Feast" if en else "小鱼干", win.sim.trigger_starlight_fish_feast),
            ("Goodnight" if en else "晚安", win.start_goodnight),
            ("Entrance" if en else "重播进场", win.replay_entrance),
            ("Pounce" if en else "扑逗猫棒", win.sim.trigger_cursor_pounce),
            ("Dizzy" if en else "转晕", win.sim.trigger_cursor_dizzy),
            ("Bug Swat" if en else "拍 Bug", lambda: win.sim.trigger_bug_swat("Simulated Error")),
            ("Random Idle" if en else "随机待机", lambda: (win.sim.trigger_idle_action(None), win.update())),
        ]
        for idx, (lbl, fn) in enumerate(acts):
            ig.addWidget(self._make_chip(lbl, fn, keep_open=True), idx // 3, idx % 3)
        self._body_layout.addWidget(iw)

        # Expression chips
        cur_expr = str(getattr(win.sim, "expression_override", "auto") or "auto")
        ew = QWidget(self._body_host)
        el = QHBoxLayout(ew)
        el.setContentsMargins(0, 0, 0, 0)
        el.setSpacing(4)
        for hk, mode, lz, le in _EXPR_ITEMS:
            el.addWidget(
                self._make_chip(
                    le if en else lz,
                    lambda k=hk: win._handle_hotkey(k),
                    active=(cur_expr == mode),
                    check=True,
                ),
                stretch=1,
            )
        self._body_layout.addWidget(ew)

        # Idle micro actions chips
        cur_idle = str((getattr(win, "_latest_frame", None) or {}).get("idle_action") or "none")
        mw = QWidget(self._body_host)
        mg = QGridLayout(mw)
        mg.setContentsMargins(0, 0, 0, 0)
        mg.setSpacing(4)
        for idx, item in enumerate(IDLE_MICRO_ACTIONS):
            aid = str(item["id"])
            lbl = str((item.get("label_en") if en else item.get("label_zh")) or aid)
            mg.addWidget(
                self._make_chip(
                    lbl,
                    lambda t=aid: (win.sim.trigger_idle_action(t), win.update()),
                    active=(cur_idle == aid),
                    check=True,
                ),
                idx // 2,
                idx % 2,
            )
        self._body_layout.addWidget(mw)

    def _build_keyboard_tab(self, en: bool, tr: dict[str, str]) -> None:
        win = self._window
        lang = "en" if en else "zh"
        snap = getattr(win, "_last_run_usage", None)

        # Real PowerTools last-run usage card
        card = QWidget(self._body_host)
        card.setObjectName("usageCard")
        card.setAttribute(Qt.WidgetAttribute.WA_StyledBackground, True)
        cl = QVBoxLayout(card)
        cl.setContentsMargins(10, 8, 10, 8)
        cl.setSpacing(4)

        top_row = QHBoxLayout()
        hdr = QLabel(tr.get("lastRun", "Last Run"), card)
        hdr.setFont(_px_font(12, QFont.Weight.Bold))
        hdr.setStyleSheet("color: #6366f1;")
        top_row.addWidget(hdr)
        top_row.addStretch(1)
        pill = QLabel(format_last_run_pill_text(snap, lang), card)
        pill.setFont(_px_font(12, QFont.Weight.Bold))
        pill.setStyleSheet("color: #b45309;")
        top_row.addWidget(pill)
        cl.addLayout(top_row)

        if isinstance(snap, dict) and snap.get("available") and isinstance(snap.get("lastRun"), dict):
            lr = snap["lastRun"]
            model = str(lr.get("pricingModel") or lr.get("model") or "unknown")
            cny = f" (≈¥{float(lr['cnyCost']):.2f})" if isinstance(lr.get("cnyCost"), (int, float)) else ""
            sub = QLabel(
                f"{tr.get('model', 'Model')}: {model}{cny}\n"
                f"{tr.get('input', 'In')} {format_compact_tokens(lr.get('inputTokens') or 0)} · "
                f"{tr.get('output', 'Out')} {format_compact_tokens(lr.get('outputTokens') or 0)} "
                f"({tr.get('thinking', 'Think')} {format_compact_tokens(lr.get('thinkingTokens') or 0)}) · "
                f"{tr.get('cacheRead', 'Cache')} {format_compact_tokens(lr.get('cacheReadTokens') or 0)}",
                card,
            )
            sub.setFont(_px_font(11))
            sub.setStyleSheet("color: #475569;")
            sub.setWordWrap(True)
            cl.addWidget(sub)
            ts = snap.get("todaySummary")
            if isinstance(ts, dict) and int(ts.get("runCount") or 0) > 0:
                tl = QLabel(
                    f"{tr.get('todayTotal', 'Today')}: {int(ts['runCount'])}× · "
                    f"{format_compact_tokens(ts.get('totalTokens') or 0)} · {_fmt_usage_usd(ts.get('usdCost'))}",
                    card,
                )
                tl.setFont(_px_font(11, QFont.Weight.DemiBold))
                tl.setStyleSheet("color: #334155;")
                cl.addWidget(tl)
        else:
            empty = QLabel(tr.get("noData", "No run data"), card)
            empty.setFont(_px_font(11))
            empty.setStyleSheet("color: #64748b;")
            cl.addWidget(empty)

        merged_q = merge_freshest_quota_snapshot(getattr(win, "_quota_snapshot", None), snap)
        for fam, label_fam in (("gemini", "Gemini"), ("claude", "Claude")):
            fb = merged_q.get(fam) or {}
            for wk, label_wk in (("5h", "5h"), ("weekly", "Weekly" if en else "周")):
                info = fb.get(wk)
                if not isinstance(info, dict) or not isinstance(info.get("fraction"), (int, float)):
                    continue
                frac = max(0.0, min(1.0, float(info["fraction"])))
                qr = QHBoxLayout()
                ql = QLabel(f"{label_fam} {label_wk}", card)
                ql.setFixedWidth(96)
                ql.setFont(_px_font(11))
                ql.setStyleSheet("color: #475569;")
                bar = QProgressBar(card)
                bar.setRange(0, 100)
                bar.setValue(round(frac * 100))
                bar.setTextVisible(False)
                bar.setFixedHeight(8)
                qp = QLabel(f"{round(frac * 100)}%", card)
                qp.setFixedWidth(44)
                qp.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
                qp.setFont(_px_font(11, QFont.Weight.Bold))
                qp.setStyleSheet("color: #312e81;")
                qr.addWidget(ql)
                qr.addWidget(bar, stretch=1)
                qr.addWidget(qp)
                cl.addLayout(qr)
        self._body_layout.addWidget(card)

        # Typing stats mini summary & keyboard toggles
        stats = win.typing_stats.load_stats() if getattr(win, "typing_stats", None) is not None else {}
        tot_k = int(stats.get("totalKeystrokes") or 0)
        latest = getattr(win, "_latest_frame", None) or {}
        unit = "cpm" if str(latest.get("speed_unit") or getattr(win, "speed_unit", "wpm")).lower() == "cpm" else "wpm"
        cpm_now = max(0, int(latest.get("cpm") if latest.get("cpm") is not None else int(latest.get("wpm") or 0) * 5))
        spd_now = cpm_now if unit == "cpm" else int(round(cpm_now / 5.0))
        spd_label = "CPM" if unit == "cpm" else "WPM"
        k_lbl = QLabel(
            f"{'Keystrokes' if en else '累计击键'}: {tot_k:,} · {spd_label}: {spd_now} · {'104-Key Full Deck' if en else '全尺寸 104 键已就绪'}",
            self._body_host,
        )
        k_lbl.setFont(_px_font(11, QFont.Weight.DemiBold))
        k_lbl.setStyleSheet("color: #4338ca; padding-left: 2px;")
        self._body_layout.addWidget(k_lbl)

        kw = QWidget(self._body_host)
        kg = QGridLayout(kw)
        kg.setContentsMargins(0, 0, 0, 0)
        kg.setSpacing(5)
        kg.addWidget(
            self._make_chip(
                "Heatmap" if en else "按键热力图",
                lambda: win.set_show_key_heatmap(not bool(getattr(win, "show_key_heatmap", False))),
                active=bool(getattr(win, "show_key_heatmap", False)),
                check=True,
            ),
            0, 0,
        )
        kg.addWidget(
            self._make_chip(
                "Key Bubbles" if en else "按键气泡",
                lambda: win.set_show_key_bubbles(not bool(getattr(win, "show_key_bubbles", True))),
                active=bool(getattr(win, "show_key_bubbles", True)),
                check=True,
            ),
            0, 1,
        )
        kg.addWidget(
            self._make_chip(
                "Stats Popup" if en else "打字统计详情",
                win.toggle_stats_popup,
                keep_open=False,
            ),
            1, 0,
        )
        kg.addWidget(
            self._make_chip(
                "Reset Stats" if en else "重置按键统计",
                win.reset_typing_stats,
            ),
            1, 1,
        )
        kg.addWidget(
            self._make_chip(
                f"Unit: {spd_label} ⇄" if en else f"速度单位: {spd_label} ⇄",
                win.toggle_speed_unit,
                active=(unit == "wpm"),
            ),
            2, 0, 1, 2,
        )
        self._body_layout.addWidget(kw)
        self._body_layout.addStretch(1)

    def _build_settings_tab(self, en: bool, tr: dict[str, str]) -> None:
        win = self._window
        # Framing row
        self._body_layout.addWidget(
            self._make_segmented_row(
                "VIEW" if en else "取景",
                [(k, le if en else lz) for k, lz, le in _FRAMING_ITEMS],
                str(getattr(win, "framing", "full")),
                lambda val: win.set_framing(val),
            )
        )
        # Scale preset row
        self._body_layout.addWidget(
            self._make_segmented_row(
                "SIZE" if en else "大小",
                [(pid, le if en else lz) for pid, _, lz, le in _SCALE_ITEMS],
                scale_preset_from_value(getattr(win, "scale_factor", 0.9)),
                lambda pid: win.set_scale(next((sv for sp, sv, _, _ in _SCALE_ITEMS if sp == pid), 0.9)),
                button_map=self._scale_btns,
            )
        )

        # Toggle chips grid
        tw = QWidget(self._body_host)
        tg = QGridLayout(tw)
        tg.setContentsMargins(0, 0, 0, 0)
        tg.setSpacing(5)
        toggles: list[tuple[str, bool, Callable[[], None]]] = [
            (tr.get("focusMode", "Focus"), bool(getattr(win, "focus_mode", False)), lambda: win.set_focus_mode(not getattr(win, "focus_mode", False))),
            ("Mouse Track" if en else "鼠标跟随", bool(getattr(win, "mouse_tracking", True)), lambda: win.set_mouse_tracking(not getattr(win, "mouse_tracking", True))),
            ("Squeezed" if en else "挤到底边", bool(getattr(win, "squeezed", False)), lambda: win.set_squeezed(not getattr(win, "squeezed", False))),
            ("Auto Squeeze" if en else "自动挤边", bool(getattr(win, "auto_squeeze", True)), lambda: win.set_auto_squeeze(not getattr(win, "auto_squeeze", True))),
            ("Auto Stroll" if en else "自动散步", bool(getattr(win, "auto_idle_roam", True)), lambda: win.set_auto_idle_roam(not getattr(win, "auto_idle_roam", True))),
            ("No-Key Mode" if en else "纯陪伴无监听", not bool(getattr(win, "key_poll_enabled", True)), lambda: win.set_key_poll_enabled(not getattr(win, "key_poll_enabled", True))),
            ("Task Bubble" if en else "任务气泡", bool(getattr(win, "bubble_visible", False)), win.toggle_task_bubble),
            ("With IDE" if en else "随 IDE 显示", bool(getattr(win, "follow_antigravity", False)), lambda: win._toggle_follow_antigravity(not getattr(win, "follow_antigravity", False))),
            ("FS Auto-Hide" if en else "全屏避让", bool(getattr(win, "auto_hide_fullscreen", True)), lambda: win.set_auto_hide_fullscreen(not getattr(win, "auto_hide_fullscreen", True))),
        ]
        for idx, (lbl, is_on, fn) in enumerate(toggles):
            tg.addWidget(self._make_chip(lbl, fn, active=is_on, check=True), idx // 3, idx % 3)
        self._body_layout.addWidget(tw)

        # Audio & Motion card (master mute, volume slider, typing/purr/chime channels, reducedMotion)
        audio_card = QWidget(self._body_host)
        audio_card.setObjectName("audioCard")
        audio_card.setAttribute(Qt.WidgetAttribute.WA_StyledBackground, True)
        al = QVBoxLayout(audio_card)
        al.setContentsMargins(10, 8, 10, 8)
        al.setSpacing(6)

        a_hdr = QHBoxLayout()
        a_hdr.setSpacing(6)
        a_title = QLabel("Audio & Motion" if en else "声音与动效", audio_card)
        a_title.setFont(_px_font(12, QFont.Weight.Bold))
        a_title.setStyleSheet("color: #4338ca;")
        a_hdr.addWidget(a_title)
        audio_obj = getattr(win, "audio", None)
        cur_vol = 0.35
        for raw_v in (
            getattr(audio_obj, "volume", None) if audio_obj is not None else None,
            getattr(win, "sfx_volume", None),
            getattr(win, "audio_volume", None),
        ):
            if isinstance(raw_v, (int, float)) and not isinstance(raw_v, bool):
                cur_vol = max(0.0, min(1.0, float(raw_v)))
                break
        vol_pct = max(0, min(100, round(cur_vol * 100)))
        muted = getattr(win, "audio_muted", False) is True
        vol_lbl = QLabel(f"{vol_pct}%", audio_card)
        vol_lbl.setObjectName("lbl_sfx_volume")
        vol_lbl.setFixedWidth(40)
        vol_lbl.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        vol_lbl.setFont(_px_font(11, QFont.Weight.Bold))
        vol_lbl.setStyleSheet("color: #312e81;")
        vol_slider = QSlider(Qt.Orientation.Horizontal, audio_card)
        vol_slider.setObjectName("slider_sfx_volume")
        vol_slider.setRange(0, 100)
        vol_slider.setValue(vol_pct)
        vol_slider.setEnabled(callable(getattr(win, "set_audio_volume", None)))

        def _on_vol_change(v: int) -> None:
            vol_lbl.setText(f"{v}%")
            if self._window_alive() and callable(getattr(win, "set_audio_volume", None)):
                win.set_audio_volume(v / 100.0)

        vol_slider.valueChanged.connect(_on_vol_change)
        a_hdr.addWidget(vol_slider, stretch=1)
        a_hdr.addWidget(vol_lbl)
        mute_chip = self._make_chip(
            "Muted" if (en and muted) else ("Sound" if en else ("已静音" if muted else "声音开")),
            lambda: win.set_audio_muted(not muted),
            active=muted,
            object_name="chip_sfx_mute",
        )
        mute_chip.setParent(audio_card)
        a_hdr.addWidget(mute_chip)
        al.addLayout(a_hdr)

        ch_row = QHBoxLayout()
        ch_row.setSpacing(5)
        ch_map = getattr(win, "sfx_channels", None)
        if not isinstance(ch_map, dict) and audio_obj is not None:
            ch_map = getattr(audio_obj, "channels", None)
        for ch_id, ch_zh, ch_en in (
            ("typing", "打字", "Typing"),
            ("purr", "呼噜", "Purr"),
            ("chime", "提示", "Chime"),
        ):
            ch_on = bool(ch_map.get(ch_id, True)) if isinstance(ch_map, dict) else True

            def _toggle_ch(cid: str = ch_id, cur: bool = ch_on) -> None:
                if callable(getattr(win, "set_audio_channel", None)):
                    win.set_audio_channel(cid, not cur)
                elif audio_obj is not None and callable(getattr(audio_obj, "set_channel_enabled", None)):
                    audio_obj.set_channel_enabled(cid, not cur)

            cb = self._make_chip(
                ch_en if en else ch_zh,
                _toggle_ch,
                active=ch_on,
                check=True,
                object_name=f"chip_sfx_{ch_id}",
            )
            cb.setParent(audio_card)
            ch_row.addWidget(cb, stretch=1)
        rm_on = (
            getattr(win, "reduced_motion_manual", False) is True
            or getattr(win, "reduced_motion", False) is True
            or getattr(win, "_reduced_motion", False) is True
        )

        def _toggle_rm(cur: bool = rm_on) -> None:
            if callable(getattr(win, "set_reduced_motion", None)):
                win.set_reduced_motion(not cur)

        rm_btn = self._make_chip(
            "Reduced" if en else "减弱动效",
            _toggle_rm,
            active=rm_on,
            check=True,
            object_name="chip_reduced_motion",
        )
        rm_btn.setParent(audio_card)
        ch_row.addWidget(rm_btn, stretch=1)
        al.addLayout(ch_row)
        self._body_layout.addWidget(audio_card)

        # Action links grid
        aw = QWidget(self._body_host)
        ag = QGridLayout(aw)
        ag.setContentsMargins(0, 0, 0, 0)
        ag.setSpacing(5)
        ag.addWidget(self._make_chip(tr.get("memory", "Memory"), win.toggle_owner_style_popup, keep_open=False), 0, 0)
        ag.addWidget(self._make_chip("Persona .md" if en else "人设 .md", win.open_owner_style_md, keep_open=False), 0, 1)
        ag.addWidget(self._make_chip(tr.get("roadmap", "Roadmap"), win.toggle_roadmap_popup, keep_open=False), 1, 0)
        ag.addWidget(self._make_chip(tr.get("resetPos", "Reset Pos"), win.reset_to_bottom_right, keep_open=True), 1, 1)
        ag.addWidget(self._make_chip(tr.get("privacy", "Privacy"), win.show_privacy_notice, keep_open=False), 2, 0)
        ag.addWidget(
            self._make_chip(
                "Quick Guide" if en else "快速引导",
                self.show_onboarding_guide,
                object_name="chip_quick_guide",
                keep_open=True,
            ),
            2, 1,
        )
        if self._is_owner() and callable(getattr(win, "toggle_debug_inspector", None)):
            ag.addWidget(
                self._make_chip(
                    tr.get("debug", "Debug"),
                    win.toggle_debug_inspector,
                    object_name="chip_owner_debug",
                    keep_open=False,
                ),
                3, 0, 1, 2,
            )
        self._body_layout.addWidget(aw)
        self._body_layout.addStretch(1)

    def show_clear_of_pet(self, global_pos: QPoint, pet_rect: QRect, avail: tuple[int, int, int, int]) -> None:
        """Position the Prism panel cleanly beside the pet without obscuring the character."""
        ax, ay, aw, ah = avail
        self._body_scroll.setFixedHeight(max(260, min(376, ah - 230)))
        self.rebuild()
        self.adjustSize()
        pw = max(self.PANEL_WIDTH, self.width())
        ph = max(480, self.sizeHint().height())
        # Prefer left of pet; fall back to right if insufficient room.
        lx = pet_rect.left() - pw - 10
        rx = pet_rect.right() + 10
        if lx >= ax + 8:
            tx = lx
        elif rx + pw <= ax + aw - 8:
            tx = rx
        else:
            tx = global_pos.x() - pw // 2
        ty = min(max(ay + 8, pet_rect.top()), ay + ah - ph - 8)
        cx, cy = clamp_position(tx, ty, pw, ph, avail)
        self.move(cx, cy)
        self.show()
        self.raise_()


def toggle_control_panel_for(win: Any, global_pos: QPoint | None = None) -> PrismControlPanel:
    """Create or reopen the Prism frosted-glass control panel cleanly beside the pet window."""
    panel = getattr(win, "_control_panel", None)
    if panel is None or sip.isdeleted(panel):
        panel = PrismControlPanel(win, plugin_root=_PLUGIN_ROOT)
        win._control_panel = panel
    if global_pos is None:
        global_pos = win.geometry().center()
    avail = win._available_screen_tuple(global_pos) if callable(getattr(win, "_available_screen_tuple", None)) else (0, 0, 1920, 1040)
    panel.show_clear_of_pet(global_pos, win.geometry(), avail)
    return panel


def _make_safe_signal_emitter(win: Any, signal_name: str) -> Callable[[dict[str, Any]], None]:
    """Wrap cross-thread pyqtSignal.emit with weakref + closing/deleted guards (STAB-01)."""
    try:
        win_ref: Any = weakref.ref(win)
        use_weak = True
    except TypeError:
        win_ref = win
        use_weak = False
    is_qobj = isinstance(win, QObject)

    def _emit_safe(payload: dict[str, Any]) -> None:
        target = win_ref() if use_weak else win_ref
        if target is None or getattr(target, "_closing", False) is True:
            return
        if is_qobj and sip.isdeleted(target):
            return
        sig = getattr(target, signal_name, None)
        if sig is None:
            return
        try:
            sig.emit(payload)
        except RuntimeError:
            return

    return _emit_safe


def poll_pet_telemetry(win: Any) -> None:
    """Poll agent state, quota snapshots, owner-style, and PowerTools lastRunUsage asynchronously."""
    if win is None or getattr(win, "_closing", False) is True:
        return
    if isinstance(win, QObject) and sip.isdeleted(win):
        return
    import logging
    import os
    import time
    from pet_core import (
        compute_event_total_tokens,
        file_stat_sig,
        is_error_task_event,
        read_agent_state,
        read_quota_snapshot,
        sync_lifetime_tokens,
    )

    log = logging.getLogger("gemini_cat.pet")
    try:
        ag_sig = file_stat_sig(win.task_events_path.parent / "agent-state.json")
        if ag_sig != win._agent_sig:
            win._agent_sig = ag_sig
            win._agent_state = read_agent_state(win.task_events_path.parent)
        q_root = Path(os.environ.get("ANTIGRAVITY_APP_DATA_DIR", "").strip() or (Path.home() / ".gemini" / "antigravity"))
        q_sig = file_stat_sig(q_root / "plugin_data" / "agy-powertools" / "quota-samples.json")
        if q_sig != win._quota_sig:
            win._quota_sig = q_sig
            win._quota_snapshot = read_quota_snapshot()
        now_m = time.monotonic()
        if (now_m - win._last_owner_style_poll_at) >= 5.0 and not win._owner_style_fetching:
            win._last_owner_style_poll_at, win._owner_style_fetching = now_m, True
            win._owner_style_store.fetch_async(_make_safe_signal_emitter(win, "_owner_style_fetched"))
        if (now_m - win._last_usage_poll_at) >= 5.0 and not win._usage_fetching:
            win._last_usage_poll_at, win._usage_fetching = now_m, True
            win._usage_store.fetch_async(_make_safe_signal_emitter(win, "_usage_fetched"))
        data = win._read_task_events_json(check_mtime=True)
        if data is None:
            return
        win._task_events_data = data
        tokens, stage, _leveled = sync_lifetime_tokens(data, win.config)
        win._lifetime_tokens = tokens
        win.sim.set_milestone_stage(stage)
        win._check_companion_rank_up()
        ev = data.get("lastEvent")
        eid = str(ev.get("eventId") or "") if isinstance(ev, dict) else ""
        if not isinstance(ev, dict) or not eid or eid == win._last_seen_event_id:
            return
        win._last_seen_event_id = eid
        has_usage = compute_event_total_tokens(ev) > 0 or float(ev.get("totalCostUsd") or 0.0) > 0.0
        if is_error_task_event(ev):
            win._last_task_completed_at = time.monotonic()
            if has_usage:
                win.bubble_event = ev
            if not win.focus_mode:
                win.sim.trigger_bug_swat(str(ev.get("terminationReason") or ev.get("status") or "Error"))
                custom_err = win.sim._pick_persona_line("errorComfort")
                if custom_err:
                    win.sim.set_whisper(custom_err, 4.5, "cozy")
                if has_usage:
                    win.show_task_bubble(ev, persist=False)
            win._refresh_active_scene(time.monotonic())
        elif has_usage:
            win._last_task_completed_at = time.monotonic()
            win.bubble_event = ev
            if not win.focus_mode:
                win.show_task_bubble(ev, persist=False)
                win.sim.trigger_task_celebration(float(ev.get("totalCostUsd") or 0.0))
            win._refresh_active_scene(win._last_task_completed_at)
    except Exception as exc:
        log.debug("Task event poll error: %s", exc)

