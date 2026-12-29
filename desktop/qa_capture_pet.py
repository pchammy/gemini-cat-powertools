"""Offscreen visual QA capture sheet for Gemini Cat ArtMesh Desktop Pet (PyQt6 + QtOpenGL)."""

from __future__ import annotations

import argparse
import json
import logging
import sys
import tempfile
from pathlib import Path
from typing import Any

_LOG = logging.getLogger("gemini_cat.qa_capture")

from PyQt6.QtCore import QRectF, Qt
from PyQt6.QtGui import QColor, QFont, QPainter, QPen, QPixmap
from PyQt6.QtWidgets import QApplication

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
DESKTOP_DIR = PLUGIN_ROOT / "desktop"
if str(DESKTOP_DIR) not in sys.path:
    sys.path.insert(0, str(DESKTOP_DIR))

from gemini_cat_pet import GeminiCatPetWindow  # noqa: E402
from pet_core import PetConfigStore  # noqa: E402


def _read_plugin_version() -> str:
    try:
        pkg = json.loads((PLUGIN_ROOT / "package.json").read_text(encoding="utf-8"))
        ver = str(pkg.get("version") or "").strip()
        if ver:
            return ver
    except Exception as exc:
        _LOG.debug("Failed reading package.json version: %s", exc)
    return "unknown"


PLUGIN_VERSION = _read_plugin_version()
OUT_PATH = Path(tempfile.gettempdir()) / "gemini_cat_desktop_qa.png"

ACADEMIC_EVENT: dict[str, Any] = {
    "eventId": "qa-v6-hybrid",
    "taskTitle": "hybrid-master-v6 QtOpenGL ArtMesh 与双形态校验",
    "modelName": "Gemini 4 Hydrogen XHigh",
    "inputTokens": 24800,
    "cacheReadTokens": 98400,
    "outputTokens": 5250,
    "totalTokens": 128450,
    "durationMs": 64200,
    "totalCostUsd": 0.297194,
}


def draw_simulated_antigravity_bg(
    painter: QPainter,
    card: QRectF,
    *,
    dark: bool,
    title: str,
) -> None:
    """Draw simulated light (#f4f6fb) / dark (#0e1120) Antigravity window behind the pet cutout."""
    bg_col = QColor(14, 17, 32) if dark else QColor(244, 246, 251)
    surface_col = QColor(24, 31, 52) if dark else QColor(255, 255, 255)
    border_col = QColor(71, 85, 105, 115) if dark else QColor(214, 221, 234)
    text_col = QColor(226, 232, 240) if dark else QColor(30, 41, 59)
    muted_col = QColor(148, 163, 184) if dark else QColor(100, 116, 139)

    painter.save()
    painter.setBrush(bg_col)
    painter.setPen(QPen(border_col, 1.5))
    painter.drawRoundedRect(card, 14, 14)

    header = QRectF(card.left() + 14, card.top() + 10, card.width() - 28, 26)
    painter.setFont(QFont("Microsoft YaHei UI", 9, QFont.Weight.Bold))
    painter.setPen(text_col)
    painter.drawText(header, Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, title)

    chat_left = card.left() + 16
    chat_top = card.top() + 70
    avail_w = card.width() - 32
    for idx, (msg, is_user) in enumerate(
        (
            ("hybrid-master-v6 QtOpenGL ArtMesh + 尾藏椅背 z-index 校验", True),
            ("已切换零假手立绘驱动、16 种待机微动作与 Lv.4 四色星环喵~", False),
            ("暗底 #0e1120 / 亮底 #f4f6fb 零黑框、零白边、紧凑栖息与挤边偷看", True),
        )
    ):
        bw = max(160.0, avail_w - 28.0)
        by = chat_top + idx * 62
        bubble_r = QRectF(chat_left + (24 if is_user else 0), by, bw, 46)
        painter.setBrush(QColor(56, 70, 110, 95) if (dark and is_user) else surface_col)
        painter.setPen(QPen(border_col, 1.0))
        painter.drawRoundedRect(bubble_r, 11, 11)
        painter.setFont(QFont("Microsoft YaHei UI", 8))
        painter.setPen(muted_col if not is_user else text_col)
        painter.drawText(
            bubble_r.adjusted(10, 6, -10, -6),
            Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter | Qt.TextFlag.TextWordWrap,
            msg,
        )

    comp = QRectF(chat_left, card.bottom() - 78, max(160.0, avail_w - 14), 62)
    painter.setBrush(surface_col)
    painter.setPen(QPen(border_col, 1.2))
    painter.drawRoundedRect(comp, 14, 14)
    painter.setFont(QFont("Microsoft YaHei UI", 8))
    painter.setPen(muted_col)
    painter.drawText(
        comp.adjusted(14, 10, -14, -10),
        Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignTop,
        "输入消息，@ 引用，/ 选择操作",
    )
    painter.restore()


