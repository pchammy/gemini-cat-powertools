"""Owner-machine-only Action & Transition Debug Inspector popup for Desktop Pet.

Refuses to construct or open unless explicitly verified on the owner machine.
All preview state lives strictly in memory and is never persisted to disk.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from PyQt6.QtCore import QRectF, Qt, QTimer
from PyQt6.QtGui import QFont, QPainter
from PyQt6.QtWidgets import (
    QComboBox,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QVBoxLayout,
    QWidget,
)

from pet_core import (
    ACTION_FRAME_FOR_EVENT,
    ACTION_TRANSITIONS,
    ALL_ROAM_ACTION_SPECS,
    IDLE_MICRO_ACTIONS,
    VALID_OUTFITS,
    VALID_SCENES,
    load_outfit_manifest,
    normalize_outfit_id,
    resolve_language,
)
from pet_overlays_stage import _draw_starry_card
from pet_platform import get_ui_font_family

_PLUGIN_ROOT = Path(__file__).resolve().parent.parent
_UI_FONT_FAMILY = get_ui_font_family()
_UI_FONT_CSS = f'"{_UI_FONT_FAMILY}", "PingFang SC", "Noto Sans CJK SC", sans-serif'

_SPECIAL_EVENT_ITEMS: tuple[tuple[str, str, str], ...] = (
    ("rig:pose_cute_fists", "双拳卖萌 (Cute Fists)", "Cute Fists"),
    ("event:headpat", "摸头杀 (headpat)", "Headpat"),
    ("event:belly_pet", "揉肚肚 (belly_pet)", "Belly Pet"),
    ("event:tail_pet", "摸尾巴 (tail_pet)", "Tail Pet"),
    ("special:pounce", "飞扑光标 (pounce)", "Cursor Pounce"),
    ("special:dizzy", "转晕眼花 (dizzy)", "Cursor Dizzy"),
    ("special:bugSwat", "拍飞报错 (bugSwat)", "Bug Swat"),
    ("special:fishFeast", "小鱼干盛宴 (fishFeast)", "Starlight Fish Feast"),
    ("special:entrance", "重播入场 (entrance)", "Replay Entrance"),
    ("special:goodnight", "晚安仪式 (goodnight)", "Goodnight Ritual"),
)


def build_debug_action_catalog(
    outfit_manifest: dict[str, Any] | None = None,
    *,
    outfit: str = "starry-dress",
    lang: str = "zh",
) -> list[dict[str, Any]]:
    """Build the complete grouped action catalog for the debug inspector."""
    en = resolve_language(lang) == "en"
    oid = normalize_outfit_id(outfit)
    manifest = outfit_manifest if isinstance(outfit_manifest, dict) else load_outfit_manifest(_PLUGIN_ROOT)
    outfit_entry = next(
        (it for it in (manifest.get("outfits") or []) if isinstance(it, dict) and str(it.get("id") or "") == oid),
        {},
    )
    default_entry = next(
        (it for it in (manifest.get("outfits") or []) if isinstance(it, dict) and it.get("isDefault")),
        outfit_entry,
    )
    seated_meta = outfit_entry.get("seatedActions") or {}
    default_seated_meta = default_entry.get("seatedActions") or {}
    roam_meta = outfit_entry.get("roamFrames") or {}
    default_roam_meta = default_entry.get("roamFrames") or {}

    items: list[dict[str, Any]] = []

    # 1. Rig poses
    for rp in ACTION_TRANSITIONS.get("rigPoses") or []:
        rid = str(rp.get("id") or "")
        if not rid:
            continue
        lbl = str(rp.get("labelEn") if en else rp.get("labelZh")) or rid
        items.append({
            "id": rid if rid == "idle" else f"rig:{rid}",
            "category": "rig",
            "label": lbl,
            "note": str(rp.get("note") or ""),
            "available": True,
        })

    # 2. Seated action cards (pose_*.webp)
    pose_profiles = ACTION_TRANSITIONS.get("poseProfiles") or {}
    for pkey, prof in pose_profiles.items():
        lbl = str(prof.get("labelEn") if en else prof.get("labelZh")) or pkey
        arch = str(prof.get("archetype") or "")
        in_outfit = str(pkey) in seated_meta
        in_default = str(pkey) in default_seated_meta
        items.append({
            "id": str(pkey),
            "category": "seated",
            "label": lbl,
            "note": f"{pkey} · archetype={arch}" if arch else str(pkey),
            "available": in_outfit,
            "fallback_mode": "native" if in_outfit else ("rig-fallback" if in_default else "pending"),
        })

    # 3. 16 Idle micro-actions
    for ia in IDLE_MICRO_ACTIONS:
        aid = str(ia.get("id") or "")
        lbl = str(ia.get("label_en") if en else ia.get("label_zh")) or aid
        items.append({
            "id": f"idle:{aid}",
            "category": "idle",
            "label": lbl,
            "note": aid,
            "available": True,
        })

    # 4. Special interactions + all ACTION_FRAME_FOR_EVENT keys (incl. part_*)
    seen_ev: set[str] = set()
    for sid, zh, en_lbl in _SPECIAL_EVENT_ITEMS:
        seen_ev.add(sid)
        items.append({
            "id": sid,
            "category": "event",
            "label": en_lbl if en else zh,
            "note": sid,
            "available": True,
        })
    for ev_key, pose_target in sorted(ACTION_FRAME_FOR_EVENT.items()):
        full_id = f"event:{ev_key}"
        if full_id in seen_ev:
            continue
        items.append({
            "id": full_id,
            "category": "event",
            "label": f"{ev_key} -> {pose_target}",
            "note": pose_target,
            "available": True,
        })

    # 5. All canonical roam actions (incl. roam_wave & roam_pickup)
    for rs in ALL_ROAM_ACTION_SPECS:
        rid = str(rs.get("id") or "")
        if not rid:
            continue
        lbl = str(rs.get("label_en") if en else rs.get("label_zh")) or rid
        in_outfit = rid in roam_meta
        in_default = rid in default_roam_meta
        items.append({
            "id": f"roam:{rid}",
            "category": "roam",
            "label": lbl,
            "note": str(rs.get("category") or "stroll"),
            "available": in_outfit,
            "fallback_mode": "native" if in_outfit else ("rig-fallback" if in_default else "pending"),
        })

    # 6. Expressions, scenes & outfits
    for exp_id, zh, en_lbl in (
        ("auto", "表情：自动", "Expr: Auto"),
        ("happy", "表情：开心", "Expr: Happy"),
        ("blink", "表情：眨眼", "Expr: Blink"),
        ("cozy", "表情：慵懒", "Expr: Cozy"),
    ):
        items.append({
            "id": f"expr:{exp_id}",
            "category": "mood",
            "label": en_lbl if en else zh,
            "note": "expression",
            "available": True,
        })
    for sc_id in VALID_SCENES:
        items.append({
            "id": f"scene:{sc_id}",
            "category": "mood",
            "label": f"Scene: {sc_id}" if en else f"场景：{sc_id}",
            "note": "scene",
            "available": True,
        })
    for oid_item in VALID_OUTFITS:
        items.append({
            "id": f"outfit:{oid_item}",
            "category": "mood",
            "label": f"Outfit: {oid_item}" if en else f"换装：{oid_item}",
            "note": "outfit",
            "available": True,
        })

    return items


class DebugInspectorPopup(QWidget):
    """Frameless starry debug inspector panel restricted strictly to the owner machine."""

    def __init__(
        self,
        owner_window: Any,
        *,
        owner_verified: bool = False,
        parent: QWidget | None = None,
    ) -> None:
        if not (owner_verified and bool(getattr(owner_window, "is_owner_machine", False))):
            raise PermissionError("Action Debug Inspector is restricted to the owner machine.")
        super().__init__(parent)
        self._win = owner_window
        self._category = "all"
        self._catalog: list[dict[str, Any]] = []
        self._catalog_key: tuple[str, str] | None = None
        self._last_pair: tuple[str, str, int] = ("idle", "pose_wave_hi", 800)

        self.setWindowFlags(
            Qt.WindowType.Tool
            | Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
        )
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setFixedWidth(448)
        self.setMinimumHeight(590)
        self.setMaximumHeight(720)

        btn_qss = (
            "QPushButton{background:#eef2ff;color:#3730a3;border:1px solid #c4b5fd;border-radius:7px;"
            f"padding:5px 9px;min-height:18px;font-family:{_UI_FONT_CSS};font-size:11px;font-weight:600;}}"
            "QPushButton:hover{background:#e0e7ff;}"
            "QPushButton:checked{background:#6366f1;color:#fff;border-color:#4f46e5;}"
        )
        self._btn_qss = btn_qss

        root = QVBoxLayout(self)
        root.setContentsMargins(14, 12, 14, 12)
        root.setSpacing(7)

        hdr = QHBoxLayout()
        self._title_lbl = QLabel()
        self._title_lbl.setStyleSheet(f"color:#312e81;font-family:{_UI_FONT_CSS};font-size:14px;font-weight:700;")
        self._close_btn = QPushButton("×")
        self._close_btn.setFixedWidth(30)
        self._close_btn.setMinimumHeight(28)
        self._close_btn.setStyleSheet(btn_qss)
        self._close_btn.clicked.connect(self.hide)
        hdr.addWidget(self._title_lbl, 1)
        hdr.addWidget(self._close_btn)
        root.addLayout(hdr)

        # Live status telemetry strip
        self._status_lbl = QLabel()
        self._status_lbl.setWordWrap(True)
        self._status_lbl.setStyleSheet(
            "background:rgba(255,255,255,232);border:1px solid #c4b5fd;border-radius:9px;"
            f"padding:7px 9px;color:#1e1b4b;font-family:{_UI_FONT_CSS};font-size:11px;"
        )
        root.addWidget(self._status_lbl)

        self._progress_bar = QProgressBar()
        self._progress_bar.setRange(0, 100)
        self._progress_bar.setValue(0)
        self._progress_bar.setTextVisible(False)
        self._progress_bar.setFixedHeight(7)
        self._progress_bar.setStyleSheet(
            "QProgressBar{background:rgba(224,231,255,190);border:none;border-radius:3px;}"
            "QProgressBar::chunk{background:#6366f1;border-radius:3px;}"
        )
        root.addWidget(self._progress_bar)

        # From (A) -> To (B) Transition Lab
        lab_hdr = QLabel()
        self._lab_hdr = lab_hdr
        lab_hdr.setStyleSheet(f"color:#4f46e5;font-family:{_UI_FONT_CSS};font-size:12px;font-weight:700;")
        root.addWidget(lab_hdr)

        self._combo_a = QComboBox()
        self._combo_b = QComboBox()
        self._dwell_combo = QComboBox()
        self._dwell_combo.addItem("0.4s", 400)
        self._dwell_combo.addItem("0.8s", 800)
        self._dwell_combo.addItem("1.5s", 1500)
        self._dwell_combo.setCurrentIndex(1)
        for cb in (self._combo_a, self._combo_b, self._dwell_combo):
            cb.setMinimumHeight(28)
            cb.setStyleSheet(
                f"background:#fff;border:1px solid #c4b5fd;border-radius:7px;padding:4px 7px;font-family:{_UI_FONT_CSS};font-size:11px;color:#1e1b4b;"
            )
        pair_a_row = QHBoxLayout()
        lbl_a = QLabel("A:")
        lbl_a.setStyleSheet(f"color:#312e81;font-family:{_UI_FONT_CSS};font-size:11px;font-weight:700;")
        pair_a_row.addWidget(lbl_a)
        pair_a_row.addWidget(self._combo_a, 1)
        root.addLayout(pair_a_row)

        pair_b_row = QHBoxLayout()
        lbl_b = QLabel("B:")
        lbl_b.setStyleSheet(f"color:#312e81;font-family:{_UI_FONT_CSS};font-size:11px;font-weight:700;")
        pair_b_row.addWidget(lbl_b)
        pair_b_row.addWidget(self._combo_b, 1)
        pair_b_row.addWidget(self._dwell_combo)
        root.addLayout(pair_b_row)

        ctrl_row = QHBoxLayout()
        ctrl_row.setSpacing(5)
        self._play_btn = QPushButton()
        self._swap_btn = QPushButton()
        self._replay_btn = QPushButton()
        self._reset_btn = QPushButton()
        for b in (self._play_btn, self._swap_btn, self._replay_btn):
            b.setMinimumHeight(28)
            b.setStyleSheet(btn_qss)
        self._reset_btn.setMinimumHeight(28)
        self._reset_btn.setStyleSheet(
            "QPushButton{background:#fff1f2;color:#be123c;border:1px solid #fda4af;border-radius:7px;"
            f"padding:5px 9px;min-height:18px;font-family:{_UI_FONT_CSS};font-size:11px;font-weight:600;}}"
            "QPushButton:hover{background:#ffe4e6;}"
        )
        self._play_btn.clicked.connect(self.play_pair)
        self._swap_btn.clicked.connect(self.swap_pair)
        self._replay_btn.clicked.connect(self.replay_pair)
        self._reset_btn.clicked.connect(self.reset_to_auto)
        ctrl_row.addWidget(self._play_btn)
        ctrl_row.addWidget(self._swap_btn)
        ctrl_row.addWidget(self._replay_btn)
        ctrl_row.addWidget(self._reset_btn)
        root.addLayout(ctrl_row)

        spd_row = QHBoxLayout()
        spd_row.setSpacing(5)
        self._speed_lbl = QLabel()
        self._speed_lbl.setStyleSheet(f"color:#475569;font-family:{_UI_FONT_CSS};font-size:11px;font-weight:600;")
        spd_row.addWidget(self._speed_lbl)
        self._speed_btns: dict[float, QPushButton] = {}
        for val, text in ((0.25, "0.25×"), (0.5, "0.5×"), (1.0, "1×")):
            sb = QPushButton(text)
            sb.setCheckable(True)
            sb.setChecked(val == 1.0)
            sb.setMinimumHeight(28)
            sb.setStyleSheet(btn_qss)
            sb.clicked.connect(lambda _c=False, v=val: self.set_slow_mo(v))
            spd_row.addWidget(sb)
            self._speed_btns[val] = sb
        spd_row.addStretch(1)
        root.addLayout(spd_row)

        # Search + category pills
        self._search_edit = QLineEdit()
        self._search_edit.setMinimumHeight(28)
        self._search_edit.setStyleSheet(
            f"background:#fff;border:1px solid #c4b5fd;border-radius:7px;padding:4px 8px;font-family:{_UI_FONT_CSS};font-size:11px;color:#1e1b4b;"
        )
        self._search_edit.textChanged.connect(lambda _t: self._rebuild_action_rows())
        root.addWidget(self._search_edit)

        tabs_row = QHBoxLayout()
        tabs_row.setSpacing(4)
        self._tab_btns: dict[str, QPushButton] = {}
        for cat_id, zh, en_lbl in (
            ("all", "全部", "All"),
            ("rig", "骨骼", "Rig"),
            ("seated", "坐姿", "Seated"),
            ("idle", "待机", "Idle"),
            ("event", "事件", "Events"),
            ("roam", "漫游", "Roam"),
            ("mood", "氛围", "Mood"),
        ):
            tb = QPushButton(en_lbl if resolve_language(getattr(owner_window, "language", "auto")) == "en" else zh)
            tb.setCheckable(True)
            tb.setChecked(cat_id == "all")
            tb.setMinimumHeight(28)
            tb.setStyleSheet(btn_qss)
            tb.clicked.connect(lambda _c=False, cid=cat_id: self._select_category(cid))
            tabs_row.addWidget(tb)
            self._tab_btns[cat_id] = tb
        root.addLayout(tabs_row)

        # Scrollable action catalog
        self._scroll = QScrollArea()
        self._scroll.setWidgetResizable(True)
        self._scroll.setFrameShape(QScrollArea.Shape.NoFrame)
        self._scroll.setStyleSheet("QScrollArea{background:transparent;border:none;}")
        self._list_host = QWidget()
        self._list_host.setStyleSheet("background:transparent;")
        self._list_lay = QVBoxLayout(self._list_host)
        self._list_lay.setContentsMargins(0, 2, 4, 2)
        self._list_lay.setSpacing(4)
        self._scroll.setWidget(self._list_host)
        root.addWidget(self._scroll, 1)

        self._poll_timer = QTimer(self)
        self._poll_timer.setInterval(80)
        self._poll_timer.timeout.connect(self.refresh_status)

        self.refresh_catalog()
        self.refresh_status()

    def _is_en(self) -> bool:
        return resolve_language(getattr(self._win, "language", "auto")) == "en"

    def _select_category(self, cid: str) -> None:
        self._category = cid
        for k, btn in self._tab_btns.items():
            btn.setChecked(k == cid)
        self._rebuild_action_rows()

    def refresh_catalog(self, *, force: bool = False) -> None:
        en = self._is_en()
        lang_key = "en" if en else "zh"
        outfit = str(getattr(self._win, "outfit", "starry-dress"))
        cat_key = (outfit, lang_key)
        if not force and self._catalog_key == cat_key and self._catalog:
            return
        self._catalog_key = cat_key

        self._title_lbl.setText("Action Debug Inspector (Owner)" if en else "动作调试台（仅本机）")
        self._lab_hdr.setText("Transition Lab (From A → To B)" if en else "过渡实验室（A → B）")
        self._play_btn.setText("Play A → B" if en else "播放 A → B")
        self._swap_btn.setText("Swap A ↔ B" if en else "交换 A ↔ B")
        self._replay_btn.setText("Replay" if en else "重播")
        self._reset_btn.setText("Reset Auto" if en else "恢复自动")
        self._speed_lbl.setText("Slow-mo:" if en else "倍速：")
        self._search_edit.setPlaceholderText("Filter actions..." if en else "搜索动作 ID / 名称...")
        tab_labels = {
            "all": ("全部", "All"),
            "rig": ("骨骼", "Rig"),
            "seated": ("坐姿", "Seated"),
            "idle": ("待机", "Idle"),
            "event": ("事件", "Events"),
            "roam": ("漫游", "Roam"),
            "mood": ("氛围", "Mood"),
        }
        for cid, (zh_lbl, en_lbl) in tab_labels.items():
            if cid in self._tab_btns:
                self._tab_btns[cid].setText(en_lbl if en else zh_lbl)

        self._catalog = build_debug_action_catalog(outfit=outfit, lang=lang_key)

        prev_a = self._combo_a.currentData() or self._last_pair[0]
        prev_b = self._combo_b.currentData() or self._last_pair[1]
        self._combo_a.clear()
        self._combo_b.clear()
        for item in self._catalog:
            if item["id"].startswith(("outfit:", "special:")):
                continue
            disp = f"{item['label']} [{item['id']}]"
            self._combo_a.addItem(disp, item["id"])
            self._combo_b.addItem(disp, item["id"])
        idx_a = self._combo_a.findData(prev_a)
        idx_b = self._combo_b.findData(prev_b)
        if idx_a >= 0:
            self._combo_a.setCurrentIndex(idx_a)
        if idx_b >= 0:
            self._combo_b.setCurrentIndex(idx_b)
        self._rebuild_action_rows()

    def list_action_ids(self) -> list[str]:
        return [str(item["id"]) for item in self._catalog]

    def _rebuild_action_rows(self) -> None:
        while self._list_lay.count():
            child = self._list_lay.takeAt(0)
            w = child.widget()
            if w is not None:
                w.hide()
                w.setParent(None)
                w.deleteLater()
        en = self._is_en()
        query = self._search_edit.text().strip().lower()
        for item in self._catalog:
            if self._category != "all" and item["category"] != self._category:
                continue
            aid = str(item["id"])
            lbl = str(item["label"])
            if query and (query not in aid.lower() and query not in lbl.lower()):
                continue
            row = QWidget(self._list_host)
            rlay = QHBoxLayout(row)
            rlay.setContentsMargins(2, 1, 2, 1)
            rlay.setSpacing(4)
            fb_mode = str(item.get("fallback_mode") or ("native" if item.get("available", True) else "pending"))
            if fb_mode == "native":
                suffix = ""
                tip_extra = ""
            elif fb_mode == "rig-fallback":
                suffix = " (rig)" if en else " · 骨骼兜底"
                tip_extra = "\nFallback: rig/default pose preview" if en else "\n提示：当前服装未单导出，预览自动回退骨骼/默认动作"
            else:
                suffix = " (pending)" if en else " · 待补帧"
                tip_extra = "\nStatus: art frame pending; rig fallback active" if en else "\n状态：美术帧待补，当前使用骨骼兜底预览"
            play_b = QPushButton(f"{lbl}{suffix}")
            play_b.setMinimumHeight(28)
            play_b.setToolTip(f"{aid}\n{item.get('note', '')}{tip_extra}")
            play_b.setStyleSheet(
                "QPushButton{text-align:left;background:rgba(255,255,255,224);color:#1e1b4b;"
                f"border:1px solid #ddd6fe;border-radius:7px;padding:5px 8px;min-height:18px;font-family:{_UI_FONT_CSS};font-size:11px;}}"
                "QPushButton:hover{background:#eef2ff;border-color:#a5b4fc;}"
            )
            play_b.clicked.connect(lambda _c=False, target=aid: self.trigger_catalog_action(target))
            rlay.addWidget(play_b, 1)
            if not aid.startswith(("outfit:", "special:")):
                set_a = QPushButton("A")
                set_b = QPushButton("B")
                for sb in (set_a, set_b):
                    sb.setFixedWidth(28)
                    sb.setMinimumHeight(28)
                    sb.setStyleSheet(self._btn_qss)
                set_a.clicked.connect(lambda _c=False, target=aid: self.set_pair(target, str(self._combo_b.currentData() or "idle")))
                set_b.clicked.connect(lambda _c=False, target=aid: self.set_pair(str(self._combo_a.currentData() or "idle"), target))
                rlay.addWidget(set_a)
                rlay.addWidget(set_b)
            self._list_lay.addWidget(row)
        self._list_lay.addStretch(1)

    def trigger_catalog_action(self, action_id: str) -> None:
        aid = str(action_id or "idle")
        win = self._win
        sim = win.sim
        if aid.startswith("outfit:"):
            win.set_outfit(aid[7:])
        elif aid.startswith("roam:"):
            win.start_idle_roam(aid[5:], manual=True)
        elif aid == "special:pounce":
            sim.trigger_cursor_pounce()
        elif aid == "special:dizzy":
            sim.trigger_cursor_dizzy()
        elif aid == "special:bugSwat":
            sim.trigger_bug_swat("Debug Error")
        elif aid == "special:fishFeast":
            sim.trigger_starlight_fish_feast()
        elif aid == "special:entrance":
            win.replay_entrance()
        elif aid == "special:goodnight":
            win.start_goodnight()
        else:
            sim.start_debug_action(aid)
        win.update()
        self.refresh_status()

    def set_pair(self, from_id: str, to_id: str) -> None:
        ia = self._combo_a.findData(from_id)
        ib = self._combo_b.findData(to_id)
        if ia >= 0:
            self._combo_a.setCurrentIndex(ia)
        if ib >= 0:
            self._combo_b.setCurrentIndex(ib)
        self._last_pair = (from_id, to_id, int(self._dwell_combo.currentData() or 800))

    def play_pair(self) -> None:
        from_id = str(self._combo_a.currentData() or "idle")
        to_id = str(self._combo_b.currentData() or "idle")
        dwell_ms = int(self._dwell_combo.currentData() or 800)
        self._last_pair = (from_id, to_id, dwell_ms)
        self._win.sim.start_debug_transition(from_id, to_id, dwell_ms)
        self._win.update()
        self.refresh_status()

    def swap_pair(self) -> None:
        a = str(self._combo_a.currentData() or "idle")
        b = str(self._combo_b.currentData() or "idle")
        self.set_pair(b, a)

    def replay_pair(self) -> None:
        from_id, to_id, dwell_ms = self._last_pair
        self.set_pair(from_id, to_id)
        self._win.sim.start_debug_transition(from_id, to_id, dwell_ms)
        self._win.update()
        self.refresh_status()

    def set_slow_mo(self, scale: float) -> None:
        val = float(scale)
        self._win.sim.set_debug_time_scale(val)
        for k, btn in self._speed_btns.items():
            btn.setChecked(abs(k - val) < 0.01)
        self.refresh_status()

    def reset_to_auto(self) -> None:
        self._win.cancel_idle_roam(immediate=True)
        self._win.sim.reset_debug_preview()
        for k, btn in self._speed_btns.items():
            btn.setChecked(abs(k - 1.0) < 0.01)
        self._win.update()
        self.refresh_status()

    def refresh_status(self) -> None:
        frame = getattr(self._win, "_latest_frame", None) or {}
        tel = frame.get("transition_telemetry") or {}
        outfit = str(getattr(self._win, "outfit", "starry-dress"))
        active_action = str(frame.get("action_pose_key") or frame.get("active_pose") or "idle")
        from_id = str(tel.get("from_id") or "idle")
        to_id = str(tel.get("to_id") or "idle")
        phase = str(tel.get("phase") or "idle")
        prog = float(tel.get("progress") or 0.0)
        tscale = float(getattr(self._win.sim, "debug_time_scale", 1.0))
        self._status_lbl.setText(
            f"<b>outfit:</b> {outfit} · <b>active:</b> {active_action} · <b>scale:</b> {tscale:.2f}×<br>"
            f"<b>transition:</b> {from_id} → {to_id} · <b>phase:</b> {phase} ({round(prog * 100)}%)"
        )
        self._progress_bar.setValue(max(0, min(100, round(prog * 100))))

    def showEvent(self, event) -> None:  # noqa: N802
        self._poll_timer.start()
        self.refresh_catalog()
        self.refresh_status()
        super().showEvent(event)

    def hideEvent(self, event) -> None:  # noqa: N802
        self._poll_timer.stop()
        super().hideEvent(event)

    def closeEvent(self, event) -> None:  # noqa: N802
        self._poll_timer.stop()
        if hasattr(self._win, "sim") and callable(getattr(self._win.sim, "set_debug_time_scale", None)):
            self._win.sim.set_debug_time_scale(1.0)
        super().closeEvent(event)

    def paintEvent(self, _event) -> None:  # noqa: N802
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        _draw_starry_card(p, QRectF(4, 4, self.width() - 8, self.height() - 8), 14.0, kind="normal", border_width=1.4)


def toggle_debug_inspector_for(win: Any) -> DebugInspectorPopup | None:
    """Toggle the owner-only Action Debug Inspector; strictly no-op on non-owner machines."""
    if not bool(getattr(win, "is_owner_machine", False)):
        return None
    popup = getattr(win, "_debug_popup", None)
    if popup is None:
        popup = DebugInspectorPopup(win, owner_verified=True)
        win._debug_popup = popup
    if popup.isVisible():
        popup.hide()
        return popup
    popup.refresh_catalog()
    popup.refresh_status()
    win._place_side_popup(popup, 448, 640)
    return popup
