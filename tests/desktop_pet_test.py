"""Unit tests for gemini-cat-powertools/desktop/pet_core.py."""

from __future__ import annotations

import math
import sys
import tempfile
import unittest
from pathlib import Path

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
        self.assertEqual(len(EXTENDED_KEYS), 45)
        self.assertEqual(len(DESK_KEY_BY_CODE), 45)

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
            "ShiftLeft",
            "ControlLeft",
            "AltLeft",
            "Space",
            "Enter",
            "Backspace",
            "Slash",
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

        # Advance past 2.75s -> zoom_in -> camera switches to half
        for _ in range(14):
            f_zoom = sim.step(0.05)
        self.assertEqual(f_zoom["entrance_phase"], "zoom_in")
        self.assertEqual(sim.camera_preset, "half")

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
        self.assertAlmostEqual(sim.entrance_hop_y, -abs(math.sin(0.125 * math.pi * 4.0)) * 26.0, places=1)
        sim.set_entrance_snapshot("empty_chair", 0.5)
        self.assertFalse(sim.cat_visible)
        sim.skip_entrance()
        self.assertEqual(sim.entrance_phase, "live")
        self.assertTrue(sim.cat_visible)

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
        self.assertTrue(is_allowed_key_poll_foreground(1, "Antigravity - Editor", 102, own_pid=999, proc_name="electron"))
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
        f_left = sim.step(0.016)
        self.assertTrue(f_left["left_down"])
        self.assertFalse(f_left["right_down"])

        sim.apply_extended_pressed_codes(set())
        for _ in range(5):
            f_rel_left = sim.step(0.05)
        self.assertFalse(f_rel_left["left_down"])
        self.assertFalse(f_rel_left["right_down"])

        sim.apply_extended_pressed_codes({"KeyJ"})
        f_right = sim.step(0.016)
        self.assertFalse(f_right["left_down"])
        self.assertTrue(f_right["right_down"])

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
        from PIL import Image
        from PyQt6.QtWidgets import QApplication
        from quota_bubble_popup import QuotaBubblePopup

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
            self.assertIsNone(popup._svg_renderer)

            png_out = tmp_dir / "bubble-avatar-qa.png"
            popup.render_to_file(png_out)
            self.assertTrue(png_out.exists())
            with Image.open(png_out) as card_im:
                self.assertEqual(card_im.size, (792, 272))
                # Badge center in 2x DPR (card.left=10 + 16 + 24 = 50 -> 100px, center y=68 -> 136px)
                self.assertGreater(card_im.getpixel((100, 136))[3], 200)

            svg_logo = PLUGIN_ROOT / "assets" / "logo.svg"
            popup_svg = QuotaBubblePopup(
                title="SVG fallback",
                message="SVG check",
                kind="bonus",
                logo_path=str(svg_logo),
            )
            self.assertIsNone(popup_svg._logo_pixmap)
            self.assertIsNotNone(popup_svg._svg_renderer)

    def test_v10_compact_perch_and_16_idle_micro_actions(self) -> None:
        self.assertNotIn("compact_perch", VALID_FRAMINGS)
        self.assertEqual(PetConfigStore.DEFAULTS["framing"], "full")
        with tempfile.TemporaryDirectory() as tmp:
            import json
            cfg_path = Path(tmp) / "legacy-perch.json"
            cfg_path.write_text(json.dumps({"framing": "compact_perch", "scale": 1.1, "scale_110_migrated": True}), encoding="utf-8")
            migrated_store = PetConfigStore(cfg_path)
            self.assertEqual(migrated_store.state["framing"], "full")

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

        f_peek = run_to_mid("peek_master", 3.2)
        self.assertGreater(f_peek["wink_r"], 0.5)
        self.assertGreater(f_peek["idle_gesture_r"], 0.5)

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
        self.assertGreaterEqual(f_walk["walk_stride_phase"], 0.0)
        self.assertLess(f_walk["walk_stride_phase"], 1.0)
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

        # Synthetic pose_* layers verify compact_perch omits desk-resting poses and clips pose_cute_fists above deskCutY
        synth_manifest = copy.deepcopy(manifest)
        desk_cut_y = float((synth_manifest.get("geometry") or {}).get("deskCutY", 720.0))
        synth_manifest["layers"]["pose_left_tap"] = {"atlas": [0, 0, 120, 120], "orig": [260, 620, 200, 180]}
        synth_manifest["layers"]["pose_cute_fists"] = {"atlas": [0, 0, 120, 120], "orig": [340, 480, 320, 320]}
        synth_deformer = ArtMeshDeformer(synth_manifest)

        frame_tap = dict(frame)
        frame_tap["pose_weights"] = {"pose_left_tap": 0.95, "pose_cute_fists": 0.0}
        passes_tap_full = synth_deformer.build_render_passes(frame_tap, compact_perch=False)
        self.assertIn("pose_left_tap", [m[0] for m in passes_tap_full["after_eyes_meshes"]])
        passes_tap_perch = synth_deformer.build_render_passes(frame_tap, compact_perch=True)
        self.assertNotIn("pose_left_tap", [m[0] for m in passes_tap_perch["after_eyes_meshes"]])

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
            pet_overlays._paint_cel_anime_arm,
            pet_overlays._paint_articulated_hand,
            pet_overlays._paint_cute_fists,
            pet_overlays._paint_extended_grasp_arm,
        )

        def _count_fake(*_args, **_kwargs) -> None:
            nonlocal fake_hand_calls
            fake_hand_calls += 1

        try:
            pet_overlays._paint_cel_anime_arm = _count_fake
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
                pet_overlays._paint_cel_anime_arm,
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

            win = GeminiCatPetWindow(
                config_store=cfg,
                task_events_path=events_path,
                enable_global_hooks=False,
                skip_entrance=True,
            )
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
        from pet_core import get_keycap_stage_pos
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
        self.assertEqual([pn for pn, _ in poses if pn in ("pose_left_tap", "pose_right_tap")], ["pose_left_tap"])

        # 2. Middle-key reach lands accurately across both hands + masks torso outer sleeve
        for code in ("KeyG", "KeyT", "KeyB", "KeyH", "Space"):
            s = RigSimulation(manifest)
            s.skip_entrance()
            s.apply_extended_pressed_codes({code})
            for _ in range(30):
                fk = s.step(0.02)
            side = "R" if fk["right_down"] else "L"
            tip_rest = (365.0, 766.5) if side == "L" else (621.0, 767.0)
            def_tip = deformer._deform_v6_sleeve(
                side, np.array([tip_rest], dtype=np.float32), fk, layer_name=f"idle_hand_{side}"
            )
            kx, ky = get_keycap_stage_pos(quad, code, "right" if side == "R" else "left")
            self.assertLess(abs(float(def_tip[0, 0]) - kx), 3.0, f"{code} horizontal tip miss")
            self.assertLess(abs(float(def_tip[0, 1]) - ky), 7.0, f"{code} vertical tip miss")
            if code == "KeyG":
                passes = deformer.build_render_passes(fk)
                back_va = passes.get("back_v_alphas") or {}
                torso_idx = next(i for i, row in enumerate(passes["back_meshes"]) if row[0] == "torso_body")
                self.assertIn(torso_idx, back_va)
                self.assertLess(float(np.min(back_va[torso_idx])), 0.25)

        # 3. Quick 60ms tap on KeyG: no premature frame-0 glow, no snap-back mid-tap
        qt = RigSimulation(manifest)
        qt.skip_entrance()
        qt.apply_extended_pressed_codes({"KeyG"})
        f1 = qt.step(0.02)
        self.assertLess(f1["key_press_anim"].get("KeyG", 0.0), 0.1)
        qt.step(0.02)
        qt.step(0.02)
        qt.apply_extended_pressed_codes(set())
        f4 = qt.step(0.02)
        self.assertGreater(f4["left_arm_pose"]["target_x"], 460.0)
        self.assertGreater(f4["key_press_anim"].get("KeyG", 0.0), 0.5)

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
        with tempfile.TemporaryDirectory() as tmp:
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
            tracker = TypingStatsTracker(Path(tmp) / "typing.json")
            popup = pet_overlays_hud.TypingStatsPopup(tracker, language="zh")
            try:
                popup.refresh_stats("zh", lifetime_tokens=700_000)
                self.assertIn("Lv.3", popup._summary_lbl.text())
                self.assertIn("零衰减", popup._summary_lbl.text())
            finally:
                popup.close()
        _ = (app, pet_menu)


if __name__ == "__main__":
    unittest.main()