def draw_badge(painter: QPainter, x: float, y: float, text: str, *, accent: QColor) -> None:
    """Draw a compact translucent label pill inside a comparison card."""
    painter.save()
    painter.setFont(QFont("Microsoft YaHei UI", 8, QFont.Weight.Bold))
    fm = painter.fontMetrics()
    w = fm.horizontalAdvance(text) + 18
    r = QRectF(x, y, w, 22)
    painter.setBrush(QColor(15, 23, 42, 226))
    painter.setPen(QPen(accent, 1.1))
    painter.drawRoundedRect(r, 11, 11)
    painter.setPen(QColor(241, 245, 249))
    painter.drawText(r, Qt.AlignmentFlag.AlignCenter, text)
    painter.restore()


def render_pet_custom(
    *,
    setup_fn,
    framing: str = "full",
    key_hud_mode: str = "desk",
    scale: float = 0.94,
    scene: str = "casual",
    skin: str = "auto",
    milestone_override: int | None = None,
    squeezed: bool = False,
    steps: int = 4,
    step_dt: float = 0.024,
) -> tuple[QPixmap, str]:
    """Render one GeminiCatPetWindow offscreen and return (QPixmap, renderer_kind, frame_info)."""
    with tempfile.TemporaryDirectory(prefix="gemini-cat-qa-") as tmp:
        tmp_dir = Path(tmp)
        store = PetConfigStore(tmp_dir / "qa_state.json")
        store.update(
            {
                "x": 0,
                "y": 0,
                "scale": scale,
                "framing": framing,
                "key_hud_mode": key_hud_mode,
                "locked": False,
                "follow_antigravity": False,
                "auto_squeeze": False,
                "squeezed": False,
                "skin": skin,
                "scene_override": "auto",
                "milestone_override": milestone_override,
            },
            persist=False,
        )
        win = GeminiCatPetWindow(
            config_store=store,
            task_events_path=tmp_dir / "qa_events.json",
            enable_global_hooks=False,
            skip_entrance=True,
        )
        win.bubble_event = dict(ACADEMIC_EVENT)
        if milestone_override is not None:
            win.set_milestone_override(milestone_override)
        if scene != "auto":
            win.set_scene_override(scene)
            win.sim.set_active_scene(scene)
        if squeezed:
            win.set_squeezed(True, persist=False)
        elif framing in ("full", "half", "micro"):
            win.sim.set_compact_perch(False)
            win.sim.set_camera_preset(framing, instant=True)

        setup_fn(win)
        for _ in range(max(1, steps)):
            win._latest_frame = win.sim.step(step_dt)

        pix = QPixmap(win.size())
        pix.fill(Qt.GlobalColor.transparent)
        win.render(pix)
        renderer_kind = win.stage_renderer.renderer_kind

        img = pix.toImage()
        for cx, cy in ((0, 0), (img.width() - 1, 0), (0, img.height() - 1), (img.width() - 1, img.height() - 1)):
            if img.pixelColor(cx, cy).alpha() != 0:
                raise AssertionError(f"Non-transparent corner ({cx}, {cy}) alpha={img.pixelColor(cx, cy).alpha()}")

        frame_info = dict(win._latest_frame or {})
        win.stage_renderer.cleanup()
        win.close()
        win.deleteLater()
        return pix, renderer_kind, frame_info


