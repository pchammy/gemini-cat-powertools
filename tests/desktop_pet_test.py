"""Unit tests for gemini-cat-powertools/desktop/pet_core.py."""

from __future__ import annotations

import math
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
DESKTOP_DIR = PLUGIN_ROOT / "desktop"
if str(DESKTOP_DIR) not in sys.path:
    sys.path.insert(0, str(DESKTOP_DIR))

from pet_core import (  # noqa: E402
    BELLY_PET_QUOTES,
    DESK_KEY_BY_CODE,
    EXTENDED_KEYS,
    HEADPAT_QUOTES,
    IDLE_MICRO_ACTION_BY_ID,
    IDLE_MICRO_ACTIONS,
    KEY_ROWS,
    MILESTONE_STAGES,
    MONITORED_KEYS,
    OwnerStyleStore,
    PERSONA_SCENES,
    SQUEEZE_QUOTES,
    TAIL_PET_QUOTES,
    VALID_FRAMINGS,
    VALID_KEY_HUD_MODES,
    VALID_SCENES,
    VALID_SKINS,
    PetConfigStore,
    RigSimulation,
    TypingStatsTracker,
    clamp_position,
    detect_scene_persona,
    fbm_noise,
    format_combo_label,
    format_compact_tokens,
    format_duration_ms,
    format_usd,
    is_error_task_event,
    is_hybrid_v6_manifest,
    load_rig_manifest,
    normalize_skin_id,
    parse_persona_markdown,
    physical_rect_to_logical,
    pick_cost_mood,
    pick_latest_task_event,
    resolve_effective_skin,
    resolve_milestone_stage,
    resolve_skin_assets,
    should_auto_squeeze,
    summarize_today_tasks,
    sync_lifetime_tokens,
    write_json_atomic,
)
from pet_mesh_renderer import ArtMeshDeformer, CharacterStageRenderer  # noqa: E402
from pet_moc3_adapter import Moc3ModelAdapter  # noqa: E402

REQUIRED_STEP_V3_KEYS = (
    "scene_mode",
    "milestone",
    "entrance_phase",
    "cat_visible",
    "entrance_offset_x",
    "entrance_hop_y",
    "squeezed",
    "squeeze_progress",
    "squeeze_quote",
    "desk_active_keys",
    "recent_typed_text",
    "evolution_flash",
)