def run_phase2_captures(out_dir: Path) -> int:
    """Capture targeted Phase 2 desktop pet states (compact frame, proportions, 2-row HUD, G/H, mouse sweep, Owner Style dialogs)."""
    from pet_overlays import OwnerStyleNoticeDialog, OwnerStylePopup
    import json

    out_dir.mkdir(parents=True, exist_ok=True)
    app = QApplication(sys.argv[:1])
    sample_owner = {
        "ok": True,
        "noticeRequired": False,
        "tokenMode": "local_zero_token",
        "estimatedTokensPerRun": 1800,
        "personaPath": "catgirl-persona.md",
        "personaExists": True,
        "personaTotalLines": 6,
        "config": {
            "enabled": True,
            "noticeDismissed": True,
            "aiDistillEnabled": False,
            "aiModel": "gemini-2.5-flash",
            "aiDailyCap": 5,
            "aiDailyCount": 0,
            "aiDayKey": "2026-12-21",
            "aiEstimatedTokensPerRun": 1800,
            "hasApiKey": False,
            "hasCustomEndpoint": False,
            "maxTraces": 200,
        },
        "profile": {
            "version": 1,
            "enabled": True,
            "noticeDismissed": True,
            "totalTraces": 24,
            "lastUpdatedAt": 1766303700000,
            "recentTraces": [
                {"id": "t1", "convId": "c1", "text": "把肩宽改纤细一点啦~", "len": 10, "hour": 15, "ts": 1, "punct": "~"},
            ],
            "recentTopics": ["猫娘比例微调", "双行按键HUD", "鼠标同步挥动"],
            "topPhrases": [{"phrase": "猫娘", "count": 5}, {"phrase": "按键", "count": 4}],
            "fillers": [{"token": "喵", "count": 6}, {"token": "哈哈", "count": 4}],
            "punctuationProfile": {"tildeRate": 0.42, "exclaimRate": 0.18, "ellipsisRate": 0.08, "questionRate": 0.12, "periodRate": 0.2},
            "avgLen": 18,
            "activeHours": {"15": 8},
            "stylePromptHint": "轻松口语，偏短句，常带 ~ 与喵",
            "personaRulesSummary": "称呼：主人 | 禁止复读模板",
            "tokenMode": "local_zero_token",
            "aiDistillEnabled": False,
            "aiModel": "gemini-2.5-flash",
            "aiDailyCount": 0,
            "aiDailyCap": 5,
            "aiDayKey": "2026-12-21",
            "aiEstimatedTokensPerRun": 1800,
            "lastAiTokensUsed": 0,
            "lastAiDistilledAt": None,
            "aiProfileSummary": None,
        },
    }

    def render_state(name: str, *, dark: bool, setup_fn, steps: int = 12, step_dt: float = 0.022, scale: float = 0.9, show_bubble: bool = False):
        store = PetConfigStore(tmp_dir / "qa_state.json")
        store.update(
            {
                "x": 0,
                "y": 0,
                "scale": scale,
                "framing": "full",
                "key_hud_mode": "desk",
                "locked": False,
                "follow_antigravity": False,
                "auto_squeeze": False,
                "squeezed": False,
                "skin": "grown-adult",
                "scene_override": "casual",
                "milestone_override": 4,
            },
            persist=False,
        )
        win = GeminiCatPetWindow(
            config_store=store,
            task_events_path=tmp_dir / "qa_events.json",
            enable_global_hooks=False,
            skip_entrance=True,
        )
        win.bubble_visible = show_bubble
        if show_bubble:
            win.bubble_event = dict(ACADEMIC_EVENT)
        win._agent_state = {"state": "thinking", "conversationId": "qa", "toolName": "read_file"}
        win._quota_snapshot = {"gemini": {"5h": {"fraction": 0.58}, "weekly": {"fraction": 0.72}}}
        if hasattr(win, "_apply_owner_style_payload"):
            win._apply_owner_style_payload(sample_owner)
        setup_fn(win)
        for _ in range(max(1, steps)):
            win._latest_frame = win.sim.step(step_dt)
        pix = QPixmap(win.size())
        pix.fill(Qt.GlobalColor.transparent)
        win.render(pix)
        # Composite onto simulated Antigravity background with small outer border so margins/clipping are visible
        bg = QPixmap(win.width() + 40, win.height() + 40)
        bg.fill(QColor(14, 17, 32) if dark else QColor(244, 246, 251))
        bp = QPainter(bg)
        bp.setPen(QPen(QColor(71, 85, 105, 140) if dark else QColor(148, 163, 184, 140), 1))
        bp.drawRect(19, 19, win.width() + 1, win.height() + 1)
        bp.drawPixmap(20, 20, pix)
        bp.end()
        bg.save(str(out_dir / f"{name}.png"))
        raw_path = out_dir / f"raw_{name}.png"
        pix.save(str(raw_path))
        rk = win.stage_renderer.renderer_kind
        sz = (win.width(), win.height())
        info = {
            "name": name,
            "size": list(sz),
            "renderer": rk,
            "mouse_grab_mix": round(float(win._latest_frame.get("mouse_grab_mix", 0.0)), 3),
            "mouse_sweep_x": round(float(win._latest_frame.get("mouse_sweep_x", 0.0)), 2),
            "mouse_sweep_y": round(float(win._latest_frame.get("mouse_sweep_y", 0.0)), 2),
            "pose_left_tap": round(float((win._latest_frame.get("pose_weights") or {}).get("pose_left_tap", 0.0)), 3),
            "wpm": win.sim.get_wpm() if hasattr(win.sim, "get_wpm") else 0,
        }
        win.stage_renderer.cleanup()
        win.close()
        win.deleteLater()
        return bg, pix, info

    report = []
    with tempfile.TemporaryDirectory(prefix="gemini-cat-qa-p2-") as tmp:
        tmp_dir = Path(tmp)
        try:
            render_state("d01_idle_light", dark=False, steps=18, setup_fn=lambda w: (w.sim.set_target_gaze(0.0, 0.0), w.sim.set_whisper("", 0.0)))
            _, _, i1 = render_state("d02_idle_dark", dark=True, steps=18, setup_fn=lambda w: (w.sim.set_target_gaze(0.0, 0.0), w.sim.set_whisper("", 0.0)))
            report.append(i1)

            def setup_multirow(w):
                w.sim.set_whisper("正在敲 G / H 键喵~", 3.0, "happy")
                w.sim.apply_extended_pressed_codes({"ShiftLeft", "KeyG", "KeyH", "KeyT", "KeyY", "KeyB"})
            _, _, i2 = render_state("d03_hud_multirow", dark=True, steps=10, setup_fn=setup_multirow)
            report.append(i2)

            def setup_idle_key(w):
                w.sim.set_whisper("", 0.0)
                w.sim.apply_extended_pressed_codes(set())
            _, _, i3 = render_state("d04_key_idle", dark=True, steps=10, setup_fn=setup_idle_key)
            report.append(i3)

            def setup_key_g(w):
                w.sim.set_whisper("", 0.0)
                w.sim.apply_extended_pressed_codes({"KeyG"})
            _, _, i4 = render_state("d05_key_G", dark=True, steps=6, step_dt=0.02, setup_fn=setup_key_g)
            report.append(i4)

            def setup_key_h(w):
                w.sim.set_whisper("", 0.0)
                w.sim.apply_extended_pressed_codes({"KeyH"})
            _, _, i5 = render_state("d06_key_H", dark=True, steps=6, step_dt=0.02, setup_fn=setup_key_h)
            report.append(i5)

            def setup_mouse_left(w):
                w.sim.set_whisper("", 0.0)
                w.sim.set_target_gaze(-1.0, -0.4)
                w.sim.feed_cursor_motion(-220, -40, 0.02)
            _, _, i6 = render_state("d07_mouse_left", dark=True, steps=20, step_dt=0.02, setup_fn=setup_mouse_left)
            report.append(i6)

            def setup_mouse_center(w):
                w.sim.set_whisper("", 0.0)
                w.sim.set_target_gaze(0.0, 0.0)
                w.sim.feed_cursor_motion(20, 0, 0.02)
            _, _, i7 = render_state("d08_mouse_center", dark=True, steps=18, step_dt=0.02, setup_fn=setup_mouse_center)
            report.append(i7)

            def setup_mouse_right_click(w):
                w.sim.set_whisper("", 0.0)
                w.sim.set_target_gaze(1.0, 0.35)
                w.sim.feed_cursor_motion(220, 40, 0.02)
                for _ in range(16):
                    w.sim.step(0.02)
                w.sim.notify_mouse_click()
            _, _, i8 = render_state("d09_mouse_right_click", dark=True, steps=2, step_dt=0.015, setup_fn=setup_mouse_right_click)
            report.append(i8)

            # Render OwnerStyleNoticeDialog & OwnerStylePopup (0T & AI modes)
            notice_dlg = OwnerStyleNoticeDialog(language="zh", pending_enable=True)
            notice_dlg.show()
            app.processEvents()
            npix = QPixmap(notice_dlg.size())
            npix.fill(Qt.GlobalColor.transparent)
            notice_dlg.render(npix)
            npix.save(str(out_dir / "d10_owner_notice.png"))
            notice_dlg.close()

            store_tmp = PetConfigStore(tmp_dir / "qa_state.json")
            win_tmp = GeminiCatPetWindow(config_store=store_tmp, task_events_path=tmp_dir / "qa_events.json", enable_global_hooks=False, skip_entrance=True)
            popup = OwnerStylePopup(win_tmp._owner_style_store, language="zh")
            popup.refresh(language="zh", fetch=False, payload=sample_owner)
            popup.show()
            app.processEvents()
            ppix = QPixmap(popup.size())
            ppix.fill(Qt.GlobalColor.transparent)
            popup.render(ppix)
            ppix.save(str(out_dir / "d11_owner_popup_0t.png"))

            ai_owner = json.loads(json.dumps(sample_owner))
            ai_owner["tokenMode"] = "ai_manual"
            ai_owner["config"]["aiDistillEnabled"] = True
            ai_owner["config"]["hasApiKey"] = True
            ai_owner["config"]["aiDailyCount"] = 1
            ai_owner["profile"]["tokenMode"] = "ai_manual"
            ai_owner["profile"]["aiDistillEnabled"] = True
            ai_owner["profile"]["aiDailyCount"] = 1
            popup.refresh(language="zh", fetch=False, payload=ai_owner)
            app.processEvents()
            ppix2 = QPixmap(popup.size())
            ppix2.fill(Qt.GlobalColor.transparent)
            popup.render(ppix2)
            ppix2.save(str(out_dir / "d12_owner_popup_ai.png"))
            popup.close()
            win_tmp.stage_renderer.cleanup()
            win_tmp.close()

            (out_dir / "desktop_phase2_report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
            print(f"Saved desktop Phase 2 captures -> {out_dir}")
            for r in report:
                print(" ", r)
        finally:
            app.quit()
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=f"Render v{PLUGIN_VERSION} Gemini Cat Desktop Pet ArtMesh QA sheet.")
    parser.add_argument("--skip-entrance", action="store_true", help="Accepted for CLI compatibility.")
    parser.add_argument("--out", type=Path, default=None, help="Optional output PNG path.")
    parser.add_argument("--baseline", type=Path, default=None, help="Optional baseline PNG for pixel-diff regression check.")
    parser.add_argument("--diff-out", type=Path, default=None, help="Optional diff heatmap PNG output path.")
    parser.add_argument("--diff-threshold", type=float, default=0.05, help="Max allowed differing-pixel ratio (0..1).")
    parser.add_argument("--phase2-out", type=Path, default=None, help="Optional directory for Phase 2 desktop pet captures (HUD, G/H, mouse sweep, Owner Style dialogs).")
    parser.add_argument("--allow-software", action="store_true", help="Allow software renderer fallback (for headless/offscreen CI runners without OpenGL).")
    args = parser.parse_args(argv)

    if args.phase2_out is not None:
        return run_phase2_captures(args.phase2_out)

    out_path = args.out if args.out is not None else OUT_PATH
    app = QApplication(sys.argv[:1])

    cell_w, cell_h = 520, 620
    pad, gap = 22, 18
    cols, rows = 4, 2
    sheet_w = pad * 2 + cols * cell_w + (cols - 1) * gap
    sheet_h = pad * 2 + rows * cell_h + (rows - 1) * gap

    sheet = QPixmap(sheet_w, sheet_h)
    sheet.fill(QColor(9, 13, 24))
    painter = QPainter(sheet)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
    painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)

    def card_rect(idx: int) -> QRectF:
        col = idx % cols
        row = idx // cols
        return QRectF(pad + col * (cell_w + gap), pad + row * (cell_h + gap), cell_w, cell_h)

    renderers: list[str] = []
    try:
        # 1. Full Desk (Light #f4f6fb backdrop)
        c1 = card_rect(0)
        draw_simulated_antigravity_bg(painter, c1, dark=False, title="1. Full Desk (Light #f4f6fb) — hybrid-master-v6")
        pix1, rk1, f1 = render_pet_custom(
            framing="full",
            key_hud_mode="desk",
            scale=0.96,
            milestone_override=3,
            steps=6,
            setup_fn=lambda w: (
                w.sim.set_target_gaze(-0.18, 0.08),
                w.sim.set_whisper("", 0.0),
            ),
        )
        renderers.append(rk1)
        painter.drawPixmap(int(c1.right() - pix1.width() - 10), int(c1.bottom() - pix1.height() - 84), pix1)
        draw_badge(painter, c1.left() + 14, c1.top() + 38, f"renderer={rk1} · #f4f6fb Light {'✓' if f1.get('is_hybrid_v6') else '✗'}", accent=QColor(5, 150, 105))

        # 2. Full Desk (Dark #0e1120 backdrop + Lv.4 4-Color Gemini Star-Ring Glow)
        c2 = card_rect(1)
        draw_simulated_antigravity_bg(painter, c2, dark=True, title="2. Dark #0e1120 — Lv.4 Gemini Star-Ring Glow")
        pix2, rk2, f2 = render_pet_custom(
            framing="full",
            key_hud_mode="desk",
            scale=0.96,
            milestone_override=4,
            steps=8,
            setup_fn=lambda w: (
                w.sim.set_target_gaze(0.18, 0.06),
                w.sim.set_whisper("", 0.0),
            ),
        )
        renderers.append(rk2)
        painter.drawPixmap(int(c2.right() - pix2.width() - 10), int(c2.bottom() - pix2.height() - 84), pix2)
        draw_badge(painter, c2.left() + 14, c2.top() + 38, f"renderer={rk2} · Lv.4 {'✓' if int((f2.get('milestone') or {}).get('id', 0)) == 4 else '✗'}", accent=QColor(56, 189, 248))

        # 3. 2.5D Head Turn & Gaze + Typing (Light #f4f6fb)
        c3 = card_rect(2)
        draw_simulated_antigravity_bg(painter, c3, dark=False, title="3. 2.5D Head Turn & Typing (Light #f4f6fb)")
        pix3, rk3, f3 = render_pet_custom(
            framing="half",
            key_hud_mode="desk",
            scale=1.02,
            milestone_override=3,
            steps=24,
            setup_fn=lambda w: (
                w.sim.set_target_gaze(0.82, -0.40),
                w.sim.apply_extended_pressed_codes({"KeyW", "KeyE", "Space"}),
                w.sim.set_whisper("正在飞速敲代码喵~", 3.5, "happy"),
            ),
        )
        renderers.append(rk3)
        painter.drawPixmap(int(c3.right() - pix3.width() - 10), int(c3.bottom() - pix3.height() - 84), pix3)
        fake_h3 = bool(f3.get("use_articulated_hands"))
        draw_badge(painter, c3.left() + 14, c3.top() + 38, f"renderer={rk3} · Typing art_hands={fake_h3} {'✓' if not fake_h3 else '✗'}", accent=QColor(79, 70, 229))

        # 4. Idle Micro-Action (sip_milk_tea) + 5-Node Tail (Dark #0e1120)
        c4 = card_rect(3)
        draw_simulated_antigravity_bg(painter, c4, dark=True, title="4. Idle Micro-Action (sip_milk_tea) + Tail (#0e1120)")
        pix4, rk4, f4 = render_pet_custom(
            framing="full",
            key_hud_mode="desk",
            scale=0.96,
            milestone_override=3,
            steps=55,
            step_dt=0.025,
            setup_fn=lambda w: w.sim.trigger_idle_action("sip_milk_tea"),
        )
        renderers.append(rk4)
        painter.drawPixmap(int(c4.right() - pix4.width() - 10), int(c4.bottom() - pix4.height() - 84), pix4)
        draw_badge(painter, c4.left() + 14, c4.top() + 38, f"renderer={rk4} · act={f4.get('idle_action')} {'✓' if f4.get('idle_action') == 'sip_milk_tea' else '·'}", accent=QColor(217, 119, 6))

        # 5. half framing (Dark #0e1120)
        c5 = card_rect(4)
        draw_simulated_antigravity_bg(painter, c5, dark=True, title="5. half framing (Dark #0e1120)")
        pix5, rk5, f5 = render_pet_custom(
            framing="half",
            key_hud_mode="hidden",
            scale=1.0,
            milestone_override=3,
            steps=8,
            setup_fn=lambda w: (
                w.sim.set_target_gaze(-0.22, 0.12),
                w.sim.set_whisper("半身特写陪伴中喵 ✨", 3.5, "happy"),
            ),
        )
        renderers.append(rk5)
        painter.drawPixmap(int(c5.right() - pix5.width() - 12), int(c5.bottom() - pix5.height() - 12), pix5)
        draw_badge(
            painter,
            c5.left() + 14,
            c5.top() + 38,
            f"renderer={rk5} · half {pix5.width()}x{pix5.height()}",
            accent=QColor(244, 114, 182),
        )

        # 6. squeezed Peek (Light #f4f6fb)
        c6 = card_rect(5)
        draw_simulated_antigravity_bg(painter, c6, dark=False, title="6. squeezed Peek (Light #f4f6fb) — Native Peek")
        pix6, rk6, f6 = render_pet_custom(
            framing="full",
            key_hud_mode="desk",
            scale=1.0,
            milestone_override=3,
            squeezed=True,
            steps=6,
            setup_fn=lambda w: None,
        )
        renderers.append(rk6)
        painter.drawPixmap(int(c6.right() - pix6.width() - 16), int(c6.bottom() - pix6.height() - 16), pix6)
        draw_badge(
            painter,
            c6.left() + 14,
            c6.top() + 38,
            f"renderer={rk6} · squeezed {pix6.width()}x{pix6.height()} {'✓' if f6.get('squeezed') else '✗'}",
            accent=QColor(219, 39, 119),
        )

        # 7. Mini-scale (0.78) Simplified Props + waiting_approval badge + Dual-Arc Quota Ring
        c7 = card_rect(6)
        draw_simulated_antigravity_bg(painter, c7, dark=False, title="7. Scale 0.78 Simplified + Approve Badge + Quota Ring")
        pix7, rk7, f7 = render_pet_custom(
            framing="full",
            key_hud_mode="desk",
            scale=0.78,
            milestone_override=3,
            steps=6,
            setup_fn=lambda w: (
                setattr(w, "_agent_state", {"state": "waiting_approval", "conversationId": "qa-conv-123", "toolName": "ask_question", "detail": "Waiting for approval"}),
                setattr(w, "_quota_snapshot", {"gemini": {"5h": {"fraction": 0.14}, "weekly": {"fraction": 0.44}}}),
                w.sim.set_whisper("", 0.0),
            ),
        )
        renderers.append(rk7)
        painter.drawPixmap(int(c7.right() - pix7.width() - 16), int(c7.bottom() - pix7.height() - 84), pix7)
        draw_badge(
            painter,
            c7.left() + 14,
            c7.top() + 38,
            f"renderer={rk7} · scale=0.78 simplify={bool(f7.get('simplify_props'))} {'✓' if f7.get('simplify_props') else '✗'}",
            accent=QColor(217, 119, 6),
        )

        # 8. Privacy Notice Preview Card
        c8 = card_rect(7)
        draw_simulated_antigravity_bg(painter, c8, dark=True, title="8. Dark #0e1120 — Agent Error + Healthy Quota")
        pix8, rk8, f8 = render_pet_custom(
            framing="full",
            key_hud_mode="desk",
            scale=0.96,
            milestone_override=3,
            steps=6,
            setup_fn=lambda w: (
                setattr(w, "_agent_state", {"state": "error", "conversationId": "qa-conv-err", "toolName": "run_command", "detail": "exit 1"}),
                setattr(w, "_quota_snapshot", {"gemini": {"5h": {"fraction": 0.77}, "weekly": {"fraction": 0.44}}}),
                w.sim.set_whisper("", 0.0),
            ),
        )
        renderers.append(rk8)
        painter.drawPixmap(int(c8.right() - pix8.width() - 10), int(c8.bottom() - pix8.height() - 84), pix8)
        draw_badge(
            painter,
            c8.left() + 14,
            c8.top() + 38,
            f"renderer={rk8} · error badge + 77% quota",
            accent=QColor(225, 29, 72),
        )

        painter.end()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        sheet.save(str(out_path))
        print(f"Saved v6 QA sheet: {out_path} ({sheet_w}x{sheet_h}), renderers={renderers}")

        if args.baseline is not None and args.baseline.exists():
            from PyQt6.QtGui import QImage
            base_img = QImage(str(args.baseline)).convertToFormat(QImage.Format.Format_RGBA8888)
            cur_img = sheet.toImage().convertToFormat(QImage.Format.Format_RGBA8888)
            if base_img.size() != cur_img.size():
                print(f"DIFF_ERROR: size mismatch baseline={base_img.width()}x{base_img.height()} current={cur_img.width()}x{cur_img.height()}", file=sys.stderr)
                return 2
            import numpy as np
            b_ptr = base_img.constBits(); b_ptr.setsize(base_img.sizeInBytes())
            c_ptr = cur_img.constBits(); c_ptr.setsize(cur_img.sizeInBytes())
            b_arr = np.frombuffer(b_ptr, dtype=np.uint8).reshape(base_img.height(), base_img.bytesPerLine())[:, :base_img.width() * 4].reshape(base_img.height(), base_img.width(), 4).astype(np.int16)
            c_arr = np.frombuffer(c_ptr, dtype=np.uint8).reshape(cur_img.height(), cur_img.bytesPerLine())[:, :cur_img.width() * 4].reshape(cur_img.height(), cur_img.width(), 4).astype(np.int16)
            delta = np.abs(c_arr - b_arr).max(axis=2)
            diff_ratio = float((delta > 12).mean())
            mae = float(np.abs(c_arr - b_arr).mean())
            print(f"PIXEL_DIFF: ratio={diff_ratio:.5f} mae={mae:.3f} threshold={args.diff_threshold:.5f}")
            if args.diff_out is not None:
                vis = np.zeros((base_img.height(), base_img.width(), 4), dtype=np.uint8)
                vis[..., 0] = np.clip(delta * 4, 0, 255)
                vis[..., 1] = np.clip(b_arr[..., 1] * 0.25, 0, 255).astype(np.uint8)
                vis[..., 2] = np.clip(b_arr[..., 2] * 0.25, 0, 255).astype(np.uint8)
                vis[..., 3] = 255
                diff_img = QImage(vis.data, base_img.width(), base_img.height(), base_img.width() * 4, QImage.Format.Format_RGBA8888).copy()
                args.diff_out.parent.mkdir(parents=True, exist_ok=True)
                diff_img.save(str(args.diff_out))
            if diff_ratio > args.diff_threshold:
                print(f"PIXEL_DIFF_EXCEEDED: {diff_ratio:.5f} > {args.diff_threshold:.5f}", file=sys.stderr)
                return 2
    finally:
        app.quit()

    sw = ("software",) if args.allow_software else ()
    allowed_by_tile = (
        ("opengl", "moc3") + sw,                # 1. full desk light
        ("opengl", "moc3") + sw,                # 2. dark + Lv.4 ring
        ("opengl", "moc3") + sw,                # 3. 2.5D head turn + typing
        ("opengl", "moc3", "action_pose") + sw, # 4. sip_milk_tea static pose
        ("opengl", "moc3") + sw,                # 5. half framing
        ("none", "opengl", "moc3") + sw,        # 6. squeezed peek overlay
        ("opengl", "moc3") + sw,                # 7. scale 0.78 simplified
        ("opengl", "moc3") + sw,                # 8. error badge + healthy quota
    )
    bad = [
        (idx + 1, r, allowed_by_tile[idx])
        for idx, r in enumerate(renderers)
        if idx >= len(allowed_by_tile) or r not in allowed_by_tile[idx]
    ]
    if bad:
        print(f"ERROR: unexpected renderer(s) {bad} in {renderers}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