class DesktopPetCoreTests(unittest.TestCase):
    def test_load_rig_manifest_parses_v3_artmesh_rig(self) -> None:
        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        self.assertEqual(manifest["version"], 6)
        self.assertEqual(manifest["rigModel"], "hybrid-master-v6")
        self.assertEqual(manifest["poseMode"], "front-desk")
        self.assertEqual(manifest["rigRevision"], "hybrid-master-v6-adult")
        self.assertIn("compact_perch", manifest["cameras"])
        self.assertGreaterEqual(len(manifest["layers"]), 8)
        for layer in (
            "chair_back",
            "tail",
            "torso_body",
            "ear_left",
            "ear_right",
            "head_base",
            "ahoge",
            "keyboard_fg",
        ):
            self.assertIn(layer, manifest["layers"])

    def test_monitored_keys_match_21_key_deck(self) -> None:
        self.assertEqual(len(MONITORED_KEYS), 21)
        self.assertEqual([len(row) for row in KEY_ROWS], [6, 6, 6, 3])
        for k in MONITORED_KEYS:
            self.assertIn(k["row"], (0, 1, 2, 3))
            self.assertGreater(float(k["span"]), 0.0)
        self.assertEqual(format_combo_label({"KeyS", "KeyA", "ControlLeft"}), "Ctrl + A + S")
        self.assertEqual(format_combo_label(set()), "等待按键")

    def test_extended_desk_keyboard_mapping_and_fused_default(self) -> None:
        self.assertEqual(
            VALID_KEY_HUD_MODES, ("desk", "compact", "full", "bubble", "hidden")
        )
        self.assertEqual(PetConfigStore.DEFAULTS["key_hud_mode"], "desk")
        self.assertEqual(len(EXTENDED_KEYS), 103)
        self.assertEqual(len(DESK_KEY_BY_CODE), 103)

        for code_idx in range(0x41, 0x5B):
            code = f"Key{chr(code_idx)}"
            self.assertIn(code, DESK_KEY_BY_CODE)
            self.assertEqual(DESK_KEY_BY_CODE[code]["vk"], code_idx)
        for digit in range(10):
            code = f"Digit{digit}"
            self.assertIn(code, DESK_KEY_BY_CODE)
            self.assertEqual(DESK_KEY_BY_CODE[code]["vk"], 0x30 + digit)
        for ctrl in (
            "Escape",
            "Tab",
            "CapsLock",
            "ShiftLeft",
            "ShiftRight",
            "ControlLeft",
            "ControlRight",
            "AltLeft",
            "AltRight",
            "MetaLeft",
            "MetaRight",
            "ContextMenu",
            "Space",
            "Enter",
            "Backspace",
            "Slash",
            "Backquote",
            "Minus",
            "Equal",
            "BracketLeft",
            "BracketRight",
            "Backslash",
            "Semicolon",
            "Quote",
            "Comma",
            "Period",
            "PrintScreen",
            "ScrollLock",
            "Pause",
            "Insert",
            "Home",
            "PageUp",
            "Delete",
            "End",
            "PageDown",
            "ArrowUp",
            "ArrowDown",
            "ArrowLeft",
            "ArrowRight",
            "NumLock",
            "NumpadDivide",
            "NumpadMultiply",
            "NumpadSubtract",
            "NumpadAdd",
            "NumpadDecimal",
            *(f"F{i}" for i in range(1, 13)),
            *(f"Numpad{i}" for i in range(10)),
        ):
            self.assertIn(ctrl, DESK_KEY_BY_CODE)

        rows_by_v: dict[float, list[dict]] = {}
        for item in EXTENDED_KEYS:
            self.assertIn(item["side"], ("left", "right", "space"))
            self.assertGreaterEqual(item["u"], 0.0)
            self.assertGreater(item["uw"], 0.0)
            self.assertLessEqual(item["u"] + item["uw"], 1.0)
            self.assertGreaterEqual(item["v"], 0.0)
            self.assertGreater(item["vh"], 0.0)
            self.assertLessEqual(item["v"] + item["vh"], 1.0)
            rows_by_v.setdefault(item["v"], []).append(item)

        for row_items in rows_by_v.values():
            ordered = sorted(row_items, key=lambda x: x["u"])
            for left, right in zip(ordered, ordered[1:]):
                self.assertLessEqual(left["u"] + left["uw"], right["u"])

        self.assertEqual(format_combo_label({"ControlLeft", "KeyH"}), "Ctrl + H")

    def test_usd_token_duration_and_mood_formatting(self) -> None:
        self.assertEqual(format_usd(0), "$0.000")
        self.assertEqual(format_usd(0.00054), "$0.00054")
        self.assertEqual(format_usd(0.0444), "$0.0444")
        self.assertEqual(format_usd(0.29719), "$0.297")
        self.assertEqual(format_compact_tokens(925332), "925.3k")
        self.assertEqual(format_duration_ms(83089), "1m 23s")
        self.assertEqual(pick_cost_mood(0.001), "超省钱喵 ✨")
        self.assertEqual(pick_cost_mood(0.015), "好快好稳喵~")
        self.assertEqual(pick_cost_mood(0.297), "辛苦啦喵 ♥")

    def test_pick_latest_task_event_skips_zero_subagent_noise(self) -> None:
        sample = {
            "lastEvent": {
                "eventId": "subagent-zero",
                "totalTokens": 0,
                "totalCostUsd": 0,
                "modelName": "gemini-4-hydrogen",
            },
            "history": [
                {"eventId": "subagent-zero", "totalTokens": 0, "totalCostUsd": 0},
                {
                    "eventId": "main-turn",
                    "totalTokens": 925332,
                    "totalCostUsd": 0.297194,
                    "modelName": "Gemini 4 Neon",
                },
            ],
        }
        chosen = pick_latest_task_event(sample, allow_zero_fallback=False)
        self.assertIsNotNone(chosen)
        self.assertEqual(chosen["eventId"], "main-turn")

        zero_only = {"lastEvent": {"eventId": "z1", "totalTokens": 0, "totalCostUsd": 0}, "history": []}
        self.assertIsNone(pick_latest_task_event(zero_only, allow_zero_fallback=False))
        self.assertEqual(pick_latest_task_event(zero_only, allow_zero_fallback=True)["eventId"], "z1")

    def test_config_store_round_trip_and_clamp(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg_path = Path(tmp) / "desktop-pet-state.json"
            store = PetConfigStore(cfg_path)
            self.assertEqual(store.state["key_hud_mode"], "desk")
            self.assertEqual(store.state["scene_override"], "auto")
            self.assertTrue(store.state["auto_squeeze"])
            self.assertFalse(store.state["squeezed"])
            self.assertEqual(store.state["lifetime_tokens"], 0)
            self.assertIsNone(store.state["milestone_override"])

            long_ids = [f"evt-{i}" for i in range(550)]
            store.update(
                {
                    "x": 420,
                    "y": 310,
                    "scale": 2.5,
                    "framing": "half",
                    "locked": True,
                    "key_hud_mode": "compact",
                    "lifetime_tokens": 1_234_567,
                    "counted_event_ids": long_ids,
                    "milestone_override": 3,
                    "scene_override": "academic",
                    "auto_squeeze": False,
                    "squeezed": True,
                }
            )
            reloaded = PetConfigStore(cfg_path)
            self.assertEqual(reloaded.state["x"], 420)
            self.assertEqual(reloaded.state["y"], 310)
            self.assertEqual(reloaded.state["scale"], 2.0)  # Clamped safely
            self.assertEqual(reloaded.state["framing"], "half")
            self.assertTrue(reloaded.state["locked"])
            self.assertEqual(reloaded.state["key_hud_mode"], "compact")
            self.assertEqual(reloaded.state["lifetime_tokens"], 1_234_567)
            self.assertEqual(len(reloaded.state["counted_event_ids"]), 500)
            self.assertEqual(reloaded.state["counted_event_ids"][0], "evt-50")
            self.assertEqual(reloaded.state["counted_event_ids"][-1], "evt-549")
            self.assertIsNone(reloaded.state["milestone_override"])
            self.assertEqual(reloaded.state["scene_override"], "academic")
            self.assertFalse(reloaded.state["auto_squeeze"])
            self.assertTrue(reloaded.state["squeezed"])

        self.assertEqual(clamp_position(-50, 9999, 300, 400, (0, 0, 1920, 1040)), (0, 640))

    def test_rig_simulation_keys_hit_test_and_lounge(self) -> None:
        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.set_language("zh")
        sim.set_camera_preset("full", instant=True)

        # Head region center ~(500, 150) in 1024 space -> hit_test_region returns "head"
        hx, hy = sim.base_to_widget(500.0, 150.0, 324.0, 248.0)
        self.assertEqual(sim.hit_test_region(hx, hy, 324.0, 248.0), "head")

        # Belly region center ~(512, 600) in 1024 space -> hit_test_region returns "belly" (never "chair")
        self.assertFalse(hasattr(sim, "trigger_chair_bounce"))
        bx, by = sim.base_to_widget(512.0, 600.0, 324.0, 248.0)
        self.assertEqual(sim.hit_test_region(bx, by, 324.0, 248.0), "belly")

        # Outer shoulder/chair region -> "body" (at Lv.1 left chair (280, 480); at Lv.3 right shoulder/chair (720, 480))
        cx_l, cy_l = sim.base_to_widget(280.0, 480.0, 324.0, 248.0)
        self.assertEqual(sim.hit_test_region(cx_l, cy_l, 324.0, 248.0), "body")
        sim.set_milestone_stage(MILESTONE_STAGES[0])
        cx, cy = sim.base_to_widget(680.0, 480.0, 324.0, 248.0)
        self.assertEqual(sim.hit_test_region(cx, cy, 324.0, 248.0), "body")

        sim.trigger_headpat()
        frame = sim.step(0.016)
        self.assertTrue(frame["headpat_active"])
        self.assertGreater(frame["happy_mix"], 0.05)
        self.assertLess(frame["happy_mix"], 0.95)
        self.assertIn("摸头", frame["whisper_text"])
        self.assertIn("喵", frame["whisper_text"])
        for key in REQUIRED_STEP_V3_KEYS:
            self.assertIn(key, frame)
        for _ in range(18):
            f_settled = sim.step(0.02)
        self.assertGreaterEqual(f_settled["happy_mix"], 0.9)

        # Belly pet triggers squish, sparkles, smooth happy_mix crossfade, and non-repeating rotated quotes
        self.assertGreaterEqual(len(HEADPAT_QUOTES), 10)
        self.assertGreaterEqual(len(BELLY_PET_QUOTES), 10)
        self.assertGreaterEqual(len(TAIL_PET_QUOTES), 8)
        seen_belly: set[str] = set()
        for _ in range(len(BELLY_PET_QUOTES)):
            sim.trigger_belly_pet()
            f_belly = sim.step(0.016)
            self.assertTrue(f_belly["belly_pet_active"])
            self.assertGreater(f_belly["happy_mix"], 0.15)
            self.assertLess(sim.belly_spring.pos, 0.0)
            self.assertIn("喵", f_belly["whisper_text"])
            seen_belly.add(f_belly["whisper_text"])
        for _ in range(18):
            f_belly_settled = sim.step(0.02)
        self.assertGreaterEqual(f_belly_settled["happy_mix"], 0.9)
        self.assertEqual(len(seen_belly), len(BELLY_PET_QUOTES))

        newly = sim.apply_pressed_codes({"KeyA", "Enter"})
        self.assertEqual(set(newly), {"KeyA", "Enter"})
        frame2 = sim.step(0.016)
        self.assertTrue(frame2["left_down"])
        self.assertTrue(frame2["right_down"])
        self.assertEqual(set(frame2["desk_active_keys"]), {"Enter", "KeyA"})
        self.assertGreaterEqual(len(sim.trails), 2)

        # Advance 30s without input -> cozy idle transition triggers automatically
        sim.apply_pressed_codes(set())
        for _ in range(750):
            f_idle = sim.step(0.04)
        self.assertTrue(f_idle["cozy_active"])
        self.assertIn("喵", f_idle["whisper_text"])

    def test_entrance_choreography_and_snapshots(self) -> None:
        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.set_language("zh")

        # Default init is ready/live so existing workflows aren't blocked
        init_frame = sim.step(0.016)
        self.assertEqual(init_frame["entrance_phase"], "live")
        self.assertTrue(init_frame["cat_visible"])

        sim.start_entrance()
        f0 = sim.step(0.05)
        self.assertEqual(f0["entrance_phase"], "empty_chair")
        self.assertFalse(f0["cat_visible"])
        self.assertEqual(f0["entrance_offset_x"], 360.0)

        # Advance into walk_in (past 0.65s)
        for _ in range(14):
            f_walk = sim.step(0.05)
        self.assertEqual(f_walk["entrance_phase"], "walk_in")
        self.assertTrue(f_walk["cat_visible"])
        self.assertGreater(f_walk["entrance_offset_x"], 0.0)
        self.assertLess(f_walk["entrance_offset_x"], 360.0)
        self.assertLessEqual(f_walk["entrance_hop_y"], 0.0)
        self.assertIn("电竞椅", f_walk["whisper_text"])
        self.assertIn("喵", f_walk["whisper_text"])

        # Advance past 2.15s -> sit_bounce
        for _ in range(30):
            f_sit = sim.step(0.05)
        self.assertEqual(f_sit["entrance_phase"], "sit_bounce")
        self.assertLess(sim.chair_bounce_spring.pos, 0.0)

        # Advance past 2.75s -> zoom_in -> default entrance keeps full-body framing
        for _ in range(14):
            f_zoom = sim.step(0.05)
        self.assertEqual(f_zoom["entrance_phase"], "zoom_in")
        self.assertEqual(sim.camera_preset, "full")

        # Advance past 3.65s -> live
        for _ in range(20):
            f_live = sim.step(0.05)
        self.assertEqual(f_live["entrance_phase"], "live")
        self.assertTrue(f_live["cat_visible"])
        self.assertEqual(f_live["entrance_offset_x"], 0.0)
        self.assertEqual(f_live["entrance_hop_y"], 0.0)

        # Snapshots & skip
        sim.set_entrance_snapshot("walk_in", 0.125)
        self.assertEqual(sim.entrance_phase, "walk_in")
        self.assertTrue(sim.cat_visible)
        p_eff = (0.125 * 1.49) / 1.50
        ease_snap = 1.0 - (1.0 - p_eff) ** 3
        stride_snap = ((360.0 * ease_snap) / 48.0) * math.pi
        expected_hop = -(math.sin(stride_snap) ** 2) * 14.0 * math.sin(p_eff * math.pi)
        self.assertAlmostEqual(sim.entrance_hop_y, expected_hop, places=1)
        self.assertAlmostEqual(sim.walk_stride_phase, stride_snap, places=3)
        sim.set_entrance_snapshot("empty_chair", 0.5)
        self.assertFalse(sim.cat_visible)
        sim.skip_entrance()
        self.assertEqual(sim.entrance_phase, "live")
        self.assertTrue(sim.cat_visible)
        # Explicit end_preset="half" still honors user's chosen framing on replay
        sim.start_entrance(end_preset="half")
        for _ in range(60):
            sim.step(0.05)
        self.assertEqual(sim.entrance_phase, "zoom_in")
        self.assertEqual(sim.camera_preset, "half")
        sim.skip_entrance()

    def test_milestone_stages_sync_and_evolution_flash(self) -> None:
        self.assertEqual([s["id"] for s in MILESTONE_STAGES], [4])
        self.assertEqual([s["min_tokens"] for s in MILESTONE_STAGES], [0])
        for s in MILESTONE_STAGES:
            self.assertIn("喵", s["quote"])

        self.assertEqual(resolve_milestone_stage(250_000)["ornament"], "star_crown")
        self.assertEqual(resolve_milestone_stage(16_000_000)["id"], 4)
        self.assertEqual(resolve_milestone_stage(100, override_id=1)["id"], 4)

        with tempfile.TemporaryDirectory() as tmp:
            store = PetConfigStore(Path(tmp) / "state.json")
            batch1 = [
                {"eventId": f"old-{i}", "totalTokens": 1_000}
                for i in range(300)
            ]
            total1, stage1, leveled1 = sync_lifetime_tokens(
                {"lastEvent": batch1[-1], "history": list(reversed(batch1))}, store
            )
            self.assertEqual(total1, 300_000)
            self.assertEqual(stage1["id"], 4)
            self.assertFalse(leveled1)

            batch2 = [
                {"eventId": f"mid-{i}", "totalTokens": 1_000}
                for i in range(240)
            ]
            data = {
                "lastEvent": {"eventId": "big-turn", "totalTokens": 600_000},
                "history": [{"eventId": "big-turn", "totalTokens": 600_000}] + list(reversed(batch2)),
            }
            total, stage, leveled = sync_lifetime_tokens(data, store)
            self.assertEqual(total, 540 * 1_000 + 600_000)
            self.assertEqual(stage["id"], 4)
            self.assertFalse(leveled)
            self.assertEqual(len(store.state["counted_event_ids"]), 500)
            self.assertNotIn("old-0", store.state["counted_event_ids"])
            self.assertIn("big-turn", store.state["counted_event_ids"])

            total2, stage2, leveled2 = sync_lifetime_tokens(data, store)
            self.assertEqual(total2, total)
            self.assertEqual(stage2["id"], 4)
            self.assertFalse(leveled2)

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.set_milestone_stage(MILESTONE_STAGES[0])
        sim.trigger_evolution_flash()
        f1 = sim.step(0.016)
        self.assertEqual(f1["milestone"]["id"], 4)
        self.assertGreater(f1["evolution_flash"], 0.9)
        for _ in range(30):
            f_later = sim.step(0.04)
        self.assertEqual(f_later["evolution_flash"], 0.0)

    def test_scene_persona_detection_and_overrides(self) -> None:
        self.assertEqual(
            VALID_SCENES, ("auto", "casual", "academic", "turbo", "night", "comfort")
        )
        self.assertEqual(detect_scene_persona({"modelName": "gemini-2.5-pro"}), "academic")
        self.assertEqual(detect_scene_persona({"modelName": "claude-opus-4"}), "academic")
        self.assertEqual(detect_scene_persona({"modelName": "o3-thinking"}), "academic")
        self.assertEqual(detect_scene_persona({"modelName": "deepseek-reasoner"}), "academic")
        self.assertEqual(detect_scene_persona({"modelName": "gemini-xhigh"}), "academic")
        self.assertEqual(detect_scene_persona({"totalTokens": 85_000}), "academic")
        self.assertEqual(detect_scene_persona({"durationMs": 50_000}), "academic")

        self.assertEqual(detect_scene_persona({"modelName": "gemini-2.5-flash"}), "turbo")
        self.assertEqual(detect_scene_persona({"modelName": "gpt-mini"}), "turbo")
        self.assertEqual(detect_scene_persona({}, keys_per_5s=14), "turbo")

        self.assertEqual(detect_scene_persona({}, local_hour=23), "night")
        self.assertEqual(detect_scene_persona({}, local_hour=3), "night")
        self.assertEqual(detect_scene_persona({}, idle_sec=30.0), "night")

        self.assertEqual(detect_scene_persona({"totalCostUsd": 0.20}), "comfort")
        self.assertEqual(
            detect_scene_persona({"durationMs": 130_000, "modelName": "gemini-pro"}, recent_complete_sec=10.0),
            "comfort",
        )
        self.assertEqual(
            detect_scene_persona({"durationMs": 130_000, "modelName": "gemini-pro"}, recent_complete_sec=30.0),
            "academic",
        )
        self.assertEqual(detect_scene_persona({"modelName": "gemini-lite", "totalTokens": 800}), "casual")

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.set_active_scene("academic")
        self.assertEqual(sim.step(0.016)["scene_mode"], "academic")
        sim.set_scene_override("comfort")
        self.assertEqual(sim.step(0.016)["scene_mode"], "comfort")
        sim.set_scene_override("auto")
        self.assertEqual(sim.step(0.016)["scene_mode"], "academic")

    def test_squeezed_edge_hysteresis_and_sim_state(self) -> None:
        avail = (0, 0, 1920, 1040)
        self.assertFalse(should_auto_squeeze((0, 0, 1920, 1040), avail, 324, enabled=True))
        self.assertFalse(should_auto_squeeze((0, 0, 800, 900), avail, 324, enabled=False))
        self.assertTrue(should_auto_squeeze((0, 0, 920, 900), avail, 324, enabled=True))
        # Narrow right-edge margin in [960, 1020) triggers squeeze
        self.assertTrue(should_auto_squeeze((0, 0, 980, 900), avail, 324, enabled=True))
        # Hysteresis holds in [960, 1020) when currently_squeezed=True, even flush right
        self.assertTrue(
            should_auto_squeeze((930, 0, 990, 900), avail, 324, enabled=True, currently_squeezed=True)
        )
        self.assertFalse(
            should_auto_squeeze((930, 0, 990, 900), avail, 324, enabled=True, currently_squeezed=False)
        )
        # Unsqueeze at >= 1020
        self.assertFalse(
            should_auto_squeeze((900, 0, 1020, 900), avail, 324, enabled=True, currently_squeezed=True)
        )

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.set_language("zh")
        sim.set_squeezed(True)
        f_sq = sim.step(0.05)
        self.assertTrue(f_sq["squeezed"])
        self.assertGreater(f_sq["squeeze_progress"], 0.0)
        self.assertEqual(f_sq["squeeze_quote"], SQUEEZE_QUOTES[0])

        for _ in range(25):
            f_sq = sim.step(0.04)
        self.assertGreater(f_sq["squeeze_progress"], 0.95)

        sim.set_squeezed(False)
        f_rel = sim.step(0.05)
        self.assertFalse(f_rel["squeezed"])
        self.assertIn("喵", f_rel["whisper_text"])

    def test_extended_keys_recent_typed_text_and_streak(self) -> None:
        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.set_language("zh")

        sequence = [
            "KeyH",
            "KeyE",
            "KeyL",
            "KeyL",
            "KeyO",
            "Space",
            "Digit3",
            "Slash",
            "KeyX",
            "Backspace",
        ]
        for code in sequence:
            sim.apply_extended_pressed_codes({code})
            sim.step(0.02)
            sim.apply_extended_pressed_codes(set())
            sim.step(0.02)

        f = sim.step(0.016)
        self.assertEqual(f["recent_typed_text"], "")

        # Privacy: even after 20+ presses, plaintext characters are never retained while streak still works.
        for i in range(20):
            code = f"Key{chr(ord('A') + (i % 26))}"
            sim.apply_extended_pressed_codes({code})
            sim.step(0.02)
            sim.apply_extended_pressed_codes(set())
            sim.step(0.02)

        f_cap = sim.step(0.016)
        self.assertEqual(f_cap["recent_typed_text"], "")
        self.assertIn("喵", f_cap["whisper_text"])
        self.assertGreaterEqual(sim.get_keys_per_5s(), 16)

        # Foreground allowlist blocks non-IDE processes and checks electron window title.
        from pet_core import is_allowed_key_poll_foreground
        self.assertTrue(is_allowed_key_poll_foreground(1, "Workspace", 100, own_pid=999, proc_name="Antigravity.exe"))
        self.assertTrue(is_allowed_key_poll_foreground(1, "main.py", 101, own_pid=999, proc_name="Code"))
        self.assertTrue(is_allowed_key_poll_foreground(1, "Editor - Antigravity", 102, own_pid=999, proc_name="electron"))
        self.assertFalse(is_allowed_key_poll_foreground(1, "Antigravity - Editor", 102, own_pid=999, proc_name="electron"))
        self.assertFalse(is_allowed_key_poll_foreground(1, "Slack", 103, own_pid=999, proc_name="electron"))
        self.assertFalse(is_allowed_key_poll_foreground(1, "1Password - Antigravity", 104, own_pid=999, proc_name="chrome"))
        self.assertFalse(is_allowed_key_poll_foreground(1, "Notepad", 105, own_pid=999, proc_name="notepad"))
        self.assertTrue(is_allowed_key_poll_foreground(0, "", 999, own_pid=999, proc_name=""))

    def test_v31_cursor_chase_and_dizzy_swirl(self) -> None:
        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.set_language("zh")

        # Fast swipe near cat triggers chase + claw swipe
        sim.feed_cursor_motion(40.0, 20.0, 0.02)
        for i in range(6):
            rx = 40.0 + (120.0 if i % 2 == 0 else -120.0)
            sim.feed_cursor_motion(rx, 35.0, 0.04)
            f = sim.step(0.04)
        self.assertTrue(f["chase_active"])
        self.assertGreaterEqual(f["claw_slash_progress"], 0.0)
        self.assertIn("喵", f["whisper_text"])

        # Rapid circling triggers dizzy spiral eyes
        sim2 = RigSimulation(manifest)
        for step_idx in range(30):
            ang = step_idx * (math.pi / 4.0)
            sim2.feed_cursor_motion(math.cos(ang) * 140.0, math.sin(ang) * 140.0, 0.04)
            f_d = sim2.step(0.04)
            if f_d["dizzy_active"]:
                break
        self.assertTrue(f_d["dizzy_active"])
        self.assertEqual(f_d["happy_mix"], 0.0)
        self.assertIn("💫", f_d["whisper_text"])

    def test_v31_error_bug_radar_and_paw_swat(self) -> None:
        self.assertTrue(is_error_task_event({"terminationReason": "TOOL_ERROR"}))
        self.assertTrue(is_error_task_event({"status": "failed"}))
        self.assertFalse(is_error_task_event({"terminationReason": "NO_TOOL_CALL"}))

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.set_language("zh")
        sim.trigger_bug_swat("TOOL_ERROR")
        f_spot = sim.step(0.05)
        self.assertEqual(f_spot["bug_phase"], "spot")
        self.assertIn("红虫", f_spot["whisper_text"])

        for _ in range(22):
            f_slap = sim.step(0.05)
        self.assertEqual(f_slap["bug_phase"], "slap")
        self.assertTrue(f_slap["right_down"])

        for _ in range(12):
            f_win = sim.step(0.05)
        self.assertEqual(f_win["bug_phase"], "victory")
        self.assertIn("Bug", f_win["whisper_text"])

        for _ in range(42):
            f_end = sim.step(0.05)
        self.assertEqual(f_end["bug_phase"], "none")

    def test_v31_goodnight_ritual_and_no_sunbeam(self) -> None:
        import pet_core as _pet_core
        self.assertFalse(hasattr(_pet_core, "should_trigger_sunbeam_nap"))
        menu_raw = (PLUGIN_ROOT / "media" / "menuSpec.json").read_text(encoding="utf-8")
        self.assertNotIn('"sunbeam"', menu_raw)

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.set_language("zh")
        self.assertFalse(hasattr(sim, "trigger_sunbeam_nap"))
        f_idle = sim.step(0.05)
        self.assertNotIn("sunbeam_active", f_idle)

        # Today's task summary + goodnight ritual
        import time as _time
        now_ms = round(_time.time() * 1000)
        summary = summarize_today_tasks(
            {
                "lastEvent": {"eventId": "e2", "completedAtMs": now_ms, "totalTokens": 50000, "totalCostUsd": 0.12},
                "history": [
                    {"eventId": "e1", "completedAtMs": now_ms, "totalTokens": 10000, "totalCostUsd": 0.03},
                    {"eventId": "e2", "completedAtMs": now_ms, "totalTokens": 50000, "totalCostUsd": 0.12},
                    {"eventId": "zero", "completedAtMs": now_ms, "totalTokens": 0, "totalCostUsd": 0.0},
                ],
            }
        )
        self.assertEqual(summary["task_count"], 2)
        self.assertEqual(summary["total_tokens"], 60000)
        self.assertAlmostEqual(summary["total_cost_usd"], 0.15, places=5)

        sim.start_goodnight_ritual(summary)
        f_rec = sim.step(0.05)
        self.assertEqual(f_rec["goodnight_phase"], "recap")
        self.assertEqual(f_rec["goodnight_alpha"], 1.0)
        self.assertIn("2 次任务", f_rec["whisper_text"])

        for _ in range(38):
            f_wave = sim.step(0.05)
        self.assertEqual(f_wave["goodnight_phase"], "lantern_wave")

        for _ in range(32):
            f_fade = sim.step(0.05)
        self.assertIn(f_fade["goodnight_phase"], ("fade_out", "done"))

        for _ in range(25):
            f_done = sim.step(0.05)
        self.assertEqual(f_done["goodnight_phase"], "done")
        self.assertTrue(f_done["goodnight_finished"])

    def test_typing_hand_hold_space_alternation_and_release(self) -> None:
        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)

        f_idle = sim.step(0.016)
        self.assertFalse(f_idle["left_down"])
        self.assertFalse(f_idle["right_down"])

        sim.apply_extended_pressed_codes({"KeyA"})
        f_key_a = sim.step(0.016)
        # On 180°-flipped starry-dress deck, KeyA sits on viewer-RIGHT (her anatomical left hand)
        self.assertFalse(f_key_a["left_down"])
        self.assertTrue(f_key_a["right_down"])

        sim.apply_extended_pressed_codes(set())
        for _ in range(5):
            f_rel_left = sim.step(0.05)
        self.assertFalse(f_rel_left["left_down"])
        self.assertFalse(f_rel_left["right_down"])

        sim.apply_extended_pressed_codes({"KeyL"})
        f_key_l = sim.step(0.016)
        # Standard touch-typing on 180°-flipped deck: J/K/L/H/Y/U/I/N/M/6/7/8 belong to character's RIGHT hand (viewer-LEFT)
        self.assertTrue(f_key_l["left_down"])
        self.assertFalse(f_key_l["right_down"])

        sim.apply_extended_pressed_codes({"KeyJ"})
        f_key_j = sim.step(0.016)
        self.assertTrue(f_key_j["left_down"])
        self.assertFalse(f_key_j["right_down"])

        sim.apply_extended_pressed_codes(set())
        for _ in range(5):
            sim.step(0.05)

        sim.apply_extended_pressed_codes({"KeyF"})
        f_key_f = sim.step(0.016)
        self.assertFalse(f_key_f["left_down"])
        self.assertTrue(f_key_f["right_down"])

        sim.apply_extended_pressed_codes(set())
        for _ in range(5):
            f_rel_right = sim.step(0.05)
        self.assertFalse(f_rel_right["left_down"])
        self.assertFalse(f_rel_right["right_down"])

        sim.apply_extended_pressed_codes({"Space"})
        f_space1 = sim.step(0.016)
        self.assertNotEqual(f_space1["left_down"], f_space1["right_down"])
        first_left, first_right = f_space1["left_down"], f_space1["right_down"]

        sim.apply_extended_pressed_codes(set())
        for _ in range(5):
            f_rel_space1 = sim.step(0.05)
        self.assertFalse(f_rel_space1["left_down"])
        self.assertFalse(f_rel_space1["right_down"])

        sim.apply_extended_pressed_codes({"Space"})
        f_space2 = sim.step(0.016)
        self.assertNotEqual(f_space2["left_down"], f_space2["right_down"])
        self.assertEqual(f_space2["left_down"], not first_left)
        self.assertEqual(f_space2["right_down"], not first_right)

    def test_tail_region_pet_and_cursor_pounce_keeps_hands_off_keyboard(self) -> None:
        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        self.assertIn("tailRegion", manifest)
        tr = manifest["tailRegion"]
        self.assertEqual(len(tr), 4)
        self.assertEqual(tr, [0.718, 0.416, 0.854, 0.667])
        self.assertIn("tail", manifest["sparkleAnchors"])

        sim = RigSimulation(manifest)
        sim.set_language("zh")
        sim.set_camera_preset("full", instant=True)

        # Tail center inside calibrated tailRegion (account for Lv.1 body_scale=0.80 around hip_anchor, and Lv.3 1:1) -> "tail"
        raw_tcx, raw_tcy = (tr[0] + tr[2]) * 512.0, (tr[1] + tr[3]) * 512.0
        bs = float(sim.milestone.get("body_scale", 1.0))
        hx, hy = sim.hip_anchor
        tx1, ty1 = sim.base_to_widget(hx + (raw_tcx - hx) * bs, hy + (raw_tcy - hy) * bs, 324.0, 248.0)
        self.assertEqual(sim.hit_test_region(tx1, ty1, 324.0, 248.0), "tail")
        # Overlap edge ~(798, 575) inside both tailRegion and chairRegion must prioritize "tail"
        ox, oy = sim.base_to_widget(798.0, 575.0, 324.0, 248.0)
        self.assertEqual(sim.hit_test_region(ox, oy, 324.0, 248.0), "tail")
        # Max adult stage tailRegion center (scaled by body_scale around hip_anchor) -> "tail"
        sim.set_milestone_stage(MILESTONE_STAGES[0])
        tx3, ty3 = sim.base_to_widget(hx + (raw_tcx - hx) * bs, hy + (raw_tcy - hy) * bs, 324.0, 248.0)
        self.assertEqual(sim.hit_test_region(tx3, ty3, 324.0, 248.0), "tail")

        sim.trigger_tail_pet()
        f_tail = sim.step(0.016)
        self.assertGreater(f_tail["happy_mix"], 0.05)
        self.assertLess(f_tail["happy_mix"], 0.95)
        self.assertTrue(f_tail["whisper_active"])
        self.assertIn("尾巴", f_tail["whisper_text"])
        self.assertIn("喵", f_tail["whisper_text"])
        for _ in range(18):
            f_tail_settled = sim.step(0.02)
        self.assertGreaterEqual(f_tail_settled["happy_mix"], 0.9)

        # Cursor pounce must chase without slapping the keyboard
        sim.trigger_cursor_pounce("left")
        f_pounce_l = sim.step(0.016)
        self.assertTrue(f_pounce_l["chase_active"])
        self.assertFalse(f_pounce_l["left_down"])
        self.assertFalse(f_pounce_l["right_down"])

        sim.trigger_cursor_pounce("right")
        f_pounce_r = sim.step(0.016)
        self.assertTrue(f_pounce_r["chase_active"])
        self.assertFalse(f_pounce_r["left_down"])
        self.assertFalse(f_pounce_r["right_down"])

    def test_v09_avatar_png_and_popup_circular_badge(self) -> None:
        import importlib.util
        from PIL import Image
        from PyQt6.QtWidgets import QApplication
        from quota_bubble_popup import QuotaBubblePopup

        has_cv2 = importlib.util.find_spec("cv2") is not None
        build_avatar = None
        if has_cv2:
            scripts_dir = PLUGIN_ROOT / "scripts"
            if str(scripts_dir) not in sys.path:
                sys.path.insert(0, str(scripts_dir))
            from build_avatar import build_avatar

        avatar_path = PLUGIN_ROOT / "media" / "gemini-cat-avatar.png"
        self.assertTrue(avatar_path.exists(), "media/gemini-cat-avatar.png must exist")
        with Image.open(avatar_path) as im:
            self.assertEqual(im.size, (256, 256))
            self.assertEqual(im.mode, "RGBA")
            for corner in ((0, 0), (255, 0), (0, 255), (255, 255)):
                self.assertEqual(im.getpixel(corner)[3], 0)
            self.assertEqual(im.getpixel((128, 128))[3], 255)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            if build_avatar is not None:
                fb_out = tmp_dir / "avatar-fallback.png"
                _, mode = build_avatar(
                    master_path=tmp_dir / "nonexistent.jpg",
                    out_path=fb_out,
                )
                self.assertEqual(mode, "atlas-fallback")
                with Image.open(fb_out) as fb_im:
                    self.assertEqual(fb_im.size, (256, 256))
                    self.assertEqual(fb_im.mode, "RGBA")
                    self.assertEqual(fb_im.getpixel((0, 0))[3], 0)
                    self.assertEqual(fb_im.getpixel((128, 128))[3], 255)

            app = QApplication.instance() or QApplication([])
            popup = QuotaBubblePopup(
                title="✦ Gemini 5h Quota Refreshed!",
                message="Avatar badge circular clip check",
                kind="normal",
                logo_path=str(avatar_path),
            )
            self.assertIsNotNone(popup._logo_pixmap)
            self.assertFalse(hasattr(popup, "_svg_renderer"))

            png_out = tmp_dir / "bubble-avatar-qa.png"
            popup.render_to_file(png_out)
            self.assertTrue(png_out.exists())
            with Image.open(png_out) as card_im:
                self.assertEqual(card_im.size, (792, 272))
                # Badge center in 2x DPR (card.left=10 + 16 + 24 = 50 -> 100px, center y=68 -> 136px)
                self.assertGreater(card_im.getpixel((100, 136))[3], 200)

            svg_logo = tmp_dir / "test-logo.svg"
            svg_logo.write_text(
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><circle cx="64" cy="64" r="56" fill="#F5F3FF"/></svg>',
                encoding="utf-8",
            )
            popup_svg = QuotaBubblePopup(
                title="SVG rejected",
                message="Zero SVG check",
                kind="bonus",
                logo_path=str(svg_logo),
            )
            self.assertFalse(hasattr(popup_svg, "_svg_renderer"))

    def test_v10_compact_perch_and_16_idle_micro_actions(self) -> None:
        self.assertNotIn("compact_perch", VALID_FRAMINGS)
        self.assertEqual(PetConfigStore.DEFAULTS["framing"], "full")
        with tempfile.TemporaryDirectory() as tmp:
            import json
            cfg_path = Path(tmp) / "legacy-perch.json"
            cfg_path.write_text(json.dumps({"framing": "compact_perch", "scale": 1.1, "scale_110_migrated": True}), encoding="utf-8")
            migrated_store = PetConfigStore(cfg_path)
            self.assertEqual(migrated_store.state["framing"], "full")
            # One-shot migration recovers configs poisoned to "half" by old entrance zoom_in
            half_path = Path(tmp) / "legacy-half.json"
            half_path.write_text(json.dumps({"framing": "half", "scale": 0.9, "scale_09_migrated": True}), encoding="utf-8")
            half_migrated = PetConfigStore(half_path)
            self.assertEqual(half_migrated.state["framing"], "full")
            self.assertTrue(half_migrated.state["framing_full_migrated"])
            half_migrated.update({"framing": "half"})
            self.assertEqual(PetConfigStore(half_path).state["framing"], "half")

        expected_ids = (
            "stretch_yawn",
            "ear_radar",
            "desk_doze",
            "sip_milk_tea",
            "groom_paw",
            "play_tail",
            "catch_star",
            "chin_rest",
            "look_around",
            "shift_posture",
            "count_stars",
            "peek_master",
            "wipe_keyboard",
            "warm_paws",
            "music_bob",
            "double_blink_daze",
        )
        self.assertEqual(len(IDLE_MICRO_ACTIONS), 16)
        for action_id in expected_ids:
            self.assertIn(action_id, IDLE_MICRO_ACTION_BY_ID)

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        for action_id in expected_ids:
            triggered = sim.trigger_idle_action(action_id)
            self.assertEqual(triggered, action_id)
            f = sim.step(0.04)
            self.assertEqual(f["idle_action"], action_id)
            self.assertTrue(f["whisper_active"])
            self.assertGreater(len(f["whisper_text"]), 0)

        self.assertEqual(IDLE_MICRO_ACTION_BY_ID["desk_doze"]["pose"]["arm_mode"], "desk_doze")
        self.assertIn("单手托腮", IDLE_MICRO_ACTION_BY_ID["chin_rest"]["whisper_zh"])

        def run_to_mid(aid: str, dur: float) -> dict:
            sim.trigger_idle_action(aid)
            fr = {}
            steps = max(1, int((dur * 0.5) / 0.04))
            for _ in range(steps):
                fr = sim.step(0.04)
            return fr

        f_chin = run_to_mid("chin_rest", 3.8)
        self.assertGreater(f_chin["idle_gesture_r"], 0.5)
        self.assertEqual(f_chin["idle_gesture_l"], 0.0)

        f_stretch = run_to_mid("stretch_yawn", 3.4)
        self.assertGreater(f_stretch["idle_gesture_l"], 0.5)
        self.assertGreater(f_stretch["idle_gesture_r"], 0.5)

        f_tea = run_to_mid("sip_milk_tea", 3.8)
        self.assertGreater(f_tea["idle_gesture_r"], 0.5)
        self.assertEqual(f_tea["idle_gesture_l"], 0.0)

        # peek_master is strictly sequential: head tilt first (p < 0.45), then wink + wink~~~ particle (p >= 0.45)
        sim.trigger_idle_action("peek_master", whisper=False)
        f_peek_tilt = {}
        f_peek_wink = {}
        saw_wink_particle = False
        for _ in range(60):
            fr_pm = sim.step(0.04)
            if 0.20 <= fr_pm["idle_action_progress"] <= 0.36:
                f_peek_tilt = fr_pm
            if 0.58 <= fr_pm["idle_action_progress"] <= 0.72:
                f_peek_wink = fr_pm
            if any(tp.get("kind") == "wink_text" and tp.get("text") == "wink~~~" for tp in fr_pm.get("transition_particles") or []):
                saw_wink_particle = True
        self.assertTrue(f_peek_tilt)
        self.assertEqual(f_peek_tilt["wink_r"], 0.0)
        self.assertGreater(abs(f_peek_tilt["head_rot_deg"]), 2.0)
        self.assertTrue(f_peek_wink)
        self.assertGreater(f_peek_wink["wink_r"], 0.5)
        self.assertGreater(f_peek_wink["idle_gesture_r"], 0.5)
        self.assertTrue(saw_wink_particle)

        sim.set_compact_perch(True)
        f_perch = sim.step(0.05)
        self.assertTrue(f_perch["compact_perch"])
        self.assertEqual(sim.camera_preset, "compact_perch")
        sim.set_compact_perch(False)
        f_unperch = sim.step(0.05)
        self.assertFalse(f_unperch["compact_perch"])

    def test_v10_asymmetric_blink_double_blink_fbm_and_lip_sync(self) -> None:
        # Multi-frequency fBm noise determinism & bounds
        vals = [fbm_noise(i * 0.37, seed=4.2, octaves=3) for i in range(25)]
        self.assertTrue(all(-1.0 <= v <= 1.0 for v in vals))
        self.assertGreater(max(vals) - min(vals), 0.15)
        self.assertEqual(fbm_noise(1.23, seed=4.2, octaves=3), fbm_noise(1.23, seed=4.2, octaves=3))

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.set_whisper("", 0.0)
        f_rest = sim.step(0.016)
        self.assertEqual(f_rest["mouth_viseme"], "closed")
        self.assertLess(f_rest["mouth_open_y"], 0.05)

        # Asymmetric blink: 55ms close / 32ms hold / 115ms open + double-blink
        sim.next_blink_at = 999.0
        sim.blink_start = sim.t
        sim._double_blink_pending_at = sim.t + 0.24
        f_close_mid = sim.step(0.025)  # t_el=0.025 (<0.055)
        self.assertGreater(f_close_mid["blink_mix"], 0.3)
        self.assertLess(f_close_mid["blink_mix"], 1.0)

        f_hold = sim.step(0.04)  # t_el=0.065 (inside [0.055, 0.087])
        self.assertEqual(f_hold["blink_mix"], 1.0)

        f_open_mid = sim.step(0.05)  # t_el=0.115 (inside [0.087, 0.202])
        self.assertGreater(f_open_mid["blink_mix"], 0.2)
        self.assertLess(f_open_mid["blink_mix"], 0.98)

        sim.step(0.05)
        f_after_first = sim.step(0.05)  # t_el=0.215 (>0.202)
        self.assertEqual(f_after_first["blink_mix"], 0.0)

        # Cross 0.24s mark -> pending double-blink fires (starts at 0.0 on trigger tick, opens on next tick)
        sim.step(0.05)
        f_double = sim.step(0.03)
        self.assertGreater(f_double["blink_mix"], 0.2)

        # Whisper bubble lip-sync activates mouth viseme & mouth_open_y
        sim.set_whisper("Hello world, meow!", 3.0, "happy")
        visemes_seen: set[str] = set()
        max_open = 0.0
        for _ in range(12):
            f_sp = sim.step(0.05)
            visemes_seen.add(f_sp["mouth_viseme"])
            max_open = max(max_open, f_sp["mouth_open_y"])
        self.assertGreater(max_open, 0.25)
        self.assertTrue(any(v in ("a", "i", "u", "o") for v in visemes_seen))

    def test_v10_tail_chain_drag_inertia_squash_3joint_arms_and_stride(self) -> None:
        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)

        # Walk stride cycle during walk_in
        sim.start_entrance()
        for _ in range(16):
            f_walk = sim.step(0.05)
        self.assertEqual(f_walk["entrance_phase"], "walk_in")
        self.assertGreater(abs(f_walk["hip_sway"]) + abs(f_walk["arm_swing"]), 0.1)
        expected_dist = 360.0 - f_walk["entrance_offset_x"]
        self.assertAlmostEqual(f_walk["walk_stride_phase"], (expected_dist / 48.0) * math.pi, places=2)
        self.assertGreater(f_walk["walk_stride_phase"], 0.0)
        sim.skip_entrance()

        # 5-node tail_chain & 3-joint arms
        sim.apply_extended_pressed_codes({"KeyA", "KeyL"})
        f_type = sim.step(0.03)
        self.assertEqual(len(f_type["tail_chain"]), 5)
        for node in f_type["tail_chain"]:
            self.assertEqual(len(node), 3)
        for arm_key in ("left_arm_pose", "right_arm_pose"):
            pose = f_type[arm_key]
            for j in ("shoulder_deg", "elbow_deg", "wrist_deg", "tap_depth"):
                self.assertIn(j, pose)
                self.assertIsInstance(pose[j], float)

        # 2D head-accel + drag velocity + release squash/stretch
        sim.set_target_gaze(0.95, -0.55)
        f_gaze = sim.step(0.04)
        self.assertIn("hair_physics", f_gaze)
        self.assertGreater(abs(f_gaze["hair_physics"]["back_x"]) + abs(f_gaze["hair_physics"]["ahoge_x"]), 0.01)

        sim.feed_drag_velocity(900.0, -700.0)
        f_drag = sim.step(0.02)
        self.assertNotEqual(f_drag["hair_physics"]["back_y"], 0.0)
        sim.trigger_drag_release()
        f_rel = sim.step(0.02)
        self.assertTrue(f_rel["squash_x"] != 1.0 or f_rel["squash_y"] != 1.0)

    def test_v10_artmesh_deformer_stage_renderer_and_moc3_adapter(self) -> None:
        from PyQt6.QtCore import QRectF, Qt
        from PyQt6.QtGui import QImage, QPainter
        from PyQt6.QtWidgets import QApplication

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.set_target_gaze(0.6, -0.3)
        frame = sim.step(0.03)

        deformer = ArtMeshDeformer(manifest)
        self.assertTrue(deformer.is_hybrid_v6)
        passes_full = deformer.build_render_passes(frame, compact_perch=False)
        back_names_full = [m[0] for m in passes_full["back_meshes"]]
        fg_names_full = [m[0] for m in passes_full["after_eyes_meshes"]]
        self.assertIn("chair_back", back_names_full)
        self.assertIn("keyboard_fg", fg_names_full)
        self.assertIn("idle_hand_L", fg_names_full)
        self.assertIn("idle_hand_R", fg_names_full)
        self.assertEqual(manifest.get("posePatchMode"), "hybrid-overlay")
        self.assertEqual(passes_full["eye_stencils"], [])

        passes_perch = deformer.build_render_passes(frame, compact_perch=True)
        back_names_perch = [m[0] for m in passes_perch["back_meshes"]]
        fg_names_perch = [m[0] for m in passes_perch["after_eyes_meshes"]]
        self.assertNotIn("chair_back", back_names_perch)
        self.assertNotIn("keyboard_fg", fg_names_perch)

        # Moc3ModelAdapter maps frame to valid Cubism 4 floats
        adapter = Moc3ModelAdapter(PLUGIN_ROOT)
        cubism = adapter.map_frame_to_cubism_params(frame)
        self.assertEqual(set(cubism.keys()), set(Moc3ModelAdapter.CUBISM_STANDARD_PARAM_IDS))
        for k, v in cubism.items():
            self.assertIsInstance(v, float, f"{k} must be float")
            self.assertFalse(math.isnan(v), f"{k} must not be NaN")

        # CharacterStageRenderer renders RGBA with transparent corners on both full & compact_perch
        app = QApplication.instance() or QApplication([])
        _ = app
        renderer = CharacterStageRenderer(plugin_root=PLUGIN_ROOT)
        atlas_path = PLUGIN_ROOT / "media" / "gemini-cat-atlas.webp"
        if not atlas_path.exists():
            atlas_path = PLUGIN_ROOT / "media" / "gemini-cat-atlas.png"
        renderer.set_atlas(atlas_path, manifest)

        try:
            for perch_flag in (False, True):
                img = QImage(324, 248, QImage.Format.Format_ARGB32_Premultiplied)
                img.fill(Qt.GlobalColor.transparent)
                p = QPainter(img)
                renderer.render_to_painter(p, QRectF(0, 0, 324, 248), frame, compact_perch=perch_flag)
                p.end()

                for cx, cy in ((0, 0), (323, 0), (0, 247), (323, 247)):
                    self.assertEqual(img.pixelColor(cx, cy).alpha(), 0, f"corner ({cx},{cy}) must be transparent")

                non_zero = 0
                for y in range(40, 220, 6):
                    for x in range(80, 244, 6):
                        if img.pixelColor(x, y).alpha() > 16:
                            non_zero += 1
                self.assertGreater(non_zero, 20, f"rendered frame (perch={perch_flag}) must contain visible pixels")
        finally:
            renderer.cleanup()

    def test_v10_desktop_modularity_and_imports(self) -> None:
        import pet_menu  # noqa: F401
        import pet_overlays  # noqa: F401

        pet_py = PLUGIN_ROOT / "desktop" / "gemini_cat_pet.py"
        line_count = len(pet_py.read_text(encoding="utf-8").splitlines())
        self.assertLess(line_count, 900, f"gemini_cat_pet.py should stay < 900 lines (got {line_count})")
        self.assertTrue((PLUGIN_ROOT / "desktop" / "pet_overlays.py").exists())
        self.assertTrue((PLUGIN_ROOT / "desktop" / "pet_menu.py").exists())
        self.assertTrue(hasattr(pet_overlays, "paint_hud_and_bubbles"))
        self.assertTrue(hasattr(pet_menu, "populate_pet_context_menu"))

    def test_v6_growth_form_skins_migration_and_resolution(self) -> None:
        import json

        self.assertEqual(VALID_SKINS, ("grown-adult",))
        self.assertEqual(PetConfigStore.DEFAULTS["skin"], "grown-adult")
        self.assertEqual(PetConfigStore.DEFAULTS["scale"], 0.9)
        for any_val in ("starry-modest", "starry-academy", "unknown-skin", "auto", "small-chibi", "grown-adult"):
            self.assertEqual(normalize_skin_id(any_val), "grown-adult")

        # Legacy skin & scale (including prior 1.10 migration) migrate to grown-adult + 0.9 + bottom-right (x=None, y=None)
        with tempfile.TemporaryDirectory() as tmp:
            for legacy_val in ("starry-modest", "starry-academy", "small-chibi"):
                cfg_path = Path(tmp) / f"state-{legacy_val}.json"
                cfg_path.write_text(json.dumps({"skin": legacy_val, "scale": 1.25, "scale_110_migrated": True, "x": 100, "y": 100}), encoding="utf-8")
                store = PetConfigStore(cfg_path)
                self.assertEqual(store.state["skin"], "grown-adult")
                self.assertEqual(store.state["scale"], 0.9)
                self.assertTrue(store.state.get("scale_09_migrated"))
                self.assertTrue(store.state.get("scale_110_migrated"))
                self.assertIsNone(store.state["x"])
                self.assertIsNone(store.state["y"])
                persisted = json.loads(cfg_path.read_text(encoding="utf-8"))
                self.assertEqual(persisted["skin"], "grown-adult")
                self.assertEqual(persisted["scale"], 0.9)

        # Always resolves to grown-adult even if chibi files exist
        atlas_no_mid, manifest_no_mid = resolve_skin_assets(PLUGIN_ROOT, "small-chibi", milestone_id=1)
        self.assertEqual(manifest_no_mid.name, "catRigManifest.js")
        self.assertEqual(atlas_no_mid.name, "gemini-cat-atlas.webp")
        for pref in ("auto", "small-chibi", "grown-adult"):
            for mid in (1, 2, 3, 4):
                self.assertEqual(resolve_effective_skin(PLUGIN_ROOT, pref, milestone_id=mid), "grown-adult")

    def test_v6_zero_fake_hands_backdrops_star_ring_peek_and_pose_clip(self) -> None:
        import copy
        from PyQt6.QtCore import QRectF
        from PyQt6.QtGui import QColor, QImage, QPainter
        from PyQt6.QtWidgets import QApplication
        import pet_overlays

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        self.assertTrue(is_hybrid_v6_manifest(manifest))

        sim = RigSimulation(manifest)
        sim.set_milestone_stage(resolve_milestone_stage(0, override_id=4))
        sim.apply_extended_pressed_codes({"KeyA"})
        frame = sim.step(0.03)
        self.assertFalse(frame["use_articulated_hands"])
        self.assertTrue(frame["is_hybrid_v6"])

        # Synthetic pose_* layers verify mouse-covering pose_left_tap emits in full & omits in compact_perch,
        # narrow JK-style pose_left_tap (xEnd < 800) is suppressed, and pose_cute_fists clips above deskCutY
        synth_manifest = copy.deepcopy(manifest)
        synth_manifest["materialProfile"] = {"paintedMouse": True}
        desk_cut_y = float((synth_manifest.get("geometry") or {}).get("deskCutY", 720.0))
        synth_manifest["layers"]["pose_left_tap"] = {"atlas": [0, 0, 120, 120], "orig": [600, 620, 260, 180]}
        synth_manifest["layers"]["pose_cute_fists"] = {"atlas": [0, 0, 120, 120], "orig": [340, 480, 320, 320]}
        synth_deformer = ArtMeshDeformer(synth_manifest)

        frame_tap = dict(frame)
        frame_tap["pose_weights"] = {"pose_left_tap": 0.95, "pose_cute_fists": 0.0}
        passes_tap_full = synth_deformer.build_render_passes(frame_tap, compact_perch=False)
        self.assertIn("pose_left_tap", [m[0] for m in passes_tap_full["after_eyes_meshes"]])
        passes_tap_perch = synth_deformer.build_render_passes(frame_tap, compact_perch=True)
        self.assertNotIn("pose_left_tap", [m[0] for m in passes_tap_perch["after_eyes_meshes"]])

        narrow_manifest = copy.deepcopy(synth_manifest)
        narrow_manifest["layers"]["pose_left_tap"] = {"atlas": [0, 0, 120, 120], "orig": [559, 620, 111, 180]}
        narrow_deformer = ArtMeshDeformer(narrow_manifest)
        passes_narrow = narrow_deformer.build_render_passes(frame_tap, compact_perch=False)
        self.assertNotIn("pose_left_tap", [m[0] for m in passes_narrow["after_eyes_meshes"]])

        frame_fists = dict(frame)
        self.assertAlmostEqual(float((frame_fists.get("milestone") or {}).get("body_scale", 0.0)), 1.0, places=4)
        self.assertAlmostEqual(float((frame_fists.get("milestone") or {}).get("head_scale", 0.0)), 1.0, places=4)
        frame_fists["cute_fists_mix"] = 1.0
        frame_fists["pose_weights"] = {"pose_cute_fists": 1.0}
        passes_fists_perch = synth_deformer.build_render_passes(frame_fists, compact_perch=True)
        all_perch_meshes = passes_fists_perch["back_meshes"] + passes_fists_perch["after_eyes_meshes"]
        for layer_name in ("tail", "torso_body", "pose_cute_fists"):
            matched = [m for m in all_perch_meshes if m[0] == layer_name]
            self.assertEqual(len(matched), 1, f"{layer_name} must be emitted in Lv.4 compact_perch")
            self.assertLessEqual(
                float(matched[0][1][:, 1].max()),
                desk_cut_y + 1e-4,
                f"Lv.4 compact_perch {layer_name} must have zero post-warp deskCutY overshoot",
            )

        # Render on dark #0e1120 & light #f4f6fb backdrops with Lv.4 Gemini star-ring glow and zero fake hand calls
        app = QApplication.instance() or QApplication([])
        _ = app
        atlas_path = PLUGIN_ROOT / "media" / "gemini-cat-atlas.webp"
        _, _, layer_pixmaps, _ = pet_overlays.build_layer_pixmaps_and_icon(atlas_path, manifest)

        renderer = CharacterStageRenderer(plugin_root=PLUGIN_ROOT)
        renderer.set_atlas(atlas_path, manifest)

        fake_hand_calls = 0
        orig_fns = (
            pet_overlays._paint_articulated_hand,
            pet_overlays._paint_cute_fists,
            pet_overlays._paint_extended_grasp_arm,
        )

        def _count_fake(*_args, **_kwargs) -> None:
            nonlocal fake_hand_calls
            fake_hand_calls += 1

        try:
            pet_overlays._paint_articulated_hand = _count_fake
            pet_overlays._paint_cute_fists = _count_fake
            pet_overlays._paint_extended_grasp_arm = _count_fake

            stage_rect = QRectF(0, 0, 324, 248)
            frame_lv4 = dict(frame)
            frame_lv4["milestone"] = resolve_milestone_stage(0, override_id=4)
            frame_lv4["cute_fists_mix"] = 0.8
            frame_lv4["reach_mix"] = 0.6
            frame_lv4["idle_action"] = "sip_milk_tea"
            frame_lv4["idle_gesture_r"] = 0.9

            for bg_hex in ("#0e1120", "#f4f6fb"):
                img = QImage(324, 248, QImage.Format.Format_ARGB32_Premultiplied)
                img.fill(QColor(bg_hex))
                p = QPainter(img)
                pet_overlays.paint_stage_backdrop_overlays(
                    p, stage_rect, frame_lv4, sim=sim, manifest=manifest,
                    layer_pixmaps=layer_pixmaps, scale_factor=1.0, compact_perch=False,
                )
                renderer.render_to_painter(p, stage_rect, frame_lv4, compact_perch=False)
                pet_overlays.paint_stage_foreground_overlays(
                    p, stage_rect, frame_lv4, sim=sim, manifest=manifest,
                    layer_pixmaps=layer_pixmaps, key_hud_mode="desk", show_key_bubbles=False,
                    scale_factor=1.0, compact_perch=False,
                )
                p.end()
                self.assertEqual(img.size().width(), 324)

            from unittest.mock import patch

            perch_tea_calls: list[str] = []
            with patch.object(pet_overlays, "_draw_comfort_milk_tea", side_effect=lambda *_a, **_kw: perch_tea_calls.append("milk_tea")):
                perch_img = QImage(220, 220, QImage.Format.Format_ARGB32_Premultiplied)
                perch_img.fill(QColor(0, 0, 0, 0))
                pp_perch = QPainter(perch_img)
                pet_overlays.paint_stage_foreground_overlays(
                    pp_perch,
                    QRectF(0, 0, 220, 220),
                    frame_lv4,
                    sim=sim,
                    manifest=manifest,
                    layer_pixmaps=layer_pixmaps,
                    key_hud_mode="none",
                    show_key_bubbles=False,
                    scale_factor=1.0,
                    compact_perch=True,
                )
                pp_perch.end()
            self.assertEqual(perch_tea_calls, [], "compact_perch must not draw floating milk_tea")

            # Explicit _draw_gemini_star_ring + squeezed peek render without paw blobs
            ring_img = QImage(324, 248, QImage.Format.Format_ARGB32_Premultiplied)
            bg_dark = QColor("#0e1120")
            ring_img.fill(bg_dark)
            rp = QPainter(ring_img)
            proj = pet_overlays._StageProj.from_stage(stage_rect, sim, manifest, layer_pixmaps, frame_lv4, 1.0)
            pet_overlays._draw_gemini_star_ring(rp, proj, float(frame_lv4["t"]))
            rp.end()
            ring_lit = sum(
                1 for y in range(0, 80, 2) for x in range(80, 244, 2) if ring_img.pixelColor(x, y) != bg_dark
            )
            self.assertGreater(ring_lit, 20)

            peek_img = QImage(180, 140, QImage.Format.Format_ARGB32_Premultiplied)
            peek_img.fill(QColor(0, 0, 0, 0))
            pp = QPainter(peek_img)
            pet_overlays.paint_squeezed_peek(
                pp, QRectF(0, 0, 180, 140), frame_lv4, sim=sim, layer_pixmaps=layer_pixmaps, scale_factor=1.0,
            )
            pp.end()
            peek_visible = sum(
                1 for y in range(60, 136, 4) for x in range(40, 140, 4) if peek_img.pixelColor(x, y).alpha() > 20
            )
            self.assertGreater(peek_visible, 15)
            self.assertEqual(fake_hand_calls, 0)
        finally:
            (
                pet_overlays._paint_articulated_hand,
                pet_overlays._paint_cute_fists,
                pet_overlays._paint_extended_grasp_arm,
            ) = orig_fns
            renderer.cleanup()

    def test_v11_phase3_safety_perf_and_ui_fixes(self) -> None:
        import json
        import time
        from unittest.mock import patch
        from PyQt6.QtCore import QPoint, QPointF, QRectF, Qt
        from PyQt6.QtGui import QColor, QImage, QPainter, QWheelEvent
        from PyQt6.QtWidgets import QApplication
        import pet_overlays
        from gemini_cat_pet import GeminiCatPetWindow
        from quota_bubble_popup import QuotaBubblePopup

        now_ts = time.time()
        summary = summarize_today_tasks(
            {
                "history": [
                    {"eventId": "dateless-1", "totalTokens": 9999, "totalCostUsd": 0.99},
                    {"eventId": "zero-ts", "completedAtMs": 0, "totalTokens": 8888, "totalCostUsd": 0.88},
                    {"eventId": "today-ok", "completedAtMs": now_ts * 1000.0, "totalTokens": 1200, "totalCostUsd": 0.12},
                ]
            },
            now_ts=now_ts,
        )
        self.assertEqual(summary["task_count"], 1)
        self.assertEqual(summary["total_tokens"], 1200)
        self.assertAlmostEqual(summary["total_cost_usd"], 0.12, places=4)

        self.assertEqual(physical_rect_to_logical((300, 150, 1200, 900), 1.5), (200, 100, 800, 600))

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            tricky_manifest = tmp_dir / "trickyManifest.js"
            tricky_manifest.write_text(
                'window.GeminiCatRigManifest = {\n  "note": "has }; in string",\n  "version": 6\n};\n',
                encoding="utf-8",
            )
            parsed = load_rig_manifest(tricky_manifest)
            self.assertEqual(parsed["note"], "has }; in string")

            target_json = tmp_dir / "state.json"
            self.assertTrue(write_json_atomic(target_json, {"ok": True}))
            self.assertEqual(list(tmp_dir.glob("*.tmp")), [])

            with patch.object(Path, "replace", side_effect=PermissionError("busy")):
                ok = write_json_atomic(target_json, {"ok": False}, retries=2)
            self.assertFalse(ok)
            self.assertEqual(json.loads(target_json.read_text(encoding="utf-8")), {"ok": True})
            self.assertEqual(list(tmp_dir.glob("*.tmp")), [])

            tracker = TypingStatsTracker(data_dir=tmp_dir, sidecar_url="http://127.0.0.1:9")
            for _ in range(8):
                tracker.record_key("KeyA")
            t0 = time.monotonic()
            with patch("urllib.request.urlopen", side_effect=lambda *_a, **_kw: time.sleep(0.3)):
                self.assertTrue(tracker.flush(force=False))
                self.assertLess(time.monotonic() - t0, 0.12, "non-forced flush must not block GUI thread")
            tracker.wait_pending_flush(timeout=1.5)
            tracker.record_key("KeyB")
            self.assertTrue(tracker.flush(force=True))
            stats = tracker.load_stats()
            self.assertEqual(stats["totalChars"], 9)

            app = QApplication.instance() or QApplication([])
            cfg_path = tmp_dir / "pet-config.json"
            cfg = PetConfigStore(cfg_path)
            cfg.update({"scale": 1.18, "x": 100, "y": 100})
            events_path = tmp_dir / "task-events.json"
            events_path.write_text("{corrupt", encoding="utf-8")

            with (
                patch.dict(os.environ, {"ANTIGRAVITY_APP_DATA_DIR": str(tmp_dir)}),
                self.assertLogs("gemini_cat.pet", level="WARNING") as init_logs,
            ):
                win = GeminiCatPetWindow(
                    config_store=cfg,
                    task_events_path=events_path,
                    enable_global_hooks=False,
                    skip_entrance=True,
                )
            self.assertTrue(any("Failed to load initial task event" in m for m in init_logs.output))
            try:
                self.assertGreaterEqual(GeminiCatPetWindow.BASE_SQUEEZE_H, 136)
                self.assertAlmostEqual(win.scale_factor, 1.18, places=2)
                w_before = win.width()
                win.set_scale(1.3)
                self.assertAlmostEqual(win.scale_factor, 1.3, places=2)
                self.assertAlmostEqual(cfg.load()["scale"], 1.3, places=2)
                self.assertGreater(win.width(), w_before)

                wheel_ev = QWheelEvent(
                    QPointF(20, 20),
                    QPointF(120, 120),
                    QPoint(0, 0),
                    QPoint(0, -120),
                    Qt.MouseButton.NoButton,
                    Qt.KeyboardModifier.NoModifier,
                    Qt.ScrollPhase.NoScrollPhase,
                    False,
                )
                win.wheelEvent(wheel_ev)
                self.assertLess(win.scale_factor, 1.3)

                m1 = win._build_context_menu()
                m2 = win._build_context_menu()
                self.assertIs(m1, m2, "_build_context_menu must reuse QMenu without leaking")

                win.show()
                self.assertTrue(win._anim_timer.isActive())
                win.hide()
                self.assertFalse(win._anim_timer.isActive())
                self.assertFalse(win._task_timer.isActive())
                win.show()
                self.assertTrue(win._anim_timer.isActive())

                with self.assertRaises(json.JSONDecodeError):
                    win._read_task_events_json(check_mtime=True)
                self.assertEqual(win._last_task_mtime, 0.0, "corrupt JSON must not advance _last_task_mtime")
                events_path.write_text(json.dumps({"lastEvent": None, "history": []}), encoding="utf-8")
                self.assertIsInstance(win._read_task_events_json(check_mtime=True), dict)
                self.assertGreater(win._last_task_mtime, 0.0)
            finally:
                win.close()
                win.deleteLater()

            # English HUD idle text, negative prop cache, and non-killing QuotaBubblePopup
            self.assertEqual(format_combo_label([]), "等待按键")
            hud_img = QImage(300, 160, QImage.Format.Format_ARGB32_Premultiplied)
            hud_img.fill(QColor(0, 0, 0, 0))
            hp = QPainter(hud_img)
            manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
            sim = RigSimulation(manifest)
            sim.set_language("en")
            frame_en = sim.step(0.016)
            pet_overlays.paint_desk_ticker_pill(hp, QRectF(0, 0, 290, 28), frame_en, sim=sim, locked=False, scale_factor=1.0)
            pet_overlays.paint_key_hud(hp, QRectF(0, 32, 290, 120), frame_en, sim=sim, locked=False, scale_factor=1.0, compact=True)
            hp.end()

            missing_key = "__nonexistent_prop_test__"
            pet_overlays._OPTIONAL_PROP_CACHE.pop(missing_key, None)
            self.assertIsNone(pet_overlays._load_optional_prop_pixmap(missing_key))
            self.assertIn(missing_key, pet_overlays._OPTIONAL_PROP_CACHE)

            quit_calls: list[int] = []
            with patch.object(QApplication, "quit", side_effect=lambda: quit_calls.append(1)):
                popup = QuotaBubblePopup(title="T", message="M", duration_sec=1.0, quit_on_close=False)
                self.assertFalse(popup.quit_on_close)
                popup._closing = True
                popup._close_elapsed_ms = 280
                popup._on_tick()
            self.assertEqual(quit_calls, [], "QuotaBubblePopup must not call QApplication.quit() when quit_on_close=False")
            _ = app

    def test_v6_no_sleeve_swap_middle_reach_and_contact_gated_key_anim(self) -> None:
        from pet_core import get_keycap_stage_pos, resolve_desk_keys
        import numpy as np

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        deformer = ArtMeshDeformer(manifest)
        quad = manifest["geometry"]["deskKbQuad"]

        # 1. Mouse tracking activates viewer-RIGHT arm + white mouse (pose_left_tap) while reach_mix stays 0
        sim = RigSimulation(manifest)
        sim.skip_entrance()
        sim.set_cursor_stage_target(800.0, 620.0)
        for _ in range(15):
            sim.feed_cursor_motion(160.0, 80.0, 0.02)
            f_hov = sim.step(0.02)
        self.assertEqual(f_hov["reach_mix"], 0.0)
        self.assertGreater(f_hov["mouse_grab_mix"], 0.5)
        sim.trigger_cursor_pounce("right", whisper=False)
        for _ in range(10):
            f_pnc = sim.step(0.02)
        self.assertEqual(f_pnc["reach_mix"], 0.0)
        _, poses = deformer._compute_v6_active_layers(
            f_pnc, deformer._layer_grids, hide_desk_chair=False, walking_in=False, compact_perch=False
        )
        # Unified standalone mouse mode (paintedMouse=False) suppresses pose_left_tap & uses idle_hand_R -> standalone mouse
        self.assertEqual([pn for pn, _ in poses if pn in ("pose_left_tap", "pose_right_tap")], [])
        smx, smy = deformer._standalone_mouse_target(f_pnc)
        self.assertTrue(752.0 <= smx <= 824.0 and 770.0 <= smy <= 842.0, f"Standalone mouse out of range: {(smx, smy)}")

        # 2. Direct 1:1 keycap landing within ergonomic bounds (zero tanh mismatch or torn shoulder)
        desk_keys = resolve_desk_keys(manifest)
        for code in ("KeyA", "KeyW", "KeyE", "KeyF", "KeyG", "Digit5", "Digit6", "KeyY", "KeyH", "KeyJ", "KeyK", "KeyL", "Space", "Enter", "Backspace", "Backquote", "Equal", "Escape"):
            s = RigSimulation(manifest)
            s.skip_entrance()
            s.apply_extended_pressed_codes({code})
            for _ in range(35):
                fk = s.step(0.02)
            side = "R" if fk["right_down"] else "L"
            raw_tr = (manifest.get("armKinematics") or {}).get(side, {}).get("tipRest")
            tip_rest = (
                (float(raw_tr[0]), float(raw_tr[1]))
                if isinstance(raw_tr, (list, tuple)) and len(raw_tr) >= 2
                else ((366.0, 789.0) if side == "L" else (620.0, 788.0))
            )
            raw_grid = deformer._layer_grids[f"idle_hand_{side}"][0]
            full_pts = np.vstack([raw_grid, np.array([tip_rest], dtype=np.float32)])
            def_full = deformer._deform_v6_sleeve(side, full_pts, fk, layer_name=f"idle_hand_{side}")
            def_tip = def_full[-1:]
            lp, rp = fk["left_arm_pose"], fk["right_arm_pose"]
            self.assertGreater(fk["key_press_anim"].get(code, 0.0), 0.9, f"{code} keycap must illuminate")
            kx, ky = get_keycap_stage_pos(quad, code, "right" if side == "R" else "left", desk_keys=desk_keys)
            exp_x = tip_rest[0] + max(-128.0 if side == "L" else -125.0, min(204.0 if side == "L" else 128.0, kx - tip_rest[0]))
            exp_y = tip_rest[1] + max(-14.0, min(74.0, ky - tip_rest[1]))
            err_px = ((float(def_tip[0, 0]) - exp_x) ** 2 + (float(def_tip[0, 1]) - exp_y) ** 2) ** 0.5
            self.assertLessEqual(err_px, 6.0, f"{code} fingertip error {err_px:.2f}px > 6px")
            # Shoulder top stays pinned cleanly relative to torso (zero tear on full mesh)
            top_mask = full_pts[:, 1] <= float(manifest["layers"][f"idle_hand_{side}"]["orig"][1]) + 1.0
            sh_pts = full_pts[top_mask]
            def_sh = def_full[top_mask]
            btx_e = float(fk.get("body_tx", 0.0)) * 0.65
            bty_e = float(fk.get("body_ty", 0.0)) * 0.70
            exp_sh = deformer._apply_body_scale_and_squash(sh_pts + np.array([[btx_e, bty_e]], dtype=np.float32), fk)
            sh_disp = float(np.max(np.hypot(def_sh[:, 0] - exp_sh[:, 0], def_sh[:, 1] - exp_sh[:, 1])))
            self.assertLessEqual(sh_disp, 1.0, f"{code} shoulder tore by {sh_disp:.2f}px relative to torso")
            self.assertLessEqual(float(lp["target_x"]) - 366.0, 210.0, f"{code} left arm out of bounds (right)")
            self.assertGreaterEqual(float(lp["target_x"]) - 366.0, -132.0, f"{code} left arm out of bounds (left)")
            self.assertLessEqual(abs(float(rp["target_x"]) - 620.0), 132.0, f"{code} right arm out of bounds")

        # 3. Quick 60ms tap on far key (KeyH): lights up promptly and stays smooth during rapid "hello world\n"
        qt = RigSimulation(manifest)
        qt.skip_entrance()
        qt.apply_extended_pressed_codes({"KeyH"})
        f1 = qt.step(0.02)
        self.assertGreater(f1["key_press_anim"].get("KeyH", 0.0), 0.5)
        qt.step(0.02)
        qt.step(0.02)
        qt.apply_extended_pressed_codes(set())
        for _ in range(4):
            qt.step(0.02)
        f8 = qt.step(0.02)
        # Standard touch-typing: KeyH (x=543.3) belongs to character's RIGHT hand (viewer-LEFT moving right from 366)
        self.assertGreater(f8["left_arm_pose"]["target_x"], 420.0)
        self.assertLessEqual(f8["left_arm_pose"]["target_x"], 550.0)
        self.assertGreater(f8["key_press_anim"].get("KeyH", 0.0), 0.5)

        seq_sim = RigSimulation(manifest)
        seq_sim.skip_entrance()
        prev_l = prev_r = None
        min_gap = 9999.0
        max_step = 0.0
        phrase = ["KeyH", "KeyE", "KeyL", "KeyL", "KeyO", "Space", "KeyW", "KeyO", "KeyR", "KeyL", "KeyD", "Enter"]
        for code in phrase:
            seq_sim.apply_extended_pressed_codes({code})
            for _ in range(3):
                fs = seq_sim.step(0.02)
                lx, ly = float(fs["left_arm_pose"]["target_x"]), float(fs["left_arm_pose"]["target_y"])
                rx, ry = float(fs["right_arm_pose"]["target_x"]), float(fs["right_arm_pose"]["target_y"])
                min_gap = min(min_gap, rx - lx)
                if prev_l is not None and prev_r is not None:
                    step_l = ((lx - prev_l[0]) ** 2 + (ly - prev_l[1]) ** 2) ** 0.5
                    step_r = ((rx - prev_r[0]) ** 2 + (ry - prev_r[1]) ** 2) ** 0.5
                    max_step = max(max_step, step_l, step_r)
                prev_l, prev_r = (lx, ly), (rx, ry)
            seq_sim.apply_extended_pressed_codes(set())
            seq_sim.step(0.02)
        self.assertGreaterEqual(min_gap, 40.0, f"Rapid typing min wrist gap collapsed: {min_gap:.1f}px")
        self.assertLess(max_step, 40.0, f"Rapid typing jumped too fast in 20ms frame: {max_step:.1f}px")

    def test_opt_in_owner_style_persona_md_and_no_row1_listener_pill(self) -> None:
        from PyQt6.QtCore import QRectF
        from PyQt6.QtGui import QColor, QImage, QPainter
        from PyQt6.QtWidgets import QApplication, QMenu
        import pet_menu
        import pet_overlays

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            os_store = OwnerStyleStore(data_dir=data_dir, sidecar_url="http://127.0.0.1:9")
            init_payload = os_store.fetch()
            self.assertFalse(init_payload["config"]["enabled"])
            self.assertFalse(init_payload["noticeRequired"])
            self.assertEqual(init_payload["tokenMode"], "off")
            self.assertEqual(PERSONA_SCENES[0], "headpat")

            md_text = (
                "# Test Persona\n\n"
                "## 专属猫娘互动人设与禁区\n"
                "- 禁区：不要复读刚才聊过的内容\n\n"
                "## 分场景专属台词池\n"
                "### headpat\n"
                "- 主人手写摸头台词喵\n"
                "- AI生成摸头台词 [AI]\n"
            )
            parsed = parse_persona_markdown(md_text)
            self.assertIn("主人手写摸头台词喵", parsed["customLines"]["headpat"])
            self.assertIn("AI生成摸头台词", parsed["aiLines"]["headpat"])
            os_store.persona_path().write_text(md_text, encoding="utf-8")

            manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
            sim = RigSimulation(manifest)
            # Off by default -> persona custom lines must stay inactive
            sim.set_owner_style_profile(os_store.fetch()["profile"])
            self.assertEqual(sim._pick_persona_line("headpat"), "")

            # Enabling activates .md lines; clear_traces removes [AI] but preserves manual line
            enabled_payload = os_store.update_config({"enabled": True, "noticeDismissed": True})
            self.assertTrue(enabled_payload["config"]["enabled"])
            sim.set_owner_style_profile(enabled_payload["profile"])
            self.assertIn(sim._pick_persona_line("headpat"), ("主人手写摸头台词喵", "AI生成摸头台词"))
            cleared_payload = os_store.clear_traces()
            self.assertIn("主人手写摸头台词喵", cleared_payload["profile"]["customLines"]["headpat"])
            self.assertNotIn("AI生成摸头台词", cleared_payload["profile"]["customLines"]["headpat"])

        # Top bar must NOT render 0T/AI listener pill (rect cleared empty)
        app = QApplication.instance() or QApplication([])
        img = QImage(320, 64, QImage.Format.Format_ARGB32_Premultiplied)
        img.fill(QColor(0, 0, 0, 0))
        painter = QPainter(img)
        lrect = QRectF(10, 10, 80, 20)
        pet_overlays.paint_agent_status_and_quota(
            painter,
            QRectF(0, 0, 320, 64),
            agent_state={"state": "thinking", "toolName": "read_file"},
            quota_snapshot={"gemini": {"5h": {"fraction": 0.72}, "weekly": {"fraction": 0.5}}},
            wpm=42,
            owner_style={"config": {"enabled": True}, "tokenMode": "local_zero_token"},
            out_listener_rect=lrect,
        )
        painter.end()
        self.assertTrue(lrect.isEmpty(), "out_listener_rect must be empty after removing Row 1 listener pill")

        class _DummyWin:
            framing = "full"
            key_hud_mode = "desk"
            locked = False
            bubble_visible = False
            show_key_bubbles = True
            show_key_heatmap = False
            mouse_tracking = True
            squeezed = False
            auto_squeeze = False
            follow_antigravity = False
            scale_factor = 0.9
            milestone_override = None
            language = "zh"
            scene_override = "auto"
            _latest_frame = {}
            _owner_style_payload = {"config": {"enabled": True, "aiDistillEnabled": False}, "personaTotalLines": 3}
            quit_requested = type("Sig", (), {"emit": lambda *_a: None})()
            def __init__(self, real_sim): self.sim = real_sim
            def isVisible(self): return True
            def is_owner_style_enabled(self): return True
            def __getattr__(self, _name): return lambda *a, **kw: None

        menu = QMenu()
        pet_menu.populate_pet_context_menu(menu, _DummyWin(sim))
        owner_act = next(a for a in menu.actions() if a.text() == "记忆与风格")
        sub_texts = [a.text() for a in owner_act.menu().actions()]
        self.assertTrue(any("已开启 · 本地学习（3 条）" in t for t in sub_texts), f"Unexpected sub_texts: {sub_texts}")
        self.assertTrue(any(".md" in t for t in sub_texts))
        _ = app

    def test_v11_focus_steal_fullscreen_multiscreen_polling_focus_mode_and_companion_ranks(self) -> None:
        from unittest.mock import patch
        from PyQt6.QtCore import Qt
        from PyQt6.QtWidgets import QApplication
        import gemini_cat_pet
        import pet_menu
        import pet_overlays_hud
        import pet_platform
        from pet_core import (
            COMPANION_RANKS,
            clamp_position_screens,
            compute_desktop_target_fps,
            compute_input_poll_interval_ms,
            is_fullscreen_app_active,
            resolve_companion_rank,
        )

        # 1) Non-focus-stealing window flags & attributes on GeminiCatPetWindow
        app = QApplication.instance() or QApplication([])
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.dict(os.environ, {"ANTIGRAVITY_APP_DATA_DIR": tmp}),
        ):
            cfg = PetConfigStore(Path(tmp) / "pet-state.json")
            win = gemini_cat_pet.GeminiCatPetWindow(
                config_store=cfg,
                task_events_path=Path(tmp) / "task-events.json",
                enable_global_hooks=False,
                skip_entrance=True,
            )
            try:
                self.assertTrue(bool(win.windowFlags() & Qt.WindowType.WindowDoesNotAcceptFocus))
                self.assertTrue(win.testAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating))
                self.assertTrue(win.auto_hide_fullscreen)
                self.assertFalse(win.focus_mode)

                win.set_focus_mode(True)
                self.assertTrue(win.focus_mode)
                self.assertTrue(cfg.state["focus_mode"])
                win.set_auto_hide_fullscreen(False)
                self.assertFalse(win.auto_hide_fullscreen)
                self.assertFalse(cfg.state["auto_hide_fullscreen"])

                # Context menu exposes focusMode & autoHideFullscreen
                menu = win._build_context_menu()
                root_texts = [a.text() for a in menu.actions()]
                self.assertTrue(any("专注模式" in t or "Focus Mode" in t for t in root_texts), root_texts)
            finally:
                win.close()

        # 2) Fullscreen detection (QUNS states + borderless monitor coverage + ignoring shell/own window)
        with patch.object(pet_platform, "query_user_notification_state", return_value=3):
            self.assertTrue(is_fullscreen_app_active(999, (0, 0, 1920, 1080), own_hwnd=111, own_pid=10, fg_pid=20))
        with patch.object(pet_platform, "query_user_notification_state", return_value=5):
            # Own window or own PID is never treated as fullscreen
            self.assertFalse(is_fullscreen_app_active(111, (0, 0, 1920, 1080), own_hwnd=111, own_pid=10, fg_pid=20))
            self.assertFalse(is_fullscreen_app_active(999, (0, 0, 1920, 1080), own_hwnd=111, own_pid=10, fg_pid=10))
            # Borderless app covering entire monitor -> True
            with (
                patch.object(pet_platform, "get_window_class_name", return_value="UnrealWindow"),
                patch.object(pet_platform, "get_monitor_rect_for_window", return_value=(0, 0, 1920, 1080)),
            ):
                self.assertTrue(is_fullscreen_app_active(999, (0, 0, 1920, 1080), own_hwnd=111, own_pid=10, fg_pid=20))
            # Desktop shell windows (Progman / WorkerW) covering full monitor -> False
            with (
                patch.object(pet_platform, "get_window_class_name", return_value="WorkerW"),
                patch.object(pet_platform, "get_monitor_rect_for_window", return_value=(0, 0, 1920, 1080)),
            ):
                self.assertFalse(is_fullscreen_app_active(999, (0, 0, 1920, 1080), own_hwnd=111, own_pid=10, fg_pid=20))

        # 3) Multi-monitor drag clamping preserves secondary monitor coordinates
        screens = [(-1920, 0, 1920, 1040), (0, 0, 1920, 1040)]
        self.assertEqual(clamp_position_screens(-1400, 300, 220, 260, screens), (-1400, 300))
        self.assertEqual(clamp_position_screens(-2500, 300, 220, 260, screens), (-1920, 300))
        self.assertEqual(clamp_position_screens(2500, 300, 220, 260, screens), (1700, 300))

        # 4) Low-power adaptive input polling & Focus Mode FPS + whisper suppression
        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.skip_entrance()
        sim.t = 20.0
        sim.last_activity_at = 0.0
        sim.last_typing_at = -10.0

        self.assertEqual(compute_input_poll_interval_ms(sim, visible=False, hidden_by_fullscreen=True), 300)
        self.assertEqual(compute_input_poll_interval_ms(sim, visible=True, focus_mode=True), 120)
        self.assertEqual(compute_input_poll_interval_ms(sim, visible=True, dragging=True), 20)
        self.assertEqual(compute_input_poll_interval_ms(sim, visible=True, focus_mode=False), 60)

        self.assertLessEqual(compute_desktop_target_fps(sim, visible=True, focus_mode=True), 8)
        self.assertEqual(compute_desktop_target_fps(sim, visible=True, focus_mode=True, dragging=True), 60)

        sim.set_focus_mode(True)
        sim.set_whisper("Ambient whisper should be suppressed", 3.0)
        self.assertEqual(sim.whisper_text, "")
        sim.set_whisper("Forced confirmation toast", 3.0, force=True)
        self.assertEqual(sim.whisper_text, "Forced confirmation toast")

        # 5) Zero-penalty positive companion ranks & TypingStatsPopup rendering
        self.assertEqual(len(COMPANION_RANKS), 5)
        r1 = resolve_companion_rank(0, 0)
        self.assertEqual(r1["rank"], 1)
        self.assertEqual(r1["progress"], 0.0)
        r2 = resolve_companion_rank(100_000, 1250)  # 100k + 1250*40 = 150k -> Lv.2
        self.assertEqual(r2["rank"], 2)
        r5 = resolve_companion_rank(9_000_000, 5000)
        self.assertEqual(r5["rank"], 5)
        self.assertTrue(r5["is_max"])
        self.assertEqual(r5["progress"], 1.0)

        with tempfile.TemporaryDirectory() as tmp:
            tracker = TypingStatsTracker(data_dir=Path(tmp))
            popup = pet_overlays_hud.TypingStatsPopup(tracker, language="zh")
            try:
                popup.refresh_stats("zh", lifetime_tokens=700_000)
                self.assertIn("Lv.3", popup._summary_lbl.text())
                self.assertIn("零衰减", popup._summary_lbl.text())
            finally:
                popup.close()
        _ = (app, pet_menu)

    def test_v12_actions_wardrobe_and_roam_walker(self) -> None:
        from PyQt6.QtCore import Qt
        from PyQt6.QtWidgets import QApplication, QMenu
        from pet_core import (
            ACTION_FRAME_FOR_EVENT,
            ACTION_FRAME_FOR_IDLE_ACTION,
            load_outfit_manifest,
            normalize_outfit_id,
        )
        from pet_roam_window import RoamWalkerWindow
        from pet_wardrobe import WardrobeGalleryAction, _OutfitPortraitCard

        self.assertEqual(normalize_outfit_id("starry-jk"), "starry-jk")
        self.assertEqual(normalize_outfit_id("../bad"), "starry-dress")

        # All mapped starry-dress seated action frames must exist on disk (0 pending exemptions!)
        action_dir = PLUGIN_ROOT / "media" / "actions" / "starry-dress"
        for key in set(ACTION_FRAME_FOR_IDLE_ACTION.values()) | set(ACTION_FRAME_FOR_EVENT.values()):
            self.assertTrue((action_dir / f"{key}.webp").exists(), f"Missing {key}.webp")
        # Shipped #34/#42 roam & prop assets must all exist on disk (no longer exempted)
        for shipped in (
            action_dir / "roam_crawl_back-a.webp",
            action_dir / "roam_crawl_back-b.webp",
            action_dir / "roam_turn_hold.webp",
            PLUGIN_ROOT / "media" / "prop-stray-star.webp",
        ):
            self.assertTrue(shipped.exists(), f"Missing shipped asset {shipped}")
        # Verify back-facing crawl alternates roam_crawl_back-a <-> roam_crawl_back-b cleanly
        app = QApplication.instance() or QApplication([])
        rw_check = RoamWalkerWindow(plugin_root=PLUGIN_ROOT)
        try:
            self.assertEqual(rw_check._resolve_crawl_frame_key("starry-dress", 0.0), "roam_crawl_back-a")
            self.assertEqual(rw_check._resolve_crawl_frame_key("starry-dress", 3.2), "roam_crawl_back-b")
            self.assertTrue(rw_check.start_composer_crawl(start_pt=(400, 100), dest_pt=(400, 400), word="star", outfit="starry-dress"))
            rw_check._apply_elapsed(rw_check._plan["t1"] + 0.1)
            self.assertEqual(rw_check.phase, "return_turn_hold")
            self.assertEqual(rw_check._active_frame_key, "roam_turn_hold")
            rw_check.cancel_and_return(immediate=True)
        finally:
            rw_check.close()

        oman = load_outfit_manifest(PLUGIN_ROOT)
        by_id = {o["id"]: o for o in oman["outfits"]}
        self.assertIn("starry-dress", by_id)
        self.assertIn("starry-jk", by_id)
        self.assertTrue((PLUGIN_ROOT / "media" / by_id["starry-dress"]["portraitUrl"]).exists())
        self.assertTrue((PLUGIN_ROOT / "media" / by_id["starry-jk"]["portraitUrl"]).exists())

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.skip_entrance()
        sim.trigger_event_pose("headpat", 2.0)
        self.assertEqual(sim.event_pose_key, "pose_groom_paw")
        frame = {}
        for _ in range(18):
            frame = sim.step(0.05)
        self.assertTrue(frame["action_pose_key"])
        self.assertGreater(frame["action_pose_mix"], 0.3)
        # Verify _has_action_sprite honors active outfit_id (starry-jk has no Batch-4 poses yet)
        sim.set_outfit_id("starry-dress")
        self.assertTrue(sim._has_action_sprite("pose_peek_tilt"))
        self.assertTrue(sim._has_action_sprite("pose_peek_wink"))
        self.assertTrue(sim._has_action_sprite("pose_ear_radar"))
        self.assertTrue(sim._has_action_sprite("pose_count_stars"))
        self.assertTrue(sim._has_action_sprite("pose_double_blink"))
        sim.set_outfit_id("starry-jk")
        self.assertFalse(sim._has_action_sprite("pose_peek_tilt"))
        self.assertFalse(sim._has_action_sprite("pose_double_blink"))
        sim.set_outfit_id("starry-dress")

        sim.set_roaming_away(True)
        self.assertTrue(sim.step(0.016)["roaming_away"])
        sim.trigger_idle_action("tea_sip")
        self.assertEqual(sim.idle_action, "none")
        sim.set_roaming_away(False)

        walker = RoamWalkerWindow(plugin_root=PLUGIN_ROOT)
        try:
            flags = walker.windowFlags()
            self.assertTrue(bool(flags & Qt.WindowType.WindowDoesNotAcceptFocus))
            self.assertTrue(bool(flags & Qt.WindowType.WindowTransparentForInput))
            # No cross-outfit fallback: starry-jk loads its own roam_walk-a and returns None for missing keys
            jk_pm, _, _ = walker._load_frame("starry-jk", "roam_walk-a")
            self.assertIsNotNone(jk_pm)
            jk_missing, _, _ = walker._load_frame("starry-jk", "roam_nonexistent_probe")
            self.assertIsNone(jk_missing)
            # And unknown/missing seated pose must not borrow another outfit's frame
            jk_unbuilt_pose, _, _ = walker._load_frame("starry-jk", "pose_nonexistent_probe")
            self.assertIsNone(jk_unbuilt_pose)
            walker.set_snapshot(outfit="starry-dress", frame_key="roam_stretch", phase="arrive_action", bubble_text="伸懒腰~")
            self.assertEqual(walker.phase, "arrive_action")
        finally:
            walker.close()

        menu = QMenu()
        try:
            picked: list[str] = []
            act = WardrobeGalleryAction(menu, plugin_root=PLUGIN_ROOT, current_outfit="starry-dress", lang="zh", on_select=picked.append)
            menu.addAction(act)
            cards = act.defaultWidget().findChildren(_OutfitPortraitCard)
            self.assertEqual(len(cards), 2)
            for c in cards:
                self.assertIsNotNone(c._pixmap, f"Missing portrait pixmap for {c.outfit_id}")
        finally:
            menu.close()
        _ = app

    def test_owner_machine_gate_and_cross_runtime_parity(self) -> None:
        import os
        import re
        from unittest import mock
        import pet_owner_machine as pom

        mjs_path = PLUGIN_ROOT / "sidecar" / "ownerMachine.mjs"
        mjs_text = mjs_text_raw = mjs_path.read_text(encoding="utf-8")
        salt_m = re.search(r"OWNER_MACHINE_SALT\s*=\s*'([^']+)'", mjs_text)
        hash_m = re.search(r"OWNER_MACHINE_HASH\s*=\s*'([^']+)'", mjs_text)
        self.assertIsNotNone(salt_m)
        self.assertIsNotNone(hash_m)
        self.assertEqual(pom.OWNER_MACHINE_SALT, salt_m.group(1))
        self.assertEqual(pom.OWNER_MACHINE_HASH, hash_m.group(1))

        # Matching mock tuple against patched digest -> True
        fake_digest = pom.compute_owner_fingerprint(
            platform="win32",
            machine_guid="00000000-1111-2222-3333-444444444444",
            hostname="Sample-PC",
            username="SampleUser",
        )
        self.assertTrue(fake_digest)
        with mock.patch.object(pom, "OWNER_MACHINE_HASH", fake_digest):
            self.assertTrue(pom.is_owner_machine(
                platform="win32",
                read_machine_guid=lambda: "00000000-1111-2222-3333-444444444444",
                hostname="sample-pc",
                username="SAMPLEUSER",
            ))
            # Wrong guid / host / user -> False
            self.assertFalse(pom.is_owner_machine(
                platform="win32",
                read_machine_guid=lambda: "99999999-1111-2222-3333-444444444444",
                hostname="sample-pc",
                username="sampleuser",
            ))
            self.assertFalse(pom.is_owner_machine(
                platform="win32",
                read_machine_guid=lambda: "00000000-1111-2222-3333-444444444444",
                hostname="other-pc",
                username="sampleuser",
            ))
            self.assertFalse(pom.is_owner_machine(
                platform="win32",
                read_machine_guid=lambda: "00000000-1111-2222-3333-444444444444",
                hostname="sample-pc",
                username="other-user",
            ))
            # Empty fields / thrown exception / non-Windows -> False
            self.assertFalse(pom.is_owner_machine(
                platform="win32",
                read_machine_guid=lambda: "",
                hostname="sample-pc",
                username="sampleuser",
            ))
            def _boom() -> str:
                raise OSError("registry denied")
            self.assertFalse(pom.is_owner_machine(
                platform="win32",
                read_machine_guid=_boom,
                hostname="sample-pc",
                username="sampleuser",
            ))
            self.assertFalse(pom.is_owner_machine(
                platform="darwin",
                read_machine_guid=lambda: "00000000-1111-2222-3333-444444444444",
                hostname="sample-pc",
                username="sampleuser",
            ))
            # Env bypass vars must never unlock
            with mock.patch.dict(os.environ, {"GCP_DEBUG": "1", "GCP_OWNER_DEBUG": "1"}):
                self.assertFalse(pom.is_owner_machine(
                    platform="win32",
                    read_machine_guid=lambda: "wrong-guid",
                    hostname="sample-pc",
                    username="sampleuser",
                ))

        # Zero plaintext owner identifier literals in source or this test file
        live_guid = pom.read_windows_machine_guid()
        live_host = __import__("socket").gethostname().strip().lower()
        live_user = os.environ.get("USERNAME", "").strip().lower()
        py_src = (PLUGIN_ROOT / "desktop" / "pet_owner_machine.py").read_text(encoding="utf-8").lower()
        test_src = Path(__file__).read_text(encoding="utf-8").lower()
        for secret in (live_guid.lower(), live_host, live_user):
            if secret and len(secret) >= 3:
                self.assertNotIn(secret, py_src)
                self.assertNotIn(secret, test_src)
                self.assertNotIn(secret, mjs_text_raw.lower())

    def test_debug_inspector_owner_gate_and_controls(self) -> None:
        from PyQt6.QtWidgets import QApplication, QMenu
        import pet_menu
        from pet_debug_inspector import DebugInspectorPopup, toggle_debug_inspector_for

        app = QApplication.instance() or QApplication([])
        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.skip_entrance()

        class _StubWin:
            def __init__(self, is_owner: bool) -> None:
                self.is_owner_machine = is_owner
                self.sim = sim
                self.outfit = "starry-dress"
                self.language = "zh"
                self.locked = False
                self.focus_mode = False
                self.bubble_visible = False
                self.framing = "half"
                self.scale_factor = 0.9
                self.key_hud_mode = "desk"
                self.show_key_bubbles = True
                self.show_key_heatmap = False
                self.mouse_tracking = True
                self.squeezed = False
                self.auto_squeeze = True
                self.auto_idle_roam = True
                self.scene_override = "auto"
                self.follow_antigravity = True
                self.auto_hide_fullscreen = True
                self._latest_frame = sim.step(0.016)
                self._owner_style_payload = {}
                self._debug_popup = None
                self.quit_requested = type("_Sig", (), {"emit": lambda _s: None})()

            def __getattr__(self, _name: str):
                return lambda *a, **k: None

            def is_owner_style_enabled(self) -> bool:
                return False

            def isVisible(self) -> bool:
                return True

            def _place_side_popup(self, pop, _w, _h) -> None:
                pop.show()

        def _collect_menu_texts(m: QMenu) -> list[str]:
            out: list[str] = []
            for act in m.actions():
                if act.text():
                    out.append(act.text())
                if act.menu() is not None:
                    out.extend(_collect_menu_texts(act.menu()))
            return out

        # Non-owner: menu entry hidden, toggle returns None, constructor raises
        non_owner = _StubWin(False)
        m_non = QMenu()
        try:
            pet_menu.populate_pet_context_menu(m_non, non_owner)
            texts = _collect_menu_texts(m_non)
            self.assertFalse(any("调试台" in t or "Debug Inspector" in t for t in texts))
        finally:
            m_non.close()
        self.assertIsNone(toggle_debug_inspector_for(non_owner))
        with self.assertRaises(PermissionError):
            DebugInspectorPopup(non_owner, owner_verified=True)
        with self.assertRaises(PermissionError):
            DebugInspectorPopup(non_owner, owner_verified=False)

        # Owner: menu entry present, popup lists all actions & runs lab controls
        owner = _StubWin(True)
        m_own = QMenu()
        try:
            pet_menu.populate_pet_context_menu(m_own, owner)
            texts = _collect_menu_texts(m_own)
            self.assertTrue(any("调试台" in t or "Debug Inspector" in t for t in texts))
        finally:
            m_own.close()
        pop = toggle_debug_inspector_for(owner)
        self.assertIsNotNone(pop)
        try:
            ids = set(pop.list_action_ids())
            for req in (
                "idle",
                "rig:pose_left_tap",
                "rig:pose_right_tap",
                "rig:pose_cute_fists",
                "pose_stretch_yawn",
                "pose_desk_doze",
                "pose_sip_tea",
                "pose_chin_rest",
                "pose_wave_hi",
                "pose_groom_paw",
                "pose_warm_paws",
                "pose_tail_play",
                "roam:roam_wave",
                "roam:roam_pickup",
                "idle:wipe_keyboard",
                "event:part_ahoge",
                "expr:happy",
                "scene:academic",
                "outfit:starry-jk",
            ):
                self.assertIn(req, ids)
            pop.set_pair("pose_sip_tea", "pose_wave_hi")
            pop.play_pair()
            self.assertEqual(sim._active_action_pose_key, "pose_sip_tea")
            pop.swap_pair()
            self.assertEqual(pop._combo_a.currentData(), "pose_wave_hi")
            self.assertEqual(pop._combo_b.currentData(), "pose_sip_tea")
            pop.set_slow_mo(0.25)
            self.assertEqual(sim.debug_time_scale, 0.25)
            # Rebuilding rows must immediately hide & detach old row widgets (zero overlap at (0,0))
            from PyQt6.QtCore import Qt as _Qt
            from PyQt6.QtWidgets import QWidget as _QWidget
            pop.refresh_catalog(force=True)
            direct_rows = pop._list_host.findChildren(_QWidget, options=_Qt.FindChildOption.FindDirectChildrenOnly)
            self.assertEqual(len(direct_rows), len(pop.list_action_ids()))
            pop.reset_to_auto()
            self.assertEqual(sim.debug_time_scale, 1.0)
            self.assertFalse(sim.debug_preview_active)
        finally:
            pop.close()
        _ = app

    def test_zero_double_exposure_four_beat_transitions_and_manifest_parity(self) -> None:
        from PyQt6.QtWidgets import QApplication
        from pet_core import ALL_ROAM_ACTION_SPECS, ROAM_ACTION_SPECS
        from pet_mesh_renderer import CharacterStageRenderer
        from pet_roam_window import RoamWalkerWindow

        app = QApplication.instance() or QApplication([])
        _ = app

        # roam_wave present in stroll pool + all 11 canonical roam actions (incl. A8 crawl-back & turn-hold)
        stroll_ids = {s["id"] for s in ROAM_ACTION_SPECS}
        all_ids = {s["id"] for s in ALL_ROAM_ACTION_SPECS}
        self.assertIn("roam_wave", stroll_ids)
        self.assertIn("roam_pickup", all_ids)
        self.assertIn("roam_crawl_back-a", all_ids)
        self.assertIn("roam_crawl_back-b", all_ids)
        self.assertIn("roam_turn_hold", all_ids)
        self.assertEqual(len(all_ids), 11)

        # Manifest-driven drawScale (no hardcoded 1.06)
        renderer = CharacterStageRenderer(None, plugin_root=PLUGIN_ROOT)
        renderer.set_outfit("starry-dress")
        self.assertEqual(renderer._get_seated_action_meta("pose_stretch_yawn").get("drawScale"), 1.06)
        walker = RoamWalkerWindow(plugin_root=PLUGIN_ROOT)
        try:
            self.assertEqual(walker._frame_draw_scale("starry-dress", "roam_pickup"), 0.74)
            self.assertEqual(walker._frame_draw_scale("starry-jk", "roam_pickup"), 0.8)
            self.assertEqual(walker._frame_draw_scale("starry-dress", "roam_nonexistent"), 1.0)
        finally:
            walker.close()

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        deformer = ArtMeshDeformer(manifest)

        # 1. desk -> pose: strictly binary action_pose_mix, 4-beat phases
        sim = RigSimulation(manifest)
        sim.skip_entrance()
        sim.trigger_event_pose("headpat", 2.0)
        phases_seen: set[str] = set()
        for _ in range(30):
            fr = sim.step(0.02)
            self.assertIn(fr["action_pose_mix"], (0.0, 1.0))
            phases_seen.add(fr["transition_telemetry"]["phase"])
        self.assertIn("anticipation", phases_seen)
        self.assertIn("overshoot", phases_seen)
        self.assertEqual(fr["action_pose_key"], "pose_groom_paw")
        self.assertEqual(fr["action_pose_mix"], 1.0)

        # 2. pose A -> pose B: never flashes through desk rig (mix stays 1.0 throughout)
        sim.start_debug_transition("pose_sip_tea", "pose_wave_hi", 120)
        seen_keys: list[str | None] = []
        seen_kinds: set[str] = set()
        for _ in range(35):
            fr = sim.step(0.02)
            self.assertEqual(fr["action_pose_mix"], 1.0)
            seen_keys.append(fr["action_pose_key"])
            seen_kinds.add(fr["transition_telemetry"]["kind"])
        self.assertIn("pose_sip_tea", seen_keys)
        self.assertIn("pose_wave_hi", seen_keys)
        self.assertNotIn(None, seen_keys)
        self.assertIn("pose_to_pose", seen_kinds)

        # 3. torso <-> cute_fists: mutually exclusive binary swap
        self.assertEqual(deformer.resolve_v6_hybrid_alphas(manifest, [("pose_cute_fists", 0.4)]), (1.0, 1.0, 1.0))
        self.assertEqual(deformer.resolve_v6_hybrid_alphas(manifest, [("pose_cute_fists", 0.6)]), (0.0, 0.0, 0.0))
        sim_cf = RigSimulation(manifest)
        sim_cf.skip_entrance()
        sim_cf.trigger_cute_fist_pose(1.5)
        for _ in range(25):
            fr_cf = sim_cf.step(0.02)
            self.assertIn(fr_cf["cute_fists_mix"], (0.0, 1.0))

        # 4. expr A -> expr B: single-winner base expression under blink mask
        avail = {"expr_happy_purr", "expr_sleepy", "expr_focus", "expr_blink"}
        exprs, _ = deformer._compute_v6_active_layers(
            {"expr_weights": {"expr_happy_purr": 0.8, "expr_sleepy": 0.6, "expr_blink": 0.0}},
            avail,
            hide_desk_chair=False,
            walking_in=False,
            compact_perch=False,
        )
        base_exprs = [e for e in exprs if e[0] != "expr_blink"]
        self.assertEqual(base_exprs, [("expr_happy_purr", 1.0)])
        sim_ex = RigSimulation(manifest)
        sim_ex.skip_entrance()
        sim_ex.set_expression("happy", 4.0)
        max_blink = 0.0
        for _ in range(15):
            fr_ex = sim_ex.step(0.02)
            active_base = [k for k, v in fr_ex["expr_weights"].items() if k != "expr_blink" and v > 0.0]
            self.assertLessEqual(len(active_base), 1)
            max_blink = max(max_blink, fr_ex["expr_weights"]["expr_blink"])
        self.assertGreaterEqual(max_blink, 0.85)
        self.assertEqual(fr_ex["expr_weights"]["expr_happy_purr"], 1.0)

        # 5. mouse_grab midpoint binary swap
        sim_mg = RigSimulation(manifest)
        sim_mg.skip_entrance()
        sim_mg.set_cursor_stage_target(800.0, 620.0)
        for _ in range(20):
            sim_mg.feed_cursor_motion(160.0, 80.0, 0.02)
            fr_mg = sim_mg.step(0.02)
            self.assertIn(fr_mg["mouse_grab_mix"], (0.0, 1.0))

        # 6. roam return does not force unsqueezed pose_stretch_yawn
        sim_rm = RigSimulation(manifest)
        sim_rm.skip_entrance()
        sim_rm.set_roaming_away(True)
        sim_rm.set_roaming_away(False)
        self.assertIsNone(sim_rm.event_pose_key)

        # 7. outfit_switch 200ms subtle squat + blink quick-swap: zero flash curtain & callback runs once
        calls: list[int] = []
        sim_os = RigSimulation(manifest)
        sim_os.skip_entrance()
        sim_os.trigger_outfit_switch_transition(lambda: calls.append(1))
        for _ in range(14):
            fr_os = sim_os.step(0.02)
            self.assertEqual(float(fr_os["outfit_curtain_alpha"]), 0.0)
            self.assertEqual(len(fr_os["transition_particles"]), 0)
        self.assertEqual(len(calls), 1)
        self.assertFalse(sim_os._outfit_tr_active)

    def test_full104_key_hit_testing_and_click_reaction(self) -> None:
        from pet_core import DESK_KEYS_104, get_keycap_stage_pos, hit_test_desk_key
        self.assertEqual(len(DESK_KEYS_104), 104)
        self.assertIn("NumpadEnter", {k["code"] for k in DESK_KEYS_104})
        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        sim = RigSimulation(manifest)
        sim.skip_entrance()
        for code in ("Comma", "Period", "Semicolon", "Quote", "BracketLeft", "Backslash", "Numpad7", "NumpadEnter", "F12", "ArrowUp"):
            kx, ky = get_keycap_stage_pos(sim.desk_kb_quad, code, "right", desk_keys=DESK_KEYS_104)
            hit = hit_test_desk_key(sim.desk_kb_quad, kx, ky, DESK_KEYS_104)
            self.assertIsNotNone(hit, f"Expected hit for {code} at ({kx:.1f}, {ky:.1f})")
            self.assertEqual(hit["code"], code)
        self.assertTrue(sim.trigger_desk_key_click("Semicolon"))
        self.assertGreater(sim.key_press_anim.get("Semicolon", 0.0), 0.5)
        self.assertIn("tick", sim.pop_pending_sfx())
        self.assertIsNone(hit_test_desk_key(sim.desk_kb_quad, 10.0, 10.0, DESK_KEYS_104))

    def test_powertools_usage_reader_and_pill_formatting(self) -> None:
        import json
        from pet_owner_style import read_powertools_usage_snapshot
        from pet_overlays_hud import format_last_run_pill_text, format_last_run_tooltip, merge_freshest_quota_snapshot

        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            # Unavailable fallback
            empty = read_powertools_usage_snapshot(d)
            self.assertFalse(empty["available"])
            self.assertEqual(format_last_run_pill_text(empty, "zh"), "—")
            self.assertIn("PowerTools", format_last_run_tooltip(empty, "en"))

            # Populated fixture matching agy-powertools schema (thinkingTokens subset of outputTokens)
            now_ms = 1798280000000
            (d / "pricing.json").write_text(json.dumps({
                "status": "ok",
                "rates": [{"model": "gemini-helium", "input": 1.0, "output": 4.0, "cache": 0.1, "cacheWrite": 1.25}],
            }), encoding="utf-8")
            (d / "fx-rate.json").write_text(json.dumps({"usdToCny": 7.0, "updatedAt": now_ms}), encoding="utf-8")
            (d / "usage-history-cache.json").write_text(json.dumps([{
                "id": "r1",
                "conversationId": "conv-abc",
                "stepIndex": 1,
                "model": "gemini-4-helium-xhigh",
                "responseModel": "gemini-4-helium",
                "timestampMs": now_ms,
                "inputTokens": 10000,
                "outputTokens": 2000,
                "thinkingTokens": 800,
                "cacheReadTokens": 50000,
                "cacheWriteTokens": 0,
                "status": "success",
            }]), encoding="utf-8")
            (d / "quota-snapshots.json").write_text(json.dumps({
                "secret@example.com": {
                    "observedAt": now_ms,
                    "buckets": [
                        {"bucketId": "gemini-5h", "groupKey": "gemini", "window": "5h", "remainingFraction": 0.77},
                        {"bucketId": "gemini-weekly", "groupKey": "gemini", "window": "weekly", "remainingFraction": 0.35},
                    ],
                }
            }), encoding="utf-8")
            snap = read_powertools_usage_snapshot(d, now_ms=now_ms)
            self.assertTrue(snap["available"])
            self.assertNotIn("secret@example.com", json.dumps(snap))
            self.assertEqual(snap["lastRun"]["totalTokens"], 62000)
            self.assertAlmostEqual(snap["lastRun"]["usdCost"], (10000 * 1.0 + 2000 * 4.0 + 50000 * 0.1) / 1e6, places=6)
            self.assertEqual(format_last_run_pill_text(snap, "zh"), "62k · $0.023")
            tip = format_last_run_tooltip(snap, "zh")
            self.assertIn("gemini-helium", tip)
            self.assertIn("思考 800", tip)
            self.assertIn("¥", tip)
            merged = merge_freshest_quota_snapshot({"gemini": {"weekly": {"fraction": 0.01}}}, snap)
            self.assertAlmostEqual(merged["gemini"]["weekly"]["fraction"], 0.35, places=3)

    def test_prism_control_panel_owner_gate_locale_and_rebuild_hygiene(self) -> None:
        from PyQt6.QtWidgets import QApplication, QPushButton
        from pet_control_panel import PrismControlPanel

        _app = QApplication.instance() or QApplication([])

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")

        class _MockWin:
            def __init__(self, owner: bool) -> None:
                self.is_owner_machine = owner
                self.language = "zh"
                self.audio_muted = False
                self.locked = False
                self.scene_override = "auto"
                self.key_hud_mode = "desk"
                self.framing = "half"
                self.scale_factor = 0.9
                self.outfit = "starry-dress"
                self.focus_mode = False
                self.mouse_tracking = True
                self.squeezed = False
                self.auto_squeeze = True
                self.auto_idle_roam = True
                self.key_poll_enabled = True
                self.bubble_visible = False
                self.follow_antigravity = False
                self.auto_hide_fullscreen = True
                self.show_key_heatmap = False
                self.show_key_bubbles = True
                self._agent_state = {"state": "thinking"}
                self._quota_snapshot = {}
                self._last_run_usage = {"available": False, "error": "empty"}
                self._latest_frame = {"idle_action": "none", "wpm": 42}
                self.typing_stats = None
                self.sim = RigSimulation(manifest)
                self.sim.skip_entrance()
            def set_language(self, lang: str) -> None: self.language = lang
            def set_audio_muted(self, v: bool) -> None: self.audio_muted = v
            def set_locked(self, v: bool) -> None: self.locked = v
            def set_scene_override(self, v: str) -> None: self.scene_override = v
            def set_key_hud_mode(self, v: str) -> None: self.key_hud_mode = v
            def toggle_speed_unit(self) -> None: pass
            def set_framing(self, v: str) -> None: self.framing = v
            def set_scale(self, v: float) -> None: self.scale_factor = v
            def set_outfit(self, v: str) -> None: self.outfit = v
            def set_focus_mode(self, v: bool) -> None: self.focus_mode = v
            def set_mouse_tracking(self, v: bool) -> None: self.mouse_tracking = v
            def set_squeezed(self, v: bool) -> None: self.squeezed = v
            def set_auto_squeeze(self, v: bool) -> None: self.auto_squeeze = v
            def set_auto_idle_roam(self, v: bool) -> None: self.auto_idle_roam = v
            def set_key_poll_enabled(self, v: bool) -> None: self.key_poll_enabled = v
            def set_auto_hide_fullscreen(self, v: bool) -> None: self.auto_hide_fullscreen = v
            def set_show_key_heatmap(self, v: bool) -> None: self.show_key_heatmap = v
            def set_show_key_bubbles(self, v: bool) -> None: self.show_key_bubbles = v
            def _toggle_follow_antigravity(self, v: bool) -> None: self.follow_antigravity = v
            def _handle_hotkey(self, _k: str) -> None: pass
            def toggle_task_bubble(self) -> None: pass
            def toggle_stats_popup(self) -> None: pass
            def reset_typing_stats(self) -> None: pass
            def toggle_owner_style_popup(self) -> None: pass
            def open_owner_style_md(self) -> None: pass
            def toggle_roadmap_popup(self) -> None: pass
            def reset_to_bottom_right(self) -> None: pass
            def show_privacy_notice(self) -> None: pass
            def toggle_debug_inspector(self) -> None: pass
            def start_idle_roam(self, manual: bool = False) -> bool: return False
            def start_goodnight(self) -> None: pass
            def replay_entrance(self) -> None: pass
            def update(self) -> None: pass

        non_owner_panel = PrismControlPanel(_MockWin(False), plugin_root=PLUGIN_ROOT)
        self.assertIsNone(non_owner_panel.findChild(QPushButton, "btn_owner_debug"))
        non_owner_panel.set_tab(2)
        self.assertIsNone(non_owner_panel.findChild(QPushButton, "chip_owner_debug"))
        non_owner_panel.close()

        own_win = _MockWin(True)
        own_panel = PrismControlPanel(own_win, plugin_root=PLUGIN_ROOT)
        self.assertIsNotNone(own_panel.findChild(QPushButton, "btn_owner_debug"))
        own_panel.set_tab(1)
        own_panel.set_tab(2)
        self.assertIsNotNone(own_panel.findChild(QPushButton, "chip_owner_debug"))
        # Locale switch & repeated rebuild hygiene (detached widgets stay at 0 count in body layout)
        own_win.set_language("en")
        own_panel.rebuild()
        count_after_first = own_panel._body_layout.count()
        for _ in range(4):
            own_panel.rebuild()
        self.assertEqual(own_panel._body_layout.count(), count_after_first)
        self.assertEqual(own_panel.findChild(QPushButton, "tab_0").text(), "Actions & Outfits")
        own_panel.close()

    def test_unified_hair_skeleton_continuity(self) -> None:
        import json
        import numpy as np
        from pet_mesh_deformer import ArtMeshDeformer

        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        deformer = ArtMeshDeformer(manifest)
        ny = float(deformer.neck_anchor[1])
        # Verify custom hairGeometry metadata is respected when exported
        custom = json.loads(json.dumps(manifest))
        custom["geometry"]["hairGeometry"] = {
            "rootY": ny + 10.0,
            "tipY": ny + 250.0,
            "rootOverlapMargin": 42.0,
            "blendSpan": 58.0,
            "tuckFactor": 0.12,
            "strandBounds": [280.0, 720.0],
        }
        d_custom = ArtMeshDeformer(custom)
        self.assertAlmostEqual(d_custom.hair_geom["tuck_factor"], 0.12, places=4)
        self.assertAlmostEqual(d_custom.hair_geom["overlap_margin"], 42.0, places=4)
        # Head blend smoothstep must be 1.0 well above neck and 0.0 below neck + overlapMargin
        vals = d_custom._compute_head_blend(np.array([ny - 80.0, ny + 42.0 + 10.0], dtype=np.float32))
        self.assertAlmostEqual(float(vals[0]), 1.0, places=5)
        self.assertAlmostEqual(float(vals[1]), 0.0, places=5)
        # Both head_base and hair_back evaluate identical blend weights along the seam
        seam_y = np.array([ny + 4.0, ny + 16.0, ny + 28.0], dtype=np.float32)
        b_vals = deformer._compute_head_blend(seam_y)
        self.assertTrue(np.all((b_vals >= 0.0) & (b_vals <= 1.0)))
        self.assertTrue(float(b_vals[0]) >= float(b_vals[1]) >= float(b_vals[2]))

    def test_v101_zero_svg_kb_flip_wpm_fx_tail_order_mouse_and_finger_bend(self) -> None:
        import json
        import re
        import numpy as np
        from PyQt6.QtCore import QRectF
        from PyQt6.QtGui import QColor, QImage, QPainter
        from PyQt6.QtWidgets import QApplication
        import pet_overlays
        from pet_core import compute_mouse_arm_transform
        from pet_mesh_deformer import ArtMeshDeformer

        # 1) Zero SVG drawing across desktop/*.py
        svg_pat = re.compile(r"<svg|QSvgRenderer|data:image/svg|createElementNS.*svg", re.IGNORECASE)
        for py_file in sorted(DESKTOP_DIR.glob("*.py")):
            src = py_file.read_text(encoding="utf-8")
            self.assertIsNone(svg_pat.search(src), f"{py_file.name} must contain zero SVG graphics")

        # 2) Both manifests have 180-deg flipped compact74 deskKeys104 + centered-left deskKbQuad inside deskPadQuad
        dress_m = json.loads((PLUGIN_ROOT / "media" / "catRigManifest.json").read_text(encoding="utf-8"))
        jk_m = json.loads((PLUGIN_ROOT / "media" / "catRigManifestJk.json").read_text(encoding="utf-8"))
        for label, m in (("starry-dress", dress_m), ("starry-jk", jk_m)):
            self.assertEqual(m.get("deskKbLayout"), "compact74", f"{label} must use compact74")
            keys = m["geometry"]["deskKeys104"]
            self.assertEqual(len(keys), 74, f"{label} must have 74 compact keys")
            # deskKeys104 tuple format: [u, v, uw, vh, code, label, side, group]
            by_code = {k[4]: k for k in keys}
            self.assertNotIn("Numpad0", by_code, f"{label} compact74 must drop Numpad0")
            self.assertLess(by_code["Backspace"][0], 0.05, f"{label} Backspace must sit viewer-LEFT")
            self.assertLess(by_code["Space"][1], 0.10, f"{label} Space must sit TOP near cat")
            self.assertEqual(by_code["KeyA"][6], "R", f"{label} KeyA side must be R")
            kb_q = m["geometry"]["deskKbQuad"]
            pad_q = m["geometry"]["deskPadQuad"]
            kb_mid = (kb_q[0][0] + kb_q[1][0]) * 0.5
            self.assertTrue(480 <= kb_mid <= 496, f"{label} kb_mid={kb_mid}")
            dy_top = kb_q[0][1] - 748
            dy_bot = kb_q[2][1] - 832
            self.assertTrue(32 <= dy_top <= 40 and 32 <= dy_bot <= 40, f"{label} dy={dy_top}/{dy_bot}")
            self.assertLess(kb_q[2][1], pad_q[2][1], f"{label} keyboard must fit inside desk mat")
            self.assertIs(m["materialProfile"].get("paintedMouse"), False, f"{label} must use standalone mouse")
            self.assertLessEqual(m["geometry"]["deskMouse"][0], 800, f"{label} deskMouse must shift viewer-left")
            ld = m["layerDepths"]
            self.assertTrue(ld["chair_back"] < ld["tail"] < ld["hair_back"] < ld["torso_body"])
        self.assertEqual(jk_m["geometry"]["deskKeys104"], dress_m["geometry"]["deskKeys104"])
        # Software fallback renderer uses C2 Hermite sheared-strip warp (not legacy rigid 2-piece clip)
        sw_src = (DESKTOP_DIR / "pet_mesh_software.py").read_text(encoding="utf-8")
        self.assertIn("def _hermite_offset(", sw_src)
        self.assertIn("self.deformer._pose_left_tap_covers_mouse()", sw_src)

        # 3) WPM default = round(CPM / 5), toggle wpm <-> cpm, persisted config, clickable HUD rect
        sim = RigSimulation(dress_m)
        sim.skip_entrance()
        self.assertEqual(sim.speed_unit, "wpm")
        sim._cpm_timestamps.extend([sim.t - i * 0.2 for i in range(12)])
        self.assertEqual(sim.get_wpm(), int(round(sim.get_cpm() / 5.0)))
        sim.set_speed_unit("cpm")
        self.assertEqual(sim.speed_unit, "cpm")
        with tempfile.TemporaryDirectory() as tmp:
            store = PetConfigStore(Path(tmp) / "state.json")
            self.assertEqual(store.state["speed_unit"], "wpm")
            store.update({"speed_unit": "cpm"})
            self.assertEqual(PetConfigStore(Path(tmp) / "state.json").state["speed_unit"], "cpm")
        _ = QApplication.instance() or QApplication([])
        img = QImage(420, 64, QImage.Format.Format_ARGB32_Premultiplied)
        img.fill(QColor(0, 0, 0, 0))
        p = QPainter(img)
        s_rect = QRectF()
        pet_overlays.paint_agent_status_and_quota(
            p, QRectF(0, 0, 420, 64),
            agent_state={"state": "thinking"},
            quota_snapshot={},
            cpm=125,
            speed_unit="wpm",
            out_speed_rect=s_rect,
        )
        p.end()
        self.assertFalse(s_rect.isEmpty(), "clickable speed pill rect must be populated")

        # 4) Tail z-order: chair_back -> tail -> hair_back -> torso_body in deformer & software renderer
        deformer = ArtMeshDeformer(dress_m)
        f_idle = sim.step(0.016)
        passes = deformer.build_render_passes(f_idle, compact_perch=False)
        names = [item[0] for item in passes["back_meshes"]]
        self.assertLess(names.index("chair_back"), names.index("tail"))
        self.assertLess(names.index("tail"), names.index("hair_back"))
        self.assertLess(names.index("hair_back"), names.index("torso_body"))
        sw_src = (DESKTOP_DIR / "pet_mesh_software.py").read_text(encoding="utf-8")
        cb_i = sw_src.index('draw_sprite("chair_back"')
        tl_i = sw_src.index('"tail",', cb_i)
        hb_i = sw_src.index('draw_sprite(\n            "hair_back"' if 'draw_sprite(\n            "hair_back"' in sw_src else '"hair_back",', tl_i)
        self.assertTrue(cb_i < tl_i < hb_i)

        # 5) Generated FX sprites exist & mouse sweep amplitude >= 24px each side + JK standalone mouse guard
        for fx_name in ("fx-pounce-paw.webp", "fx-heart.webp", "fx-sparkle.webp"):
            fx_path = PLUGIN_ROOT / "media" / fx_name
            self.assertTrue(fx_path.exists(), f"{fx_name} missing")
            self.assertEqual(fx_path.read_bytes()[:4], b"RIFF")
        _, _, mx0, _ = compute_mouse_arm_transform(0.0, 0.0, 1.0)
        _, _, mx_l, _ = compute_mouse_arm_transform(-28.0, 0.0, 1.0)
        _, _, mx_r, _ = compute_mouse_arm_transform(28.0, 0.0, 1.0)
        self.assertGreaterEqual(abs(mx_l - mx0), 24.0, f"left mouse sweep too small: {mx_l - mx0}")
        self.assertGreaterEqual(abs(mx_r - mx0), 24.0, f"right mouse sweep too small: {mx_r - mx0}")
        self.assertLess(jk_m["layers"]["pose_left_tap"]["orig"][0] + jk_m["layers"]["pose_left_tap"]["orig"][2], 800)

        # 6) Per-finger press deflection activates on v6 idle_hand_L
        orig_l = dress_m["layers"]["idle_hand_L"]["orig"]
        xs = np.array([orig_l[0] + orig_l[2] * u for u in (0.15, 0.32, 0.50, 0.68, 0.86)], dtype=np.float32)
        ys = np.full_like(xs, orig_l[1] + orig_l[3] - 4.0)
        pts = np.stack([xs, ys], axis=1)
        f_base = dict(f_idle)
        f_base["fingers"] = {"left": [{"x": float(x), "y": 828.0, "press": 0.0, "impulse": 0.0} for x in xs], "right": []}
        out_idle = deformer._deform_v6_sleeve("L", pts, f_base, layer_name="idle_hand_L")
        f_press = dict(f_base)
        f_press["fingers"] = {
            "left": [
                {"x": float(x), "y": 828.0, "press": 1.0 if i == 2 else 0.0, "impulse": 0.9 if i == 2 else 0.0}
                for i, x in enumerate(xs)
            ],
            "right": [],
        }
        out_press = deformer._deform_v6_sleeve("L", pts, f_press, layer_name="idle_hand_L")
        max_dip = float(np.max(out_press[:, 1] - out_idle[:, 1]))
        self.assertGreaterEqual(max_dip, 4.0, f"finger press dip must be >= 4.0px, got {max_dip:.2f}px")


if __name__ == "__main__":
    unittest.main()
