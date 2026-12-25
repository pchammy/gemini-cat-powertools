"""60fps Gemini Cat animation, physics, roaming, and state simulation extracted from pet_core.py."""

from __future__ import annotations

from datetime import datetime
import json
import locale
import logging
import math
import os
import random
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from pet_core import (BELLY_PET_QUOTES, BELLY_PET_QUOTES_EN, CENTER_HIGHLIGHT_CODES, DESK_KEY_BY_CODE, EXTENDED_KEYS, HEADPAT_QUOTES, HEADPAT_QUOTES_EN, HOME_FINGER_KEYS, IDLE_MICRO_ACTIONS, IDLE_MICRO_ACTION_BY_ID, KEY_BY_CODE, KEY_FINGER_MAP, PART_HIT_QUOTES_EN, PART_HIT_QUOTES_ZH, PART_HIT_ZONES, PART_TO_LEGACY_REGION, SQUEEZE_QUOTES, TAIL_PET_QUOTES, TAIL_PET_QUOTES_EN, VALID_EXPRESSIONS, VALID_LANGUAGES, VALID_SCENES, _SPEECH_PAUSE_CHARS, _char_to_viseme, _clamp, _exp_blend, _get_idle_gesture_arm_mask, _solve_arm_ik_joints, compute_mouse_arm_transform, fbm_noise, get_keycap_stage_pos, is_hybrid_v6_manifest, resolve_language)
from pet_platform import (resolve_milestone_stage)


@dataclass
class SpringValue:
    pos: float = 0.0
    vel: float = 0.0

    def step(self, target: float, stiffness: float, damping: float, dt: float) -> float:
        acc = (target - self.pos) * stiffness - self.vel * damping
        self.vel += acc * dt
        self.pos += self.vel * dt
        return self.pos

@dataclass
class SparkleParticle:
    x: float
    y: float
    vx: float
    vy: float
    size: float
    rot: float
    palette: int
    dur: float
    age: float = 0.0

@dataclass
class KeyTrailItem:
    code: str
    side: str
    start_t: float
    end_t: float | None = None

@dataclass
class KeyBubblePop:
    label: str
    side: str
    start_t: float
    x_norm: float
    y_norm: float
    dur: float = 1.4

class RigSimulation:
    """60fps animation, gaze, key-tap, camera framing & particle state matching live2dRig.js."""

    IDLE_LOUNGE_SEC = 28.0

    def __init__(self, manifest: dict[str, Any]) -> None:
        self.set_manifest(manifest)

        self.t = 0.0
        self.last_activity_at = 0.0
        self.look_x = 0.0
        self.look_y = 0.0
        self.target_look_x = 0.0
        self.target_look_y = 0.0
        self.prev_look_x = 0.0

        self.pressed_codes: set[str] = set()
        self.extended_pressed_codes: set[str] = set()
        self.desk_active_keys: list[str] = []
        self.recent_typed_text: str = ""
        self.hit_counts: dict[str, int] = {}
        self.total_presses = 0
        self.trails: list[KeyTrailItem] = []
        self.key_bubbles: list[KeyBubblePop] = []

        self.left_down = False
        self.right_down = False
        self.left_tap_pulse = 0.0
        self.right_tap_pulse = 0.0
        self.left_tap_hold_until = -10.0
        self.right_tap_hold_until = -10.0
        self._space_hand_toggle = False
        self._space_active_side = "left"

        self.expression_override = "auto"
        self.expression_until = -10.0
        self.happy_until = -10.0
        self.headpat_until = -10.0
        self.tail_pet_until = -10.0
        self.belly_pet_until = -10.0
        self.whisper_text = ""
        self.whisper_kind = "normal"
        self.whisper_until = -10.0
        self._whisper_started_at = -10.0

        self.next_blink_at = 2.6
        self.blink_start = -10.0
        self._double_blink_pending_at: float | None = None
        self.next_twitch_at = 4.2
        self.twitch_side = "left"
        self.twitch_start = -10.0

        self.hair_back_spring = SpringValue()
        self.hair_back_y_spring = SpringValue()
        self.bangs_x_spring = SpringValue()
        self.bangs_y_spring = SpringValue()
        self.lock_l_spring = SpringValue()
        self.lock_l_y_spring = SpringValue()
        self.lock_r_spring = SpringValue()
        self.lock_r_y_spring = SpringValue()
        self.ahoge_spring = SpringValue()
        self.ahoge_y_spring = SpringValue()
        # 27-node coupled 2D spring-pendulum hair chains (3+2+2+2+1+1+4+4+4+4 = 27)
        self._hair_chain_specs: dict[str, tuple[int, float, float, float]] = {
            # (node_count, stiffness, zeta[0.42..0.55], drag_factor[0.10..0.25])
            "ahoge": (3, 155.0, 0.44, 0.24),
            "bangsL": (2, 185.0, 0.52, 0.14),
            "bangsC": (2, 195.0, 0.54, 0.12),
            "bangsR": (2, 185.0, 0.52, 0.14),
            "bunL": (1, 145.0, 0.50, 0.15),
            "bunR": (1, 145.0, 0.50, 0.15),
            "lockL": (4, 128.0, 0.46, 0.21),
            "lockR": (4, 128.0, 0.46, 0.21),
            "flowL": (4, 96.0, 0.43, 0.24),
            "flowR": (4, 96.0, 0.43, 0.24),
        }
        self._hair_chains: dict[str, list[list[float]]] = {
            name: [[0.0, 0.0, 0.0, 0.0] for _ in range(cnt)]
            for name, (cnt, _, _, _) in self._hair_chain_specs.items()
        }
        self._prev_head_rot_deg = 0.0
        self.ear_l_spring = SpringValue()
        self.ear_r_spring = SpringValue()
        self.hairpin_spring = SpringValue()
        self.cheek_l_spring = SpringValue()
        self.cheek_r_spring = SpringValue()
        self.arm_l_spring = SpringValue()
        self.arm_r_spring = SpringValue()
        self.kb_tap_spring = SpringValue()
        self.chair_bounce_spring = SpringValue()
        self.belly_spring = SpringValue()
        self.squash_x_spring = SpringValue()
        self.squash_y_spring = SpringValue()
        self.tail_wag_boost_until = -10.0
        self.ear_blush_until = -10.0
        self.language = "auto"
        self.mouse_tracking = True
        self._last_head_tx = 0.0
        self._last_head_ty = 0.0
        self.cute_fists_until = -10.0
        self.cute_fists_mix = 0.0
        self.fish_phase = "none"
        self.fish_elapsed = 0.0
        self.fish_progress = 0.0
        self.fish_bites = 0
        self.fish_crumbs: list[dict[str, Any]] = []
        self._fish_bloom_triggered = False
        self._tail_angle_springs = [SpringValue() for _ in range(5)]
        self._tail_x_springs = [SpringValue() for _ in range(5)]
        self._tail_y_springs = [SpringValue() for _ in range(5)]
        self.tail_chain: list[list[float]] = [[0.0, 0.0, 0.0] for _ in range(5)]

        # Smooth crossfade state machine weights & lip-sync state
        self.happy_mix = 0.0
        self.cozy_mix = 0.0
        self.blush_mix = 0.38
        self.squint_mix = 0.0
        self.brow_y = 0.0
        self.typing_mix = 0.0
        self.mouth_viseme = "closed"
        self.mouth_open_y = 0.0
        self.mouth_form = 0.25

        # 2D head acceleration, drag inertia, walk cycle & 3-joint arms
        self._prev_head_tx = 0.0
        self._prev_head_ty = 0.0
        self._prev_head_vx = 0.0
        self._prev_head_vy = 0.0
        self._drag_vel_x = 0.0
        self._drag_vel_y = 0.0
        self._drag_active_until = -10.0
        self.compact_perch = False
        self.walk_stride_phase = 0.0
        self.hip_sway = 0.0
        self.arm_swing = 0.0

        l_idle = self.arm_kinematics["L"]["idleTarget"]
        r_idle = self.arm_kinematics["R"]["idleTarget"]
        self._left_hand_target = [float(l_idle[0]), float(l_idle[1])]
        self._right_hand_target = [float(r_idle[0]), float(r_idle[1])]
        self._left_key_target: tuple[float, float] | None = None
        self._right_key_target: tuple[float, float] | None = None
        self._left_tap_code: str | None = None
        self._right_tap_code: str | None = None
        self._left_tap_start_t = -10.0
        self._right_tap_start_t = -10.0
        self._left_linger_until = -10.0
        self._right_linger_until = -10.0
        self._key_press_start: dict[str, float] = {}
        self._tap_depth_l = 0.0
        self._tap_depth_r = 0.0
        self.last_typing_at = -10.0
        self.last_typed_side = "left"
        self._last_typed_code_by_side: dict[str, str | None] = {"left": None, "right": None}
        self.typing_posture_mix = 0.0
        self.typing_focus_mix = 0.0
        self.typing_gaze_smooth_x = 0.0
        self.mouse_grab_mix = 0.0
        self.mouse_sweep_x = 0.0
        self.mouse_sweep_y = 0.0
        self.mouse_tilt_deg = 0.0
        self.mouse_click_flash = 0.0
        self.mouse_active_until = -10.0
        self._last_right_typing_at = -10.0
        self._mouse_prev_sweep_x = 0.0
        self._mouse_prev_sweep_y = 0.0
        self._left_center_reach = 0.0
        self._right_center_reach = 0.0
        self._left_active_key_code: str | None = None
        self._right_active_key_code: str | None = None
        self.key_press_anim: dict[str, float] = {}
        self.fingers: dict[str, list[dict[str, Any]]] = {
            "left": [{"x": 400.0 + i * 16.0, "y": 845.0, "press": 0.0, "lift": 0.0, "code": HOME_FINGER_KEYS["left"][i], "active": False} for i in range(5)],
            "right": [{"x": 545.0 + i * 16.0, "y": 845.0, "press": 0.0, "lift": 0.0, "code": HOME_FINGER_KEYS["right"][i], "active": False} for i in range(5)],
        }
        self.left_arm_pose: dict[str, float] = {
            "shoulder_deg": 0.0,
            "elbow_deg": 0.0,
            "wrist_deg": 0.0,
            "tap_depth": 0.0,
            "target_x": float(l_idle[0]),
            "target_y": float(l_idle[1]),
        }
        self.right_arm_pose: dict[str, float] = {
            "shoulder_deg": 0.0,
            "elbow_deg": 0.0,
            "wrist_deg": 0.0,
            "tap_depth": 0.0,
            "target_x": float(r_idle[0]),
            "target_y": float(r_idle[1]),
        }
        self.arm_joints: dict[str, dict[str, Any]] = {
            "L": {
                "shoulder": [float(v) for v in self.arm_kinematics["L"]["shoulder"][:2]],
                "elbow": [float(v) for v in self.arm_kinematics["L"]["elbow"][:2]],
                "wrist": [float(v) for v in self.arm_kinematics["L"]["wrist"][:2]],
                "forearm_angle": 0.0,
                "hand_angle": 0.0,
                "wrist_deg": 0.0,
                "alpha": 1.0,
            },
            "R": {
                "shoulder": [float(v) for v in self.arm_kinematics["R"]["shoulder"][:2]],
                "elbow": [float(v) for v in self.arm_kinematics["R"]["elbow"][:2]],
                "wrist": [float(v) for v in self.arm_kinematics["R"]["wrist"][:2]],
                "forearm_angle": 0.0,
                "hand_angle": 0.0,
                "wrist_deg": 0.0,
                "alpha": 1.0,
            },
        }

        # 16 idle micro-actions scheduler
        self.focus_mode = False
        self.idle_action = "none"
        self._idle_action_start = -10.0
        self._idle_action_dur = 0.0
        self.idle_action_progress = 0.0
        self._next_idle_action_at = 9.0
        self._last_idle_action_id = ""
        self._idle_double_blink_done = False
        self._quote_bags: dict[str, list[str]] = {}
        self._last_picked_quote: dict[str, str] = {}

        self.camera_preset = "full"
        full_cam = self.cameras.get("full", {"scale": 1.0, "centerX": 512.0, "centerY": 520.0})
        self.cur_scale = float(full_cam["scale"])
        self.cur_cx = float(full_cam["centerX"])
        self.cur_cy = float(full_cam["centerY"])
        self.target_cam = dict(full_cam)

        self.sparkles: list[SparkleParticle] = []
        self._streak_count = 0
        self._last_key_down_t = -10.0
        self._last_streak_whisper_t = -20.0
        self._key_press_timestamps: list[float] = []
        self._was_cozy_idle = False

        # v3 Entrance choreography (steady 'live' by default for backward compatibility)
        self._entrance_active = False
        self.entrance_elapsed = 3.65
        self.entrance_phase = "live"
        self.cat_visible = True
        self.entrance_offset_x = 0.0
        self.entrance_hop_y = 0.0
        self._entrance_triggered_walk = True
        self._entrance_triggered_sit = True
        self._entrance_triggered_zoom = True

        # v3 Wholesome milestones, scene persona & squeezed edge state
        self.milestone: dict[str, Any] = resolve_milestone_stage(0)
        self.evolution_flash = 0.0
        self.scene_override = "auto"
        self.active_scene = "casual"
        self.squeezed = False
        self.squeeze_progress = 0.0
        self.squeeze_quote = ""
        self._squeeze_quote_idx = 0

        # v3.1 #1 Cursor chase & dizzy swirl
        self._cursor_prev_pos: tuple[float, float] | None = None
        self._cursor_prev_angle: float | None = None
        self._cursor_fast_sec = 0.0
        self._cursor_spin_rad = 0.0
        self.chase_until = -10.0
        self.proximity_chase_until = -10.0
        self.claw_slash_start = -10.0
        self.claw_slash_side = "left"
        self.dizzy_until = -10.0
        self.cursor_target_bx = 220.0
        self.cursor_target_by = 320.0
        self.reach_mix = 0.0
        self.reach_grab_phase = 0.0
        self.reach_grab_curl = 0.0
        self.qa_grab_phase: float | None = None

        # v3.1 #2 Error red-bug radar & desktop slap (anchored directly on bugHome [650, 825])
        self.bug_phase = "none"
        self.bug_elapsed = 0.0
        self.bug_x = self._bug_home[0]
        self.bug_y = self._bug_home[1]
        self.bug_progress = 0.0
        self.bug_error_hint = ""
        self._bug_slap_triggered = False
        self._bug_victory_triggered = False
        self.active_work_sec = 0.0

        # v3.1 #10 Goodnight farewell ritual
        self.goodnight_phase = "none"
        self.goodnight_elapsed = 0.0
        self.goodnight_alpha = 1.0
        self.goodnight_summary: dict[str, Any] = {
            "task_count": 0,
            "total_tokens": 0,
            "total_cost_usd": 0.0,
        }
        self.goodnight_finished = False
        self._goodnight_wave_whispered = False

    def set_manifest(self, manifest: dict[str, Any]) -> None:
        self.manifest = manifest or {}
        self.is_hybrid_v6 = is_hybrid_v6_manifest(self.manifest)
        self.rig_model = str(
            self.manifest.get("rigModel")
            or ("hybrid-master-v6" if self.is_hybrid_v6 else "artmesh-v5")
        )
        base = self.manifest.get("baseSize") or [1024, 1024]
        self.base_w = float(base[0])
        self.base_h = float(base[1])
        self.cameras = dict(self.manifest.get("cameras") or {})
        self.cameras.setdefault("full", {"scale": 1.0, "centerX": 512.0, "centerY": 520.0})
        self.cameras.setdefault("half", {"scale": 1.04, "centerX": 512.0, "centerY": 514.0})
        self.cameras.setdefault("micro", {"scale": 1.98, "centerX": 512.0, "centerY": 274.0})
        self.cameras.setdefault("compact_perch", {"scale": 1.38, "centerX": 512.0, "centerY": 372.0})
        self.head_region = tuple(float(v) for v in (self.manifest.get("headRegion") or [0.37, 0.03, 0.62, 0.27])[:4])
        self.tail_region = tuple(float(v) for v in (self.manifest.get("tailRegion") or [0.74, 0.43, 0.98, 0.75])[:4])
        self.belly_region = tuple(float(v) for v in (self.manifest.get("bellyRegion") or [0.37, 0.45, 0.63, 0.74])[:4])
        self.chair_region = tuple(float(v) for v in (self.manifest.get("chairRegion") or [0.20, 0.24, 0.82, 0.74])[:4])
        raw_zones = self.manifest.get("partHitZones")
        if isinstance(raw_zones, (list, tuple)) and len(raw_zones) > 0:
            parsed_zones: list[tuple[str, tuple[float, float, float, float], str]] = []
            for z in raw_zones:
                if isinstance(z, (list, tuple)) and len(z) >= 3 and isinstance(z[1], (list, tuple)) and len(z[1]) >= 4:
                    b = z[1]
                    parsed_zones.append((str(z[0]), (float(b[0]), float(b[1]), float(b[2]), float(b[3])), str(z[2])))
            self.part_hit_zones: tuple[tuple[str, tuple[float, float, float, float], str], ...] = tuple(parsed_zones) if parsed_zones else PART_HIT_ZONES
        else:
            self.part_hit_zones = PART_HIT_ZONES
        self.iris_travel = self.manifest.get("irisTravel") or {"maxX": 2.9, "maxY": 2.1}
        anchors = self.manifest.get("sparkleAnchors") or {}
        self.anchor_head = anchors.get("head") or [504.0, 118.0]
        self.anchor_tail = anchors.get("tail") or [885.0, 575.0]
        self.anchor_left_hand = anchors.get("leftHand") or [254.0, 468.0]
        self.anchor_right_hand = anchors.get("rightHand") or [348.0, 492.0]
        self.orbit_stars = anchors.get("orbitStars") or []
        geom = self.manifest.get("geometry") or {}
        na = geom.get("neckAnchor") or [512.0, 418.0]
        ha = geom.get("hipAnchor") or [512.0, 745.0]
        self.neck_anchor = (float(na[0]), float(na[1]))
        self.hip_anchor = (float(ha[0]), float(ha[1]))
        self.mid_x = float(geom.get("midX") or self.neck_anchor[0] or (self.base_w * 0.5))
        self.crown_y = float(geom.get("crownY") or 160.0)
        self.desk_cut_y = float(geom.get("deskCutY") or 724.0)
        self.belly_center = (
            (self.belly_region[0] + self.belly_region[2]) * 0.5 * self.base_w,
            (self.belly_region[1] + self.belly_region[3]) * 0.5 * self.base_h,
        )
        self.desk_kb_quad = tuple(
            tuple(float(v) for v in pt)
            for pt in (geom.get("deskKbQuad") or [[292.0, 796.0], [732.0, 796.0], [758.0, 894.0], [266.0, 894.0]])
        )
        raw_arms = self.manifest.get("armKinematics") or {}
        self.arm_kinematics: dict[str, dict[str, Any]] = {
            "L": raw_arms.get("L")
            or {
                "shoulder": [398.0, 530.0],
                "elbow": [328.0, 646.0],
                "wrist": [356.0, 764.0],
                "upperArmLength": 135.5,
                "forearmLength": 121.3,
                "handLength": 62.8,
                "idleTarget": [298.0, 796.0],
                "keyboardHome": [380.0, 818.0],
            },
            "R": raw_arms.get("R")
            or {
                "shoulder": [626.0, 530.0],
                "elbow": [696.0, 646.0],
                "wrist": [668.0, 764.0],
                "upperArmLength": 135.5,
                "forearmLength": 121.3,
                "handLength": 62.8,
                "idleTarget": [726.0, 796.0],
                "keyboardHome": [644.0, 818.0],
            },
        }
        raw_tail_spine = self.manifest.get("tailSpine") or [
            [798.0, 695.0],
            [890.0, 710.0],
            [940.0, 620.0],
            [924.0, 535.0],
            [854.0, 492.0],
        ]
        self.tail_spine: list[tuple[float, float]] = [
            (float(pt[0]), float(pt[1])) for pt in raw_tail_spine[:5]
        ]
        while len(self.tail_spine) < 5:
            self.tail_spine.append(self.tail_spine[-1] if self.tail_spine else (850.0, 550.0))
        bug_home = geom.get("bugHome") or [650.0, 825.0]
        self._bug_home = (float(bug_home[0]), float(bug_home[1]))
        if hasattr(self, "camera_preset"):
            cam = self.cameras.get(self.camera_preset) or self.cameras["full"]
            self.target_cam = {
                "scale": float(cam["scale"]),
                "centerX": float(cam["centerX"]),
                "centerY": float(cam["centerY"]),
            }

    def set_camera_preset(self, preset: str, *, instant: bool = False) -> None:
        key = preset if preset in ("full", "half", "micro", "compact_perch") else "full"
        self.camera_preset = key
        cam = self.cameras.get(key) or self.cameras["full"]
        self.target_cam = {
            "scale": float(cam["scale"]),
            "centerX": float(cam["centerX"]),
            "centerY": float(cam["centerY"]),
        }
        if instant:
            self.cur_scale = self.target_cam["scale"]
            self.cur_cx = self.target_cam["centerX"]
            self.cur_cy = self.target_cam["centerY"]

    def set_compact_perch(self, enabled: bool) -> None:
        flag = bool(enabled)
        self.compact_perch = flag
        if flag:
            self.set_camera_preset("compact_perch")
        elif self.camera_preset == "compact_perch":
            self.set_camera_preset("half")

    def feed_drag_velocity(self, vx: float, vy: float) -> None:
        cvx = _clamp(float(vx), -2400.0, 2400.0)
        cvy = _clamp(float(vy), -2400.0, 2400.0)
        self._drag_vel_x = cvx
        self._drag_vel_y = cvy
        self._drag_active_until = self.t + 0.12
        self.hair_back_spring.vel -= cvx * 0.035
        self.hair_back_y_spring.vel -= cvy * 0.030
        self.lock_l_spring.vel -= cvx * 0.025
        self.lock_r_spring.vel -= cvx * 0.025
        self.ahoge_spring.vel -= cvx * 0.045
        for idx, sp_x in enumerate(self._tail_x_springs):
            sp_x.vel -= cvx * (0.015 + idx * 0.008)
            self._tail_y_springs[idx].vel -= cvy * (0.015 + idx * 0.008)

    def trigger_drag_release(self) -> None:
        speed = math.hypot(self._drag_vel_x, self._drag_vel_y)
        self._drag_vel_x = 0.0
        self._drag_vel_y = 0.0
        self._drag_active_until = -10.0
        bounce = min(1.8, 0.75 + speed / 1200.0)
        self.squash_y_spring.vel -= 1.65 * bounce
        self.squash_x_spring.vel += 1.35 * bounce
        self.chair_bounce_spring.vel -= 75.0 * bounce
        self.ahoge_spring.vel -= 95.0 * bounce

    def _cancel_idle_action(self) -> None:
        self.idle_action = "none"
        self._idle_action_start = -10.0
        self._idle_action_dur = 0.0
        self.idle_action_progress = 0.0
        self._idle_double_blink_done = False

    def trigger_idle_action(self, action_id: str | None = None, *, whisper: bool = True) -> str:
        chosen: dict[str, Any] | None = (
            IDLE_MICRO_ACTION_BY_ID.get(str(action_id)) if action_id else None
        )
        if chosen is None:
            hour = datetime.now().hour
            if 6 <= hour < 12:
                tod = "morning"
            elif 12 <= hour < 18:
                tod = "afternoon"
            elif 18 <= hour < 23:
                tod = "evening"
            else:
                tod = "late_night"
            scene = (
                self.scene_override
                if self.scene_override != "auto"
                else self.active_scene
            )
            candidates = [
                a
                for a in IDLE_MICRO_ACTIONS
                if (not self.compact_perch or a.get("perch_ok", True))
                and a["id"] != self._last_idle_action_id
            ] or list(IDLE_MICRO_ACTIONS)
            weights = [
                max(
                    0.05,
                    float(a["time_weights"].get(tod, 1.0))
                    * float(a["scene_weights"].get(scene, 1.0)),
                )
                for a in candidates
            ]
            chosen = random.choices(candidates, weights=weights, k=1)[0]

        self.idle_action = str(chosen["id"])
        self._last_idle_action_id = self.idle_action
        self._idle_action_start = self.t
        self._idle_action_dur = max(0.8, float(chosen["duration_sec"]))
        self.idle_action_progress = 0.0
        self._idle_double_blink_done = False
        self._next_idle_action_at = self.t + self._idle_action_dur + 7.5 + random.random() * 6.5

        pose = chosen.get("pose") or {}
        if pose.get("double_blink"):
            self.blink_start = self.t
            self._double_blink_pending_at = self.t + 0.24
        if pose.get("prop") == "star":
            self.spawn_sparkles(self.anchor_head[0] - 85.0, self.anchor_head[1] + 55.0, count=6, speed=40.0)
        elif pose.get("tail_play"):
            self.spawn_sparkles(self.anchor_tail[0], self.anchor_tail[1], count=5, speed=38.0)

        if whisper:
            wtxt = chosen["whisper_en"] if self._resolved_lang() == "en" else chosen["whisper_zh"]
            self.set_whisper(str(wtxt), min(3.4, self._idle_action_dur), "happy" if pose.get("happy") else "cozy")
        if pose.get("tail_play"):
            self.tail_wag_boost_until = max(self.tail_wag_boost_until, self.t + self._idle_action_dur)
        return self.idle_action

    def _resolved_lang(self) -> str:
        return resolve_language(self.language)

    def _tr(self, zh: str, en: str) -> str:
        return en if self._resolved_lang() == "en" else zh

    def set_language(self, lang: str) -> None:
        if lang in VALID_LANGUAGES:
            self.language = lang

    def set_mouse_tracking(self, enabled: bool) -> None:
        self.mouse_tracking = bool(enabled)
        if not self.mouse_tracking:
            self.set_target_gaze(0.0, 0.0)
            self.proximity_chase_until = -10.0
            self.mouse_active_until = -10.0
            self.mouse_click_flash = 0.0

    def trigger_cute_fist_pose(self, duration_sec: float = 3.2) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.cute_fists_until = max(self.cute_fists_until, self.t + max(1.0, float(duration_sec)))
        self.happy_until = max(self.happy_until, self.cute_fists_until)
        self.cheek_l_spring.vel += 65.0
        self.cheek_r_spring.vel += 65.0
        self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1] + 24.0, count=8, speed=46.0)
        self.set_whisper(self._tr("举高双拳给主人加油打气喵 (ง •̀_•́)ง ✨", "Both fists up! Cheering you on nya (ง •̀_•́)ง ✨"), 3.0, "happy")

    def trigger_starlight_fish_feast(self) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.fish_phase = "portal"
        self.fish_elapsed = 0.0
        self.fish_progress = 0.0
        self.fish_bites = 0
        self.fish_crumbs = []
        self._fish_bloom_triggered = False
        self.happy_until = max(self.happy_until, self.t + 3.8)
        self.spawn_sparkles(self.anchor_head[0] + 90.0, self.anchor_head[1] - 40.0, count=7, speed=48.0)
        self.set_whisper(self._tr("哇喵！星光传送门召唤出香喷喷小鱼干啦 ✨🐟", "Yay nya! A starry portal summoned crispy fish treats ✨🐟"), 3.4, "happy")

    def set_fish_feast_snapshot(self, phase: str, progress: float = 0.5) -> None:
        p = max(0.0, min(1.0, float(progress)))
        if phase == "portal":
            self.fish_elapsed = p * 0.70
        elif phase == "glide":
            self.fish_elapsed = 0.70 + p * 0.80
        elif phase == "munch":
            self.fish_elapsed = 1.50 + p * 1.40
        elif phase == "bloom":
            self.fish_elapsed = 2.90 + p * 0.90
        else:
            self.fish_phase = "none"
            self.fish_elapsed = 0.0
            self.fish_progress = 0.0
            self.fish_bites = 0
            self.fish_crumbs = []
            return
        self._sync_fish_feast_state(trigger_events=False)

    def _sync_fish_feast_state(self, *, trigger_events: bool) -> None:
        el = self.fish_elapsed
        if el < 0.70:
            self.fish_phase = "portal"
            self.fish_progress = max(0.0, min(1.0, el / 0.70))
            self.fish_bites = 0
        elif el < 1.50:
            self.fish_phase = "glide"
            self.fish_progress = max(0.0, min(1.0, (el - 0.70) / 0.80))
            self.fish_bites = 0
        elif el < 2.90:
            self.fish_phase = "munch"
            self.fish_progress = max(0.0, min(1.0, (el - 1.50) / 1.40))
            self.fish_bites = min(3, int(self.fish_progress * 3.4))
            self.happy_until = max(self.happy_until, self.t + 0.5)
        elif el < 3.80:
            self.fish_phase = "bloom"
            self.fish_progress = max(0.0, min(1.0, (el - 2.90) / 0.90))
            self.fish_bites = 3
            if trigger_events and not self._fish_bloom_triggered:
                self._fish_bloom_triggered = True
                self.tail_wag_boost_until = max(self.tail_wag_boost_until, self.t + 2.2)
                self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1] - 10.0, count=10, speed=54.0)
                self.set_whisper(self._tr("嚼嚼嚼~ 星光小鱼干能量补满，继续冲刺喵 ✨", "Crunch munch~ Starlight fish recharge complete nya ✨"), 2.8, "happy")
        else:
            self.fish_phase = "none"
            self.fish_elapsed = 0.0
            self.fish_progress = 0.0
            self.fish_bites = 0
            self.fish_crumbs = []

    def set_target_gaze(self, nx: float, ny: float) -> None:
        self.target_look_x = max(-1.0, min(1.0, float(nx)))
        self.target_look_y = max(-1.0, min(1.0, float(ny)))

    def spawn_sparkles(self, x: float, y: float, count: int = 5, *, speed: float = 42.0) -> None:
        sx, sy = float(x), float(y)
        mid_x = float(getattr(self, "mid_x", 500.0))
        crown_y = float(getattr(self, "crown_y", 160.0))
        desk_cut_y = float(getattr(self, "desk_cut_y", 724.0))
        in_excl = abs(sx - mid_x) < 145.0 and (crown_y - 16.0) < sy < (desk_cut_y - 10.0)
        for i in range(count):
            ang = -math.pi * 0.5 + (i - (count - 1) * 0.5) * 0.58 + (random.random() - 0.5) * 0.3
            sp = speed * (0.68 + random.random() * 0.6)
            side_dir = -1.0 if (sx < mid_x - 4.0 or (abs(sx - mid_x) <= 4.0 and i % 2 == 0)) else 1.0
            if in_excl:
                if sy <= crown_y + 48.0:
                    px = mid_x + side_dir * (40.0 + random.random() * 120.0)
                    py = crown_y - 24.0 - random.random() * 22.0
                else:
                    px = mid_x + side_dir * (150.0 + random.random() * 32.0)
                    py = _clamp(sy + (random.random() - 0.5) * 42.0, crown_y - 10.0, desk_cut_y - 14.0)
            else:
                px, py = sx, sy
            out_dir = -1.0 if px < mid_x else 1.0
            vx = abs(math.cos(ang) * sp) * out_dir
            vy = math.sin(ang) * sp - 14.0
            if abs(px - mid_x) < 145.0 and py <= crown_y - 16.0 and vy > -4.0:
                vy = -abs(vy) - 10.0
            self.sparkles.append(
                SparkleParticle(
                    x=px,
                    y=py,
                    vx=vx,
                    vy=vy,
                    size=9.5 + random.random() * 8.5,
                    rot=random.random() * math.pi,
                    palette=i % 3,
                    dur=0.65 + random.random() * 0.28,
                )
            )
        if len(self.sparkles) > 36:
            del self.sparkles[: len(self.sparkles) - 36]

    def set_focus_mode(self, enabled: bool) -> None:
        self.focus_mode = bool(enabled)
        if self.focus_mode:
            self._cancel_idle_action()
            self.whisper_until = -10.0

    def set_whisper(self, text: str, duration_sec: float = 3.2, kind: str = "normal", *, force: bool = False) -> None:
        if self.focus_mode and not force:
            return
        self.whisper_text = text
        self.whisper_kind = kind
        self._whisper_started_at = self.t
        self.whisper_until = self.t + max(0.5, float(duration_sec))

    def set_owner_style_profile(self, profile: dict[str, Any] | None) -> None:
        self.owner_style_profile = dict(profile) if isinstance(profile, dict) else None

    def _pick_persona_line(self, scene: str, **vars_map: Any) -> str:
        prof = getattr(self, "owner_style_profile", None)
        if not isinstance(prof, dict) or not prof.get("enabled"):
            return ""
        custom_map = prof.get("customLines")
        if not isinstance(custom_map, dict):
            return ""
        pool = tuple(str(x).strip() for x in (custom_map.get(scene) or ()) if str(x or "").strip())
        if not pool:
            return ""
        chosen = self._pick_next_quote(f"persona:{scene}", pool)
        if vars_map:
            for k, v in vars_map.items():
                chosen = chosen.replace(f"{{{k}}}", str(v))
        return chosen

    def set_mirrored_whisper(self, text: str, duration_sec: float = 3.2, kind: str = "normal") -> None:
        from pet_owner_style import format_owner_mirrored_whisper
        styled = format_owner_mirrored_whisper(
            text,
            getattr(self, "owner_style_profile", None),
            lang=self._resolved_lang(),
            kind=kind,
        )
        self.set_whisper(styled, duration_sec, kind)

    def set_expression(self, mode: str, duration_sec: float = 8.0, whisper: str = "") -> None:
        self.expression_override = mode if mode in VALID_EXPRESSIONS else "auto"
        self.expression_until = self.t + max(1.0, float(duration_sec)) if self.expression_override != "auto" else -10.0
        if self.expression_override in ("happy", "starry"):
            self.happy_until = max(self.happy_until, self.t + float(duration_sec))
            self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1], count=6)
        if whisper:
            self.set_whisper(whisper, min(3.4, duration_sec))

    def start_entrance(self) -> None:
        """Start the 3.65s startup choreography from empty chair -> walk in -> sit bounce -> zoom in -> live."""
        self._entrance_active = True
        self.entrance_elapsed = 0.0
        self.entrance_phase = "empty_chair"
        self.cat_visible = False
        self.entrance_offset_x = 360.0
        self.entrance_hop_y = 0.0
        self._entrance_triggered_walk = False
        self._entrance_triggered_sit = False
        self._entrance_triggered_zoom = False
        self.last_activity_at = self.t
        self.set_camera_preset("full", instant=True)

    def skip_entrance(self) -> None:
        """Jump straight to steady live state."""
        self._entrance_active = False
        self.entrance_elapsed = 3.65
        self.entrance_phase = "live"
        self.cat_visible = True
        self.entrance_offset_x = 0.0
        self.entrance_hop_y = 0.0
        self._entrance_triggered_walk = True
        self._entrance_triggered_sit = True
        self._entrance_triggered_zoom = True

    def set_entrance_snapshot(self, phase: str, progress: float = 0.5) -> None:
        """Jump directly to a deterministic entrance phase & normalized progress [0..1] for QA/tests."""
        p = max(0.0, min(1.0, float(progress)))
        if phase == "empty_chair":
            self._entrance_active = True
            self.entrance_elapsed = p * 0.64
            self._entrance_triggered_walk = False
            self._entrance_triggered_sit = False
            self._entrance_triggered_zoom = False
            self.set_camera_preset("full", instant=True)
            self._sync_entrance_state(trigger_events=False)
        elif phase == "walk_in":
            self._entrance_active = True
            self.entrance_elapsed = 0.65 + p * 1.49
            self._entrance_triggered_walk = False
            self._entrance_triggered_sit = False
            self._entrance_triggered_zoom = False
            self.set_camera_preset("full", instant=True)
            self._sync_entrance_state(trigger_events=True)
        elif phase == "sit_bounce":
            self._entrance_active = True
            self.entrance_elapsed = 2.15 + p * 0.59
            self._entrance_triggered_walk = True
            self._entrance_triggered_sit = False
            self._entrance_triggered_zoom = False
            self.set_camera_preset("full", instant=True)
            self._sync_entrance_state(trigger_events=True)
        elif phase == "zoom_in":
            self._entrance_active = True
            self.entrance_elapsed = 2.75 + p * 0.89
            self._entrance_triggered_walk = True
            self._entrance_triggered_sit = True
            self._entrance_triggered_zoom = False
            full_cam = self.cameras.get("full", {"scale": 1.0, "centerX": 512.0, "centerY": 520.0})
            half_cam = self.cameras.get("half", {"scale": 1.54, "centerX": 470.0, "centerY": 348.0})
            self._sync_entrance_state(trigger_events=True)
            self.cur_scale = float(full_cam["scale"]) + (float(half_cam["scale"]) - float(full_cam["scale"])) * p
            self.cur_cx = float(full_cam["centerX"]) + (float(half_cam["centerX"]) - float(full_cam["centerX"])) * p
            self.cur_cy = float(full_cam["centerY"]) + (float(half_cam["centerY"]) - float(full_cam["centerY"])) * p
        else:
            self.skip_entrance()

    def _sync_entrance_state(self, *, trigger_events: bool) -> None:
        e = self.entrance_elapsed
        if e < 0.65:
            self.entrance_phase = "empty_chair"
            self.cat_visible = False
            self.entrance_offset_x = 360.0
            self.entrance_hop_y = 0.0
            self.walk_stride_phase = 0.0
            self.hip_sway = 0.0
            self.arm_swing = 0.0
        elif e < 2.15:
            self.entrance_phase = "walk_in"
            self.cat_visible = True
            p = max(0.0, min(1.0, (e - 0.65) / 1.50))
            ease = 1.0 - (1.0 - p) ** 3
            self.entrance_offset_x = 360.0 * (1.0 - ease)
            self.entrance_hop_y = -abs(math.sin(p * math.pi * 4.0)) * 26.0
            self.walk_stride_phase = (p * 4.0) % 1.0
            stride_wave = math.sin(p * math.pi * 4.0)
            self.hip_sway = stride_wave * 6.5
            self.arm_swing = stride_wave * 18.0
            if trigger_events and not self._entrance_triggered_walk:
                self._entrance_triggered_walk = True
                self.last_activity_at = self.t
                self.happy_until = max(self.happy_until, self.t + 1.5)
                self.set_whisper("喵呜~ 主人回来啦！本猫先去坐上电竞椅开工喵 ✨", 2.8, "happy")
        elif e < 2.75:
            self.entrance_phase = "sit_bounce"
            self.cat_visible = True
            self.entrance_offset_x = 0.0
            self.entrance_hop_y = 0.0
            self.walk_stride_phase = 0.0
            self.hip_sway = 0.0
            self.arm_swing = 0.0
            if trigger_events and not self._entrance_triggered_sit:
                self._entrance_triggered_sit = True
                self.last_activity_at = self.t
                self.chair_bounce_spring.vel -= 150.0
                self.ahoge_spring.vel -= 95.0
                self.squash_y_spring.vel -= 1.5
                self.squash_x_spring.vel += 1.2
                self.spawn_sparkles(
                    self.anchor_head[0] + 12.0,
                    self.anchor_head[1] + 92.0,
                    count=8,
                    speed=46.0,
                )
        elif e < 3.65:
            self.entrance_phase = "zoom_in"
            self.cat_visible = True
            self.entrance_offset_x = 0.0
            self.entrance_hop_y = 0.0
            self.walk_stride_phase = 0.0
            self.hip_sway = 0.0
            self.arm_swing = 0.0
            if trigger_events and not self._entrance_triggered_sit:
                self._entrance_triggered_sit = True
                self.chair_bounce_spring.vel -= 150.0
            if trigger_events and not self._entrance_triggered_zoom:
                self._entrance_triggered_zoom = True
                self.set_camera_preset("compact_perch" if self.compact_perch else "half")
        else:
            self.entrance_phase = "live"
            self.cat_visible = True
            self.entrance_offset_x = 0.0
            self.entrance_hop_y = 0.0
            self.walk_stride_phase = 0.0
            self.hip_sway = 0.0
            self.arm_swing = 0.0
            self._entrance_active = False
            if trigger_events and not self._entrance_triggered_zoom:
                self._entrance_triggered_zoom = True
                self.set_camera_preset("compact_perch" if self.compact_perch else "half")

    def set_milestone_stage(self, stage_dict: dict[str, Any]) -> None:
        if not isinstance(stage_dict, dict):
            return
        fallback = resolve_milestone_stage(0, override_id=stage_dict.get("id"))
        merged = dict(fallback)
        for key in ("id", "min_tokens", "name", "name_en", "head_scale", "body_scale", "ornament", "quote", "quote_en"):
            if key in stage_dict and stage_dict[key] is not None:
                merged[key] = stage_dict[key]
        self.milestone = merged

    def trigger_evolution_flash(self) -> None:
        self.evolution_flash = 1.0
        self.last_activity_at = self.t
        self.happy_until = max(self.happy_until, self.t + 3.2)
        self.ahoge_spring.vel -= 155.0
        self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1] - 10.0, count=14, speed=64.0)
        is_en = self._resolved_lang() == "en"
        quote = str((self.milestone.get("quote_en") if is_en else None) or self.milestone.get("quote") or self._tr("成长里程碑达成喵 ✨", "Milestone reached nya ✨"))
        self.set_whisper(quote, 3.8, "happy")

    def set_scene_override(self, scene: str) -> None:
        if scene in VALID_SCENES:
            self.scene_override = scene

    def set_active_scene(self, scene: str) -> None:
        if scene in VALID_SCENES and scene != "auto":
            self.active_scene = scene

    def set_squeezed(self, flag: bool, quote: str | None = None) -> None:
        next_flag = bool(flag)
        was_squeezed = self.squeezed
        self.squeezed = next_flag
        if next_flag:
            if quote is not None:
                self.squeeze_quote = str(quote)
                self.set_whisper(self.squeeze_quote, 4.0, "cozy")
                self.last_activity_at = self.t
            elif not was_squeezed or not self.squeeze_quote:
                self.squeeze_quote = SQUEEZE_QUOTES[self._squeeze_quote_idx % len(SQUEEZE_QUOTES)]
                self._squeeze_quote_idx += 1
                self.set_whisper(self.squeeze_quote, 4.0, "cozy")
                self.last_activity_at = self.t
        elif was_squeezed:
            self.chair_bounce_spring.vel -= 110.0
            self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1], count=6, speed=42.0)
            self.set_whisper(
                self._tr(
                    "呼喵~ 终于回到电竞椅上啦！伸个懒腰继续陪主人喵 ✨",
                    "Phew nya~ Back in my gaming chair! Stretching out to keep coding with you ✨",
                ),
                2.8,
                "happy",
            )

    def get_keys_per_5s(self) -> int:
        cutoff = self.t - 5.0
        self._key_press_timestamps = [ts for ts in self._key_press_timestamps if ts >= cutoff]
        return len(self._key_press_timestamps)

    def get_wpm(self) -> int:
        return int(round(self.get_keys_per_5s() * 12.0 / 5.0))

    def notify_mouse_click(self) -> None:
        if not self.mouse_tracking or self.squeezed or self.compact_perch or self.goodnight_phase != "none":
            return
        self.mouse_active_until = max(self.mouse_active_until, self.t + 1.8)
        self.mouse_click_flash = 1.0
        self.last_activity_at = self.t
        _rot, _dy, mx, my = compute_mouse_arm_transform(self.mouse_sweep_x, self.mouse_sweep_y, 1.0)
        self.spawn_sparkles(mx, my, count=5, speed=44.0)

    def _pick_next_quote(self, key: str, quotes: tuple[str, ...]) -> str:
        bag = self._quote_bags.get(key)
        if not bag:
            bag = list(quotes)
            random.shuffle(bag)
            if len(bag) > 1 and bag[-1] == self._last_picked_quote.get(key):
                bag[0], bag[-1] = bag[-1], bag[0]
            self._quote_bags[key] = bag
        chosen = bag.pop()
        self._last_picked_quote[key] = chosen
        return chosen

    def trigger_headpat(self) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.headpat_until = self.t + 2.4
        self.happy_until = max(self.happy_until, self.t + 2.4)
        self.bangs_y_spring.vel += 75.0
        self.bangs_x_spring.vel += 25.0
        self.ahoge_spring.vel -= 60.0
        self.spawn_sparkles(512.0, 130.0, count=7, speed=48.0)
        pool = HEADPAT_QUOTES_EN if self._resolved_lang() == "en" else HEADPAT_QUOTES
        line = self._pick_persona_line("headpat") or self._pick_next_quote("headpat", pool)
        self.set_whisper(line, 2.8, "happy")

    def trigger_belly_pet(self) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.belly_pet_until = self.t + 2.6
        self.belly_spring.vel -= 160.0
        cx, cy = self.belly_center
        self.spawn_sparkles(cx, cy, count=8, speed=46.0)
        pool = BELLY_PET_QUOTES_EN if self._resolved_lang() == "en" else BELLY_PET_QUOTES
        line = self._pick_persona_line("bellyPet") or self._pick_next_quote("belly", pool)
        self.set_whisper(line, 3.0, "happy")

    def trigger_tail_pet(self) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.tail_pet_until = self.t + 2.4
        self.tail_wag_boost_until = max(self.tail_wag_boost_until, self.t + 2.4)
        for idx, sp_a in enumerate(self._tail_angle_springs):
            sp_a.vel += (0.85 + idx * 0.35) * (1.0 if idx % 2 == 0 else -1.0)
        self.spawn_sparkles(self.anchor_tail[0], self.anchor_tail[1], count=7, speed=46.0)
        pool = TAIL_PET_QUOTES_EN if self._resolved_lang() == "en" else TAIL_PET_QUOTES
        line = self._pick_persona_line("tailPet") or self._pick_next_quote("tail", pool)
        self.set_whisper(line, 2.8, "happy")

    def trigger_task_celebration(self, cost_usd: float) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.happy_until = max(self.happy_until, self.t + 2.6)
        self.ahoge_spring.vel -= 115.0
        self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1] - 6.0, count=8, speed=52.0)
        custom_tc = self._pick_persona_line("taskComplete", cost=f"${cost_usd:.2f}" if cost_usd > 0 else "")
        if custom_tc:
            self.set_whisper(custom_tc, 4.5, "happy")

    def trigger_cursor_pounce(self, side: str = "left", *, whisper: bool = True) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.chase_until = max(self.chase_until, self.t + 1.6)
        self.claw_slash_start = self.t
        self.claw_slash_side = "right" if side == "right" else "left"
        self.ahoge_spring.vel -= 110.0
        if self.claw_slash_side == "right":
            self.spawn_sparkles(self.anchor_right_hand[0], self.anchor_right_hand[1], count=5, speed=46.0)
        else:
            self.spawn_sparkles(self.anchor_left_hand[0], self.anchor_left_hand[1], count=5, speed=46.0)
        if whisper:
            self.set_whisper(self._tr("盯——那个发光小箭头别想跑喵！", "Target locked—that glowing cursor won't escape nya!"), 2.8, "happy")

    def trigger_cursor_dizzy(self) -> None:
        self._cancel_idle_action()
        self.last_activity_at = self.t
        self.dizzy_until = self.t + 3.2
        self._cursor_spin_rad = 0.0
        self._cursor_fast_sec = 0.0
        self.ahoge_spring.vel += 140.0
        self.lock_l_spring.vel -= 90.0
        self.lock_r_spring.vel += 90.0
        self.spawn_sparkles(self.anchor_head[0], self.anchor_head[1] - 18.0, count=6, speed=44.0)
        self.set_whisper(self._tr("呜喵…眼睛变成圈圈、头顶星星都在转啦，耳朵也跟着晕乎乎喵 💫", "Whoa nya... spiral eyes, orbiting stars and wobbly ears 💫"), 3.2, "normal")

    def trigger_part_hit(self, part_id: str) -> str:
        """Apply strict localized spring/particle response for one of the 14 fine-grained zones."""
        pid = str(part_id or "outside")
        if pid == "outside":
            return "outside"
        self._cancel_idle_action()
        self.last_activity_at = self.t
        quotes_map = PART_HIT_QUOTES_EN if self._resolved_lang() == "en" else PART_HIT_QUOTES_ZH

        if pid == "ahoge":
            self.ahoge_spring.vel -= 185.0
            self.ahoge_y_spring.vel -= 70.0
            self.happy_until = max(self.happy_until, self.t + 1.6)
            self.spawn_sparkles(506.0, 72.0, count=6, speed=42.0)
        elif pid == "star_hairpin":
            self.hairpin_spring.vel += 140.0
            self.happy_until = max(self.happy_until, self.t + 1.8)
            self.spawn_sparkles(646.0, 212.0, count=7, speed=46.0)
        elif pid == "ear_left":
            self.ear_l_spring.vel -= 160.0
            self.ear_blush_until = max(self.ear_blush_until, self.t + 1.8)
            self.spawn_sparkles(348.0, 66.0, count=5, speed=40.0)
        elif pid == "ear_right":
            self.ear_r_spring.vel += 160.0
            self.ear_blush_until = max(self.ear_blush_until, self.t + 1.8)
            self.spawn_sparkles(672.0, 66.0, count=5, speed=40.0)
        elif pid == "forehead_bangs":
            self.trigger_headpat()
            return pid
        elif pid == "cheek_left":
            self.cheek_l_spring.vel += 150.0
            self.happy_until = max(self.happy_until, self.t + 1.8)
            self.ear_blush_until = max(self.ear_blush_until, self.t + 1.8)
            self.spawn_sparkles(418.0, 360.0, count=6, speed=42.0)
        elif pid == "cheek_right":
            self.cheek_r_spring.vel += 150.0
            self.happy_until = max(self.happy_until, self.t + 1.8)
            self.ear_blush_until = max(self.ear_blush_until, self.t + 1.8)
            self.spawn_sparkles(606.0, 360.0, count=6, speed=42.0)
        elif pid == "hair_lock_left":
            self.lock_l_spring.vel -= 155.0
            self.lock_l_y_spring.vel += 40.0
            self.spawn_sparkles(345.0, 460.0, count=5, speed=38.0)
        elif pid == "hair_lock_right":
            self.lock_r_spring.vel += 155.0
            self.lock_r_y_spring.vel += 40.0
            self.spawn_sparkles(679.0, 460.0, count=5, speed=38.0)
        elif pid == "tail":
            self.trigger_tail_pet()
            return pid
        elif pid == "arm_left":
            self.arm_l_spring.vel += 140.0
            self.spawn_sparkles(356.0, 764.0, count=5, speed=36.0)
        elif pid == "arm_right":
            self.arm_r_spring.vel += 140.0
            self.spawn_sparkles(668.0, 764.0, count=5, speed=36.0)
        elif pid == "belly_torso":
            self.trigger_belly_pet()
            return pid
        elif pid == "keyboard_desk":
            self.kb_tap_spring.vel += 120.0
            self.spawn_sparkles(512.0, 845.0, count=6, speed=38.0)

        pool = quotes_map.get(pid)
        if pool:
            self.set_whisper(self._pick_next_quote(f"part_{pid}", pool), 2.6, "happy" if pid in ("ahoge", "star_hairpin", "cheek_left", "cheek_right") else "normal")
        return pid

    def set_cursor_stage_target(self, bx: float, by: float) -> None:
        self.cursor_target_bx = _clamp(float(bx), -320.0, 1344.0)
        self.cursor_target_by = _clamp(float(by), -240.0, 1264.0)

    def feed_cursor_motion(self, rel_x: float, rel_y: float, dt: float) -> None:
        safe_dt = float(dt)
        if safe_dt <= 0.0 or self.goodnight_phase != "none" or self.squeezed:
            return
        dist = math.hypot(rel_x, rel_y)
        if (
            self.mouse_tracking
            and self.is_hybrid_v6
            and not self.compact_perch
            and (self.t - self._last_right_typing_at) > 0.35
        ):
            self.mouse_active_until = max(self.mouse_active_until, self.t + 1.65)
            self.last_activity_at = self.t
        if (
            not self.is_hybrid_v6
            and self.t >= self.dizzy_until
            and (self.t - self.last_typing_at) >= 1.4
            and 60.0 <= dist <= 230.0
        ):
            self.proximity_chase_until = self.t + 1.8
            if rel_x > 28.0:
                self.claw_slash_side = "right"
            elif rel_x < -28.0:
                self.claw_slash_side = "left"
        elif dist > 250.0 or self.is_hybrid_v6:
            self.proximity_chase_until = min(self.proximity_chase_until, self.t)

        if dist > 340.0:
            self._cursor_prev_pos = (rel_x, rel_y)
            self._cursor_prev_angle = None
            self._cursor_fast_sec = max(0.0, self._cursor_fast_sec - safe_dt * 1.8)
            self._cursor_spin_rad *= max(0.0, 1.0 - safe_dt * 3.0)
            return

        ang = math.atan2(rel_y, rel_x)
        if self._cursor_prev_pos is not None:
            px, py = self._cursor_prev_pos
            speed = math.hypot(rel_x - px, rel_y - py) / max(0.004, safe_dt)
            if dist <= 280.0 and speed >= 520.0:
                self._cursor_fast_sec += safe_dt
            else:
                self._cursor_fast_sec = max(0.0, self._cursor_fast_sec - safe_dt * 1.4)

            if self._cursor_fast_sec >= 0.18:
                self.chase_until = max(self.chase_until, self.t + 1.6)
                self.last_activity_at = self.t
                if (self.t - self.claw_slash_start) >= 0.55 and self.t >= self.dizzy_until:
                    self.trigger_cursor_pounce("right" if rel_x > 25.0 else "left", whisper=True)

            if dist <= 290.0 and self._cursor_prev_angle is not None:
                d_ang = (ang - self._cursor_prev_angle + math.pi) % (2.0 * math.pi) - math.pi
                if speed >= 220.0:
                    self._cursor_spin_rad += d_ang
                else:
                    self._cursor_spin_rad *= max(0.0, 1.0 - safe_dt * 2.5)
                if abs(self._cursor_spin_rad) >= 4.2 * math.pi and self.t >= self.dizzy_until:
                    self.trigger_cursor_dizzy()
            else:
                self._cursor_spin_rad *= max(0.0, 1.0 - safe_dt * 2.5)

        self._cursor_prev_pos = (rel_x, rel_y)
        self._cursor_prev_angle = ang

    def trigger_bug_swat(self, error_hint: str = "") -> None:
        self.last_activity_at = self.t
        self.bug_phase = "spot"
        self.bug_elapsed = 0.0
        self.bug_progress = 0.0
        self.bug_x = self._bug_home[0]
        self.bug_y = self._bug_home[1]
        self.bug_error_hint = str(error_hint or "").strip()
        self._bug_slap_triggered = False
        self._bug_victory_triggered = False
        self.ahoge_spring.vel -= 120.0
        self.set_whisper(self._tr("嗅嗅…有讨厌的红虫子钻进键盘区了喵！站住别跑！", "Sniff sniff... spotted a sneaky red bug on the desk nya!"), 2.2, "normal")

    def set_bug_swat_snapshot(
        self, phase: str, progress: float = 0.5, error_hint: str = ""
    ) -> None:
        p = max(0.0, min(1.0, float(progress)))
        self.bug_error_hint = str(error_hint or "")
        if phase == "spot":
            self.bug_elapsed = p * 1.05
        elif phase == "slap":
            self.bug_elapsed = 1.05 + p * 0.50
        elif phase == "victory":
            self.bug_elapsed = 1.55 + p * 1.85
        else:
            self.bug_phase = "none"
            self.bug_elapsed = 0.0
            self.bug_progress = 0.0
            return
        self._sync_bug_swat_state(trigger_events=False)

    def _sync_bug_swat_state(self, *, trigger_events: bool) -> None:
        el = self.bug_elapsed
        if el < 1.05:
            self.bug_phase = "spot"
            self.bug_progress = max(0.0, min(1.0, el / 1.05))
            self.bug_x = self._bug_home[0] + math.sin(el * 9.5) * 42.0
            self.bug_y = self._bug_home[1] + math.cos(el * 6.8) * 9.0
        elif el < 1.55:
            if trigger_events and not self._bug_slap_triggered:
                self._bug_slap_triggered = True
                self.right_tap_pulse = 1.0
                self.spawn_sparkles(self.bug_x, self.bug_y, count=7, speed=46.0)
            self.bug_phase = "slap"
            self.bug_progress = max(0.0, min(1.0, (el - 1.05) / 0.50))
        elif el < 3.40:
            if trigger_events and not self._bug_victory_triggered:
                self._bug_victory_triggered = True
                self.happy_until = max(self.happy_until, self.t + 2.0)
                self.spawn_sparkles(self.bug_x, self.bug_y - 10.0, count=9, speed=52.0)
                self.set_whisper(
                    "啪叽！抓到一只偷溜出来的 Bug 喵 ✨ 主人别慌，我们一条一条收拾掉喵~",
                    3.2,
                    "happy",
                )
            self.bug_phase = "victory"
            self.bug_progress = max(0.0, min(1.0, (el - 1.55) / 1.85))
        else:
            self.bug_phase = "none"
            self.bug_elapsed = 0.0
            self.bug_progress = 0.0

    def record_work_activity(self, dt: float) -> None:
        idle_sec = self.t - self.last_activity_at
        if idle_sec < 60.0:
            self.active_work_sec += max(0.0, float(dt))
        elif idle_sec >= 300.0:
            self.active_work_sec = 0.0

    def start_goodnight_ritual(self, today_summary: dict[str, Any] | None = None) -> None:
        self.goodnight_summary = dict(
            today_summary
            if isinstance(today_summary, dict)
            else {"task_count": 0, "total_tokens": 0, "total_cost_usd": 0.0}
        )
        self.goodnight_elapsed = 0.0
        self.goodnight_phase = "recap"
        self.goodnight_alpha = 1.0
        self.goodnight_finished = False
        self._goodnight_wave_whispered = False
        n = int(self.goodnight_summary.get("task_count", 0))
        self.set_whisper(
            f"今天主人超厉害的喵！一起拿下了 {n} 次任务喵 ✨ 剩下的明天再战喵~",
            2.4,
            "happy",
        )

    def cancel_goodnight(self) -> None:
        self.goodnight_phase = "none"
        self.goodnight_elapsed = 0.0
        self.goodnight_alpha = 1.0
        self.goodnight_finished = False
        self._goodnight_wave_whispered = False

    def set_goodnight_snapshot(
        self,
        phase: str,
        progress: float = 0.5,
        today_summary: dict[str, Any] | None = None,
    ) -> None:
        if isinstance(today_summary, dict):
            self.goodnight_summary = dict(today_summary)
        p = max(0.0, min(1.0, float(progress)))
        if phase == "recap":
            self.goodnight_elapsed = p * 1.8
        elif phase == "lantern_wave":
            self.goodnight_elapsed = 1.8 + p * 1.5
        elif phase == "fade_out":
            self.goodnight_elapsed = 3.3 + p * 0.9
        elif phase == "done":
            self.goodnight_elapsed = 4.25
        else:
            self.cancel_goodnight()
            return
        self._sync_goodnight_state(trigger_events=False)

    def _sync_goodnight_state(self, *, trigger_events: bool) -> None:
        el = self.goodnight_elapsed
        if el < 1.8:
            self.goodnight_phase = "recap"
            self.goodnight_alpha = 1.0
            self.goodnight_finished = False
        elif el < 3.3:
            if trigger_events and not self._goodnight_wave_whispered:
                self._goodnight_wave_whispered = True
                self.happy_until = max(self.happy_until, self.t + 2.4)
                night_line = self._pick_persona_line("nightCompanion") or self._tr("星光盖章！明天见，晚安好梦喵 🌙✨", "Starlight stamp! Sweet dreams, see you tomorrow nya 🌙✨")
                self.set_whisper(night_line, 3.0, "cozy")
            self.goodnight_phase = "lantern_wave"
            self.goodnight_alpha = 1.0
            self.goodnight_finished = False
        elif el < 4.2:
            self.goodnight_phase = "fade_out"
            p = max(0.0, min(1.0, (el - 3.3) / 0.9))
            self.goodnight_alpha = 1.0 - p
            self.goodnight_finished = False
        else:
            self.goodnight_phase = "done"
            self.goodnight_alpha = 0.0
            self.goodnight_finished = True

    def _apply_key_codes(
        self, codes: set[str] | list[str], *, valid_map: dict[str, dict[str, Any]]
    ) -> list[str]:
        next_set = {c for c in codes if c in valid_map}
        newly_pressed: list[str] = []

        for code in list(self.extended_pressed_codes - next_set):
            self.extended_pressed_codes.discard(code)
            self.pressed_codes.discard(code)
            for tr in reversed(self.trails):
                if tr.code == code and tr.end_t is None:
                    tr.end_t = self.t
                    break

        for code in sorted(next_set - self.extended_pressed_codes):
            self.extended_pressed_codes.add(code)
            if code in KEY_BY_CODE:
                self.pressed_codes.add(code)
            self._cancel_idle_action()
            newly_pressed.append(code)
            meta = valid_map[code]
            side = meta["side"]
            if side == "space":
                self._space_hand_toggle = not self._space_hand_toggle
                self._space_active_side = "right" if self._space_hand_toggle else "left"
                active_side = self._space_active_side
            else:
                active_side = "right" if side == "right" else "left"

            if "u" in meta and "v" in meta and len(self.desk_kb_quad) == 4:
                key_pt = get_keycap_stage_pos(self.desk_kb_quad, code, active_side)
            else:
                home = self.arm_kinematics["R" if active_side == "right" else "L"]["keyboardHome"]
                key_pt = (float(home[0]), float(home[1]))
            self._key_press_start[code] = self.t
            if active_side == "right":
                self._right_key_target = key_pt
                self._right_tap_code = code
                self._right_active_key_code = code
                self._right_tap_start_t = self.t
                self._right_linger_until = max(self._right_linger_until, self.t + 0.55)
                self._last_right_typing_at = self.t
                self.mouse_active_until = min(self.mouse_active_until, self.t)
            else:
                self._left_key_target = key_pt
                self._left_tap_code = code
                self._left_active_key_code = code
                self._left_tap_start_t = self.t
                self._left_linger_until = max(self._left_linger_until, self.t + 0.55)
            self.hit_counts[code] = self.hit_counts.get(code, 0) + 1
            self.total_presses += 1
            self.last_activity_at = self.t
            self.last_typing_at = self.t
            self.last_typed_side = active_side
            self._last_typed_code_by_side[active_side] = code
            self.proximity_chase_until = -10.0
            self._key_press_timestamps.append(self.t)
            self.trails.append(KeyTrailItem(code=code, side=side, start_t=self.t - 0.035))
            if len(self.trails) > 30:
                del self.trails[0]

            # Privacy: never retain or display plaintext typed character sequences in memory.
            self.recent_typed_text = ""

            if active_side == "right":
                self.right_tap_pulse = 1.0
                self.right_tap_hold_until = max(self.right_tap_hold_until, self.t + 0.20)
                self.spawn_sparkles(key_pt[0], key_pt[1], count=3, speed=34.0)
            else:
                self.left_tap_pulse = 1.0
                self.left_tap_hold_until = max(self.left_tap_hold_until, self.t + 0.20)
                self.spawn_sparkles(key_pt[0], key_pt[1], count=3, speed=34.0)

            slot = len(self.key_bubbles) % 3
            self.key_bubbles.append(
                KeyBubblePop(
                    label=meta["label"],
                    side=side,
                    start_t=self.t,
                    x_norm=(0.24 + slot * 0.08) if side != "right" else (0.43 + slot * 0.05),
                    y_norm=0.45,
                )
            )
            if len(self.key_bubbles) > 10:
                del self.key_bubbles[0]

            # Typing streak detection
            if self.t - self._last_key_down_t <= 0.75:
                self._streak_count += 1
            else:
                self._streak_count = 1
            self._last_key_down_t = self.t
            if self._streak_count >= 16:
                self.tail_wag_boost_until = max(self.tail_wag_boost_until, self.t + 2.4)
                if self.t - self._last_streak_whisper_t > 12.0:
                    self._last_streak_whisper_t = self.t
                    self.happy_until = max(self.happy_until, self.t + 1.8)
                    burst_line = self._pick_persona_line("typingBurst") or self._tr("哇喵~ 主人手速起飞啦，本猫摇尾巴给你应援喵 ✨", "Whoa nya~ Typing streak on fire! Wagging my tail to cheer you on ✨")
                    self.set_whisper(burst_line, 2.6, "happy")

        self.desk_active_keys = sorted(self.extended_pressed_codes)
        self.left_down = any(
            (s := (DESK_KEY_BY_CODE.get(c) or KEY_BY_CODE[c])["side"]) == "left"
            or (s == "space" and self._space_active_side == "left")
            for c in self.extended_pressed_codes
        )
        self.right_down = any(
            (s := (DESK_KEY_BY_CODE.get(c) or KEY_BY_CODE[c])["side"]) == "right"
            or (s == "space" and self._space_active_side == "right")
            for c in self.extended_pressed_codes
        )
        return newly_pressed

    def apply_pressed_codes(self, codes: set[str] | list[str]) -> list[str]:
        return self._apply_key_codes(codes, valid_map=KEY_BY_CODE)

    def apply_extended_pressed_codes(self, codes: set[str] | list[str]) -> list[str]:
        return self._apply_key_codes(codes, valid_map=DESK_KEY_BY_CODE)

    def get_camera_projection(self, canvas_w: float, canvas_h: float) -> tuple[float, float, float, float]:
        """Return (scale_px_x, scale_px_y, cx_base, cy_base) matching live2dRig.js aspect logic."""
        safe_w = max(1.0, float(canvas_w))
        safe_h = max(1.0, float(canvas_h))
        aspect = safe_w / safe_h
        zoom_y = self.cur_scale
        zoom_x = zoom_y / max(0.35, aspect)
        return zoom_x, zoom_y, self.cur_cx, self.cur_cy

    def base_to_widget(self, bx: float, by: float, canvas_w: float, canvas_h: float) -> tuple[float, float]:
        zoom_x, zoom_y, cx, cy = self.get_camera_projection(canvas_w, canvas_h)
        ndc_x = ((bx - cx) / 512.0) * zoom_x
        ndc_y = ((by - cy) / 512.0) * zoom_y
        wx = (ndc_x * 0.5 + 0.5) * canvas_w
        wy = (ndc_y * 0.5 + 0.5) * canvas_h
        return wx, wy

    def widget_to_base_norm(self, wx: float, wy: float, canvas_w: float, canvas_h: float) -> tuple[float, float]:
        safe_w = max(1.0, float(canvas_w))
        safe_h = max(1.0, float(canvas_h))
        zoom_x, zoom_y, cx, cy = self.get_camera_projection(safe_w, safe_h)
        ndc_x = (wx / safe_w) * 2.0 - 1.0
        ndc_y = (wy / safe_h) * 2.0 - 1.0
        bx = cx + (ndc_x * 512.0) / max(0.01, zoom_x)
        by = cy + (ndc_y * 512.0) / max(0.01, zoom_y)
        return bx / self.base_w, by / self.base_h

    def hit_test_part(self, wx: float, wy: float, canvas_w: float, canvas_h: float) -> str:
        """Match fine-grained hit zones after inverse milestone scaling & head translation."""
        bnx, bny = self.widget_to_base_norm(wx, wy, canvas_w, canvas_h)
        bx = bnx * self.base_w
        by = bny * self.base_h
        hs = max(0.35, float(self.milestone.get("head_scale", 1.0)))
        bs = max(0.35, float(self.milestone.get("body_scale", 1.0)))
        neck_x, neck_y = self.neck_anchor
        hip_x, hip_y = self.hip_anchor
        neck_shift_y = (neck_y - hip_y) * (bs - 1.0)

        # Invert head transform: (neck + (raw - neck)*hs + head_tx/ty + neck_shift_y) -> raw
        hbx = (neck_x + ((bx - self._last_head_tx) - neck_x) / hs) / self.base_w
        hby = (neck_y + ((by - self._last_head_ty - neck_shift_y) - neck_y) / hs) / self.base_h
        # Invert body transform: (hip + (raw - hip)*bs) -> raw
        ubx = (hip_x + (bx - hip_x) / bs) / self.base_w
        uby = (hip_y + (by - hip_y) / bs) / self.base_h

        has_custom_zones = "partHitZones" in self.manifest
        for part_id, (x0, y0, x1, y1), space in self.part_hit_zones:
            if part_id == "keyboard_desk" and self.compact_perch:
                continue
            if not has_custom_zones:
                if part_id == "tail":
                    x0, y0, x1, y1 = self.tail_region
                elif part_id == "belly_torso":
                    x0, y0, x1, y1 = self.belly_region
            tx, ty = (hbx, hby) if space == "head" else ((ubx, uby) if space == "body" else (bnx, bny))
            if x0 <= tx <= x1 and y0 <= ty <= y1:
                return part_id
        return "outside"

    def hit_test_region(self, wx: float, wy: float, canvas_w: float, canvas_h: float) -> str:
        part = self.hit_test_part(wx, wy, canvas_w, canvas_h)
        region = PART_TO_LEGACY_REGION.get(part, "outside")
        if region == "outside":
            bnx, bny = self.widget_to_base_norm(wx, wy, canvas_w, canvas_h)
            bs = max(0.35, float(self.milestone.get("body_scale", 1.0)))
            hs = max(0.35, float(self.milestone.get("head_scale", 1.0)))
            neck_x, neck_y = self.neck_anchor
            hip_x, hip_y = self.hip_anchor
            neck_shift_y = (neck_y - hip_y) * (bs - 1.0)
            bx, by = bnx * self.base_w, bny * self.base_h
            hbx = (neck_x + ((bx - self._last_head_tx) - neck_x) / hs) / self.base_w
            hby = (neck_y + ((by - self._last_head_ty - neck_shift_y) - neck_y) / hs) / self.base_h
            ubx = (hip_x + (bx - hip_x) / bs) / self.base_w
            uby = (hip_y + (by - hip_y) / bs) / self.base_h
            if self.tail_region[0] <= ubx <= self.tail_region[2] and self.tail_region[1] <= uby <= self.tail_region[3]:
                return "tail"
            if self.head_region[0] <= hbx <= self.head_region[2] and self.head_region[1] <= hby <= self.head_region[3]:
                return "head"
            if self.belly_region[0] <= ubx <= self.belly_region[2] and self.belly_region[1] <= uby <= self.belly_region[3]:
                return "belly"
            if self.chair_region[0] <= bnx <= self.chair_region[2] and self.chair_region[1] <= bny <= self.chair_region[3]:
                return "body"
            if 0.08 <= bnx <= 0.92 and 0.03 <= bny <= 0.98:
                return "body"
        return region

    def _step_blink(
        self,
        *,
        happy_active: bool,
        idle_pose: dict[str, Any],
        idle_prog: float,
    ) -> float:
        """Asymmetric blink (55ms close / 32ms hold / 115ms open) with ~18% double-blink."""
        if self._double_blink_pending_at is not None and self.t >= self._double_blink_pending_at:
            self.blink_start = self.t
            self._double_blink_pending_at = None
        elif self.t >= self.next_blink_at:
            self.blink_start = self.t
            min_gap, span = (4.2, 3.0) if self.typing_focus_mix > 0.5 else (2.8, 2.4)
            self.next_blink_at = self.t + min_gap + random.random() * span
            if random.random() < (0.08 if self.typing_focus_mix > 0.5 else 0.18):
                self._double_blink_pending_at = self.t + 0.24

        blink_el = self.t - self.blink_start
        blink_mix = 0.0
        if 0.0 <= blink_el < 0.055:
            p = blink_el / 0.055
            blink_mix = 1.0 - (1.0 - p) * (1.0 - p)
        elif 0.055 <= blink_el < 0.087:
            blink_mix = 1.0
        elif 0.087 <= blink_el < 0.202:
            p = (blink_el - 0.087) / 0.115
            blink_mix = 0.5 * (1.0 + math.cos(p * math.pi))

        if idle_pose.get("double_blink") and not self._idle_double_blink_done and idle_prog >= 0.45:
            self._idle_double_blink_done = True
            self.blink_start = self.t
            self._double_blink_pending_at = self.t + 0.23
        if idle_pose.get("eye_close"):
            blink_mix = max(blink_mix, float(idle_pose["eye_close"]) * math.sin(idle_prog * math.pi))
        if self.expression_override == "blink":
            blink_mix = 1.0
        return _clamp(blink_mix, 0.0, 1.0)

    def _step_tail_chain(
        self,
        safe_dt: float,
        *,
        body_tx: float,
        body_ty: float,
        tail_boost_active: bool,
        tail_pet_active: bool,
        idle_pose: dict[str, Any],
        drag_vx: float,
        drag_vy: float,
    ) -> list[list[float]]:
        """Update 5-node coupled spring chain along tailSpine with progressive lag (decoupled from generic happy_mix)."""
        wag_amp = 0.085
        wag_freq = 1.65
        if tail_pet_active or idle_pose.get("tail_play"):
            wag_amp = 0.26
            wag_freq = 4.6
        elif tail_boost_active:
            wag_amp = 0.21
            wag_freq = 3.8
        elif self.typing_mix > 0.2:
            wag_amp = 0.12
            wag_freq = 2.4

        base_wave = (
            math.sin(self.t * wag_freq) * wag_amp
            + math.sin(self.t * wag_freq * 0.53 + 1.1) * (wag_amp * 0.35)
            + fbm_noise(self.t * 0.75, seed=29.1) * 0.055
        )
        root_angle_target = base_wave - self.look_x * 0.05 - drag_vx * 0.00018
        root_x_target = body_tx * 0.45 - drag_vx * 0.012
        root_y_target = body_ty * 0.55 - drag_vy * 0.010

        stiff_list = (145.0, 118.0, 94.0, 72.0, 56.0)
        damp_list = (11.5, 9.8, 8.4, 7.2, 6.0)
        out: list[list[float]] = []
        for idx in range(5):
            if idx == 0:
                t_ang = root_angle_target * 0.45
                t_x = root_x_target * 0.4
                t_y = root_y_target * 0.4
            else:
                prev_ang = self._tail_angle_springs[idx - 1].pos
                prev_x = self._tail_x_springs[idx - 1].pos
                prev_y = self._tail_y_springs[idx - 1].pos
                phase_wave = math.sin(self.t * wag_freq - idx * 0.52) * wag_amp * (0.35 + idx * 0.18)
                t_ang = prev_ang * 1.12 + phase_wave
                t_x = prev_x * 1.08 + math.sin(t_ang) * (5.0 + idx * 2.6)
                t_y = prev_y * 1.06 + math.cos(self.t * 1.9 - idx * 0.45) * (1.8 + idx * 0.8)

            ang = self._tail_angle_springs[idx].step(t_ang, stiff_list[idx], damp_list[idx], safe_dt)
            ox = self._tail_x_springs[idx].step(t_x, stiff_list[idx], damp_list[idx], safe_dt)
            oy = self._tail_y_springs[idx].step(t_y, stiff_list[idx], damp_list[idx], safe_dt)
            out.append([round(_clamp(ang, -0.65, 0.65), 5), round(_clamp(ox, -36.0, 36.0), 3), round(_clamp(oy, -28.0, 28.0), 3)])
        self.tail_chain = out
        return out

    def _kb_bounds(self) -> tuple[float, float, float, float]:
        if len(self.desk_kb_quad) == 4:
            xs = [float(p[0]) for p in self.desk_kb_quad]
            ys = [float(p[1]) for p in self.desk_kb_quad]
            return min(xs), max(xs), min(ys), max(ys)
        return 240.0, 760.0, 773.0, 845.0

    def _step_ten_fingers(self, safe_dt: float) -> None:
        kb_min_x, kb_max_x, kb_min_y, kb_max_y = self._kb_bounds()
        _, home_fy = get_keycap_stage_pos(self.desk_kb_quad, "KeyF", "left")
        _, home_jy = get_keycap_stage_pos(self.desk_kb_quad, "KeyJ", "right")
        home_cy = (home_fy + home_jy) * 0.5
        rest_y_off = (16.0, -2.0, -6.0, -1.0, 5.0)
        for side in ("left", "right"):
            active_by_finger: list[str | None] = [None] * 5
            for c in self.extended_pressed_codes:
                km = KEY_FINGER_MAP.get(c)
                if not km:
                    continue
                resolved = self._space_active_side if km[0] == "space" else km[0]
                if resolved == side:
                    active_by_finger[km[1]] = c
            pulse = self.left_tap_pulse if side == "left" else self.right_tap_pulse
            last_code = self._last_typed_code_by_side.get(side)
            if not any(active_by_finger) and pulse > 0.35 and last_code:
                km = KEY_FINGER_MAP.get(last_code)
                if km and (km[0] == side or (km[0] == "space" and self._space_active_side == side)):
                    active_by_finger[km[1]] = last_code
            f_local = (15.0, 7.5, 0.0, -7.5, -14.5) if side == "left" else (-15.0, -7.5, 0.0, 7.5, 14.5)
            side_key = "L" if side == "left" else "R"
            palm_x = float(self.arm_kinematics[side_key]["keyboardHome"][0])
            palm_y = home_cy
            sx, sy, scnt = 0.0, 0.0, 0
            for fi in range(5):
                if active_by_finger[fi] is not None:
                    akx, aky = get_keycap_stage_pos(self.desk_kb_quad, active_by_finger[fi], side)
                    sx += akx - f_local[fi]
                    sy += aky
                    scnt += 1
            if scnt > 0:
                if side == "left":
                    palm_x = _clamp(sx / scnt, kb_min_x - 6.0, self.mid_x + 42.0)
                else:
                    palm_x = _clamp(sx / scnt, self.mid_x - 16.0, kb_max_x + 6.0)
                palm_y = _clamp(sy / scnt, kb_min_y - 4.0, kb_max_y + 12.0)
            any_active = scnt > 0
            flist = self.fingers[side]
            for fi in range(5):
                f = flist[fi]
                act = active_by_finger[fi]
                if act is not None:
                    kx, ky = get_keycap_stage_pos(self.desk_kb_quad, act, side)
                else:
                    dx, dy = get_keycap_stage_pos(self.desk_kb_quad, HOME_FINGER_KEYS[side][fi], side)
                    kx = dx + (palm_x + f_local[fi] - dx) * 0.86
                    ky = dy + (palm_y + rest_y_off[fi] - dy) * 0.86
                is_press = act is not None
                lift_tgt = 1.0 if (not is_press and any_active) else 0.0
                f["x"] = _exp_blend(float(f["x"]), kx, safe_dt, 0.036)
                f["y"] = _exp_blend(float(f["y"]), ky, safe_dt, 0.036)
                f["press"] = _exp_blend(float(f["press"]), 1.0 if is_press else 0.0, safe_dt, 0.024 if is_press else 0.055)
                f["lift"] = _exp_blend(float(f["lift"]), lift_tgt, safe_dt, 0.05)
                f["code"] = act or HOME_FINGER_KEYS[side][fi]
                f["active"] = is_press

    def _step_arms(
        self,
        safe_dt: float,
        *,
        effective_left_down: bool,
        effective_right_down: bool,
        body_tx: float,
        body_ty: float,
        breath: float,
        idle_pose: dict[str, Any],
        idle_prog: float,
        chase_active: bool,
        idle_gesture_env: float = 0.0,
    ) -> tuple[dict[str, float], dict[str, float]]:
        """Compute smooth 3-joint articulated arm poses via 2-link analytical IK + gesture targets."""
        arm_l_meta = self.arm_kinematics["L"]
        arm_r_meta = self.arm_kinematics["R"]
        l_idle = arm_l_meta["idleTarget"]
        r_idle = arm_r_meta["idleTarget"]
        l_home = arm_l_meta["keyboardHome"]
        r_home = arm_r_meta["keyboardHome"]
        kb_min_x, kb_max_x, kb_min_y, kb_max_y = self._kb_bounds()
        mid_x = float(self.mid_x)

        drift_x = fbm_noise(self.t * 0.6, seed=41.2) * 3.2
        drift_y = -breath * 1.8 + body_ty * 0.45
        arm_mode = str(idle_pose.get("arm_mode") or "idle")
        walking_in = self.cat_visible and abs(self.entrance_offset_x) > 1.5

        target_l = [float(l_idle[0]) + drift_x, float(l_idle[1]) + drift_y]
        target_r = [float(r_idle[0]) - drift_x, float(r_idle[1]) + drift_y]
        tilt_l = 0.0
        tilt_r = 0.0

        # Priority 1: Active typing, lingering keyboard posture, or bug swat
        if not walking_in:
            if (self.typing_posture_mix > 0.02 or (self.is_hybrid_v6 and (effective_left_down or effective_right_down))) and not self.compact_perch and self.reach_mix < 0.35 and self.bug_phase != "slap":
                l_pts, r_pts = [], []
                for c in self.extended_pressed_codes:
                    km = DESK_KEY_BY_CODE.get(c)
                    if not km:
                        continue
                    s_name = km.get("side")
                    if s_name == "right" or (s_name == "space" and self._space_active_side == "right"):
                        r_pts.append(get_keycap_stage_pos(self.desk_kb_quad, c, "right"))
                    else:
                        l_pts.append(get_keycap_stage_pos(self.desk_kb_quad, c, "left"))
                if self.is_hybrid_v6:
                    l_x_lo, l_x_hi = kb_min_x - 6.0, mid_x + 42.0
                    r_x_lo, r_x_hi = mid_x - 16.0, kb_max_x + 6.0
                    kb_y_lo, kb_y_hi = kb_min_y - 2.0, kb_max_y + 2.0
                    if l_pts:
                        lx = sum(p[0] for p in l_pts) / len(l_pts)
                        ly = sum(p[1] for p in l_pts) / len(l_pts)
                        l_goal = [_clamp(lx, l_x_lo, l_x_hi), _clamp(ly, kb_y_lo, kb_y_hi)]
                    elif self._left_key_target is not None and (self.t < self.left_tap_hold_until or self.t < self._left_linger_until):
                        l_goal = [_clamp(self._left_key_target[0], l_x_lo, l_x_hi), _clamp(self._left_key_target[1], kb_y_lo, kb_y_hi)]
                    else:
                        l_goal = [_clamp(float(l_home[0]), l_x_lo, l_x_hi), _clamp(float(l_home[1]), kb_y_lo, kb_y_hi)]
                    if r_pts:
                        rx = sum(p[0] for p in r_pts) / len(r_pts)
                        ry = sum(p[1] for p in r_pts) / len(r_pts)
                        r_goal = [_clamp(rx, r_x_lo, r_x_hi), _clamp(ry, kb_y_lo, kb_y_hi)]
                    elif self._right_key_target is not None and (self.t < self.right_tap_hold_until or self.t < self._right_linger_until):
                        r_goal = [_clamp(self._right_key_target[0], r_x_lo, r_x_hi), _clamp(self._right_key_target[1], kb_y_lo, kb_y_hi)]
                    else:
                        r_goal = [_clamp(float(r_home[0]), r_x_lo, r_x_hi), _clamp(float(r_home[1]), kb_y_lo, kb_y_hi)]
                    m_tp = self.typing_posture_mix
                    m_l = 1.0 if effective_left_down else m_tp
                    m_r = 1.0 if effective_right_down else m_tp
                    if effective_left_down:
                        dist_xl = abs(l_goal[0] - self._left_hand_target[0])
                        arc_l = _clamp((dist_xl - 16.0) / 48.0, 0.0, 1.0)
                        arrive_l = 1.0 - _clamp((dist_xl - 12.0) / 28.0, 0.0, 1.0)
                        press_l = max(self.left_tap_pulse, 0.85 if self.left_down else 0.0)
                        l_dip = 11.0 * self.left_tap_pulse + 4.0 * (1.0 - self.left_tap_pulse) * (1.0 if self.left_down else 0.0)
                        l_dy = -5.5 - 6.0 * arc_l + arrive_l * max(l_dip, 8.5 * press_l if self.left_tap_pulse > 0.25 else l_dip)
                        is_ctr_l = bool(self._left_tap_code in CENTER_HIGHLIGHT_CODES)
                        tilt_l = (-6.5 if is_ctr_l else -4.8) * arrive_l * press_l
                        self._left_center_reach = 1.0 if is_ctr_l else 0.0
                    else:
                        l_dy = -5.5
                        self._left_center_reach = 0.0
                    if effective_right_down:
                        dist_xr = abs(r_goal[0] - self._right_hand_target[0])
                        arc_r = _clamp((dist_xr - 16.0) / 48.0, 0.0, 1.0)
                        arrive_r = 1.0 - _clamp((dist_xr - 12.0) / 28.0, 0.0, 1.0)
                        press_r = max(self.right_tap_pulse, 0.85 if self.right_down else 0.0)
                        r_dip = 11.0 * self.right_tap_pulse + 4.0 * (1.0 - self.right_tap_pulse) * (1.0 if self.right_down else 0.0)
                        r_dy = -5.5 - 6.0 * arc_r + arrive_r * max(r_dip, 8.5 * press_r if self.right_tap_pulse > 0.25 else r_dip)
                        is_ctr_r = bool(self._right_tap_code in CENTER_HIGHLIGHT_CODES)
                        tilt_r = (6.5 if is_ctr_r else 4.8) * arrive_r * press_r
                        self._right_center_reach = 1.0 if is_ctr_r else 0.0
                    else:
                        r_dy = -5.5
                        self._right_center_reach = 0.0
                    target_l = [
                        target_l[0] + (l_goal[0] - target_l[0]) * m_l,
                        target_l[1] + (l_goal[1] + l_dy - target_l[1]) * m_l,
                    ]
                    target_r = [
                        target_r[0] + (r_goal[0] - target_r[0]) * m_r,
                        target_r[1] + (r_goal[1] + r_dy - target_r[1]) * m_r,
                    ]
                else:
                    kb_y_lo = kb_min_y - 4.0
                    kb_y_hi = kb_max_y + 10.0
                    kb_y_off = 12.0
                    tap_amp = 5.0
                    if l_pts:
                        lx = sum(p[0] for p in l_pts) / len(l_pts) - 4.0
                        ly = sum(p[1] for p in l_pts) / len(l_pts) + kb_y_off
                        l_goal = [_clamp(lx, kb_min_x - 8.0, mid_x - 18.0), _clamp(ly, kb_y_lo, kb_y_hi)]
                    else:
                        l_goal = [_clamp(float(l_home[0]), kb_min_x - 8.0, mid_x - 18.0), _clamp(float(l_home[1]), kb_y_lo, kb_y_hi)]
                    if r_pts:
                        rx = sum(p[0] for p in r_pts) / len(r_pts) + 4.0
                        ry = sum(p[1] for p in r_pts) / len(r_pts) + kb_y_off
                        r_goal = [_clamp(rx, mid_x + 18.0, kb_max_x + 8.0), _clamp(ry, kb_y_lo, kb_y_hi)]
                    else:
                        r_goal = [_clamp(float(r_home[0]), mid_x + 18.0, kb_max_x + 8.0), _clamp(float(r_home[1]), kb_y_lo, kb_y_hi)]
                    m_tp = self.typing_posture_mix
                    target_l = [
                        target_l[0] + (l_goal[0] - target_l[0]) * m_tp,
                        target_l[1] + (l_goal[1] + self.left_tap_pulse * tap_amp - target_l[1]) * m_tp,
                    ]
                    target_r = [
                        target_r[0] + (r_goal[0] - target_r[0]) * m_tp,
                        target_r[1] + (r_goal[1] + self.right_tap_pulse * tap_amp - target_r[1]) * m_tp,
                    ]
                    if effective_left_down:
                        tilt_l = -4.0 * self.left_tap_pulse
                    if effective_right_down:
                        tilt_r = 4.0 * self.right_tap_pulse
            if effective_left_down and (self.compact_perch or self.typing_posture_mix <= 0.02):
                kt = self._left_key_target or (float(l_home[0]), float(l_home[1]))
                target_l = [kt[0], kt[1] + self.left_tap_pulse * 5.0]
                tilt_l = -4.0 * self.left_tap_pulse
            if effective_right_down:
                if self.bug_phase == "slap":
                    target_r = [_clamp(self.bug_x, 490.0, 760.0), _clamp(self.bug_y, 540.0, 850.0)]
                    tilt_r = 14.0
                elif self.compact_perch or self.typing_posture_mix <= 0.02:
                    kt = self._right_key_target or (float(r_home[0]), float(r_home[1]))
                    target_r = [kt[0], kt[1] + self.right_tap_pulse * 5.0]
                    tilt_r = 4.0 * self.right_tap_pulse

            if not effective_left_down and not effective_right_down and self.typing_posture_mix <= 0.02:
                if (not self.is_hybrid_v6) and (chase_active or self.reach_mix > 0.25):
                    reach_s = "R" if self.claw_slash_side == "right" else "L"
                    r_meta = arm_r_meta if reach_s == "R" else arm_l_meta
                    sh_r = r_meta.get("shoulder") or ([604.0, 468.0] if reach_s == "R" else [396.0, 468.0])
                    cx_tgt = max(mid_x - 36.0, self.cursor_target_bx) if reach_s == "R" else min(mid_x + 36.0, self.cursor_target_bx)
                    cy_tgt = _clamp(self.cursor_target_by, 120.0, max(kb_max_y + 20.0, 880.0))
                    dx_r, dy_r = cx_tgt - float(sh_r[0]), cy_tgt - float(sh_r[1])
                    d_r = math.hypot(dx_r, dy_r) or 1.0
                    max_env = 315.0
                    if d_r > max_env:
                        cx_tgt = float(sh_r[0]) + (dx_r / d_r) * max_env
                        cy_tgt = float(sh_r[1]) + (dy_r / d_r) * max_env
                    lunge_back = (1.0 - self.reach_grab_curl) * 18.0
                    cx_tgt -= (dx_r / d_r) * min(lunge_back, d_r * 0.18)
                    cy_tgt -= (dy_r / d_r) * min(lunge_back, d_r * 0.18)
                    rm = _clamp(max(self.reach_mix, 0.35 if chase_active else 0.0), 0.0, 1.0)
                    if reach_s == "R":
                        target_r = [
                            target_r[0] + (cx_tgt - target_r[0]) * rm,
                            target_r[1] + (cy_tgt - target_r[1]) * rm,
                        ]
                        tilt_r = 16.0 * rm
                    else:
                        target_l = [
                            target_l[0] + (cx_tgt - target_l[0]) * rm,
                            target_l[1] + (cy_tgt - target_l[1]) * rm,
                        ]
                        tilt_l = -16.0 * rm
                elif self.goodnight_phase == "lantern_wave":
                    wave = math.sin(self.t * 7.0) * 18.0
                    target_r = [680.0 + wave, 585.0 - abs(wave) * 0.4]
                    tilt_r = -18.0 + wave * 0.6
                elif self.idle_action != "none":
                    bell = math.sin(idle_prog * math.pi)
                    if arm_mode == "stretch":
                        if self.is_hybrid_v6:
                            target_l = [float(l_idle[0]) - 16.0 * bell, float(l_idle[1]) - 36.0 * bell]
                            target_r = [float(r_idle[0]) + 16.0 * bell, float(r_idle[1]) - 36.0 * bell]
                            tilt_l = -10.0 * bell
                            tilt_r = 10.0 * bell
                        else:
                            target_l = [330.0 - 38.0 * bell, 790.0 - 150.0 * bell]
                            target_r = [694.0 + 38.0 * bell, 790.0 - 150.0 * bell]
                            tilt_l = -22.0 * bell
                            tilt_r = 22.0 * bell
                    elif arm_mode == "sip_tea":
                        sip_lift = min(1.0, bell * 1.45)
                        sip_bob_x = math.sin(self.t * 4.5) * 4.0 * sip_lift
                        sip_bob_y = math.sin(self.t * 3.2) * 5.0 * sip_lift
                        if self.is_hybrid_v6:
                            # Gentle seated lift so v6 sleeve never flips upward over the chair wing
                            target_r = [
                                float(r_idle[0]) - 18.0 * sip_lift + sip_bob_x,
                                float(r_idle[1]) - 54.0 * sip_lift + sip_bob_y,
                            ]
                            tilt_r = 8.0 * sip_lift
                        else:
                            target_r = [
                                float(r_idle[0]) + (586.0 - float(r_idle[0])) * sip_lift + sip_bob_x,
                                float(r_idle[1]) + (455.0 - float(r_idle[1])) * sip_lift + sip_bob_y,
                            ]
                            tilt_r = 18.0 * sip_lift
                    elif arm_mode == "groom":
                        rub = math.sin(self.t * 6.5) * (6.0 if self.is_hybrid_v6 else 12.0) * bell
                        if self.is_hybrid_v6:
                            target_r = [float(r_idle[0]) - 14.0 * bell, float(r_idle[1]) - 42.0 * bell + rub]
                            tilt_r = 9.0 * bell
                        else:
                            target_r = [648.0 - 42.0 * bell, 770.0 - 185.0 * bell + rub]
                            tilt_r = 20.0 * bell
                    elif arm_mode == "play_tail":
                        sw = math.sin(self.t * 5.5) * (8.0 if self.is_hybrid_v6 else 16.0) * bell
                        if self.is_hybrid_v6:
                            target_r = [float(r_idle[0]) + 18.0 * bell + sw, float(r_idle[1]) - 28.0 * bell]
                            tilt_r = 8.0 * bell
                        else:
                            target_r = [726.0 + 42.0 * bell + sw, 780.0 - 95.0 * bell]
                            tilt_r = 15.0 * bell
                    elif arm_mode == "catch_star":
                        if self.is_hybrid_v6:
                            target_l = [float(l_idle[0]) - 18.0 * bell, float(l_idle[1]) - 44.0 * bell]
                            tilt_l = -10.0 * bell
                        else:
                            target_l = [312.0, 770.0 - 160.0 * bell]
                            tilt_l = -18.0 * bell
                    elif arm_mode == "chin_rest":
                        if self.is_hybrid_v6:
                            target_r = [float(r_idle[0]) - 12.0 * bell, float(r_idle[1]) - 36.0 * bell]
                            tilt_r = 7.0 * bell
                        else:
                            target_r = [609.0, 790.0 - 155.0 * bell]
                            tilt_r = 14.0 * bell
                    elif arm_mode == "count_stars":
                        if self.is_hybrid_v6:
                            target_r = [
                                float(r_idle[0]) + 12.0 * bell + math.sin(self.t * 2.2) * 3.0 * bell,
                                float(r_idle[1]) - 42.0 * bell + math.cos(self.t * 2.6) * 4.0 * bell,
                            ]
                            tilt_r = -7.0 * bell
                        else:
                            target_r = [
                                float(r_idle[0]) + 24.0 * bell + math.sin(self.t * 2.2) * 4.0 * bell,
                                float(r_idle[1]) - 190.0 * bell + math.cos(self.t * 2.6) * 5.0 * bell,
                            ]
                            tilt_r = -14.0 * bell
                    elif arm_mode == "desk_doze":
                        if not self.compact_perch:
                            doze_y = kb_min_y + 18.0 + math.sin(self.t * 2.2) * 2.5 * bell
                            target_l = [
                                float(l_idle[0]) + ((mid_x - 58.0) - float(l_idle[0])) * bell,
                                float(l_idle[1]) + (doze_y - float(l_idle[1])) * bell,
                            ]
                            target_r = [
                                float(r_idle[0]) + ((mid_x + 58.0) - float(r_idle[0])) * bell,
                                float(r_idle[1]) + (doze_y - float(r_idle[1])) * bell,
                            ]
                            tilt_l = 12.0 * bell
                            tilt_r = -12.0 * bell
                    elif arm_mode == "wipe_kb":
                        sweep = math.sin(self.idle_action_progress * math.pi * 2.5) * 78.0 * bell
                        wy = _clamp(kb_min_y + 24.0, kb_min_y - 4.0, kb_max_y + 10.0)
                        target_l = [_clamp((mid_x - 115.0) + sweep, kb_min_x - 8.0, mid_x - 18.0), wy]
                        target_r = [_clamp((mid_x + 115.0) - sweep, mid_x + 18.0, kb_max_x + 8.0), wy]
                    elif arm_mode == "warm_paws":
                        target_l = [mid_x - 56.0, 765.0 - 25.0 * bell]
                        target_r = [mid_x + 56.0, 765.0 - 25.0 * bell]
                    elif arm_mode == "peek":
                        target_l = [342.0, 745.0 - 80.0 * bell]
                        target_r = [682.0, 745.0 - 80.0 * bell]
                    elif arm_mode == "music_bob":
                        bop_l = max(0.0, math.sin(self.t * 7.2)) * 20.0 * bell
                        bop_r = max(0.0, -math.sin(self.t * 7.2)) * 20.0 * bell
                        target_l = [362.0, (700.0 if self.compact_perch else 802.0) - bop_l]
                        target_r = [662.0, (700.0 if self.compact_perch else 802.0) - bop_r]

        if self.cute_fists_mix > 0.01:
            cf = _clamp(self.cute_fists_mix, 0.0, 1.0)
            target_l = [
                target_l[0] + (424.0 - target_l[0]) * cf,
                target_l[1] + (438.0 - target_l[1]) * cf,
            ]
            target_r = [
                target_r[0] + (600.0 - target_r[0]) * cf,
                target_r[1] + (438.0 - target_r[1]) * cf,
            ]
            tilt_l += -16.0 * cf
            tilt_r += 16.0 * cf

        if self.is_hybrid_v6:
            tau_l = 0.022 if effective_left_down else 0.11
            tau_r = 0.022 if effective_right_down else 0.11
        else:
            tau_l = 0.055 if effective_left_down else 0.13
            tau_r = 0.055 if effective_right_down else 0.13
        self._left_hand_target[0] = _exp_blend(self._left_hand_target[0], target_l[0], safe_dt, tau_l)
        self._left_hand_target[1] = _exp_blend(self._left_hand_target[1], target_l[1], safe_dt, tau_l)
        self._right_hand_target[0] = _exp_blend(self._right_hand_target[0], target_r[0], safe_dt, tau_r)
        self._right_hand_target[1] = _exp_blend(self._right_hand_target[1], target_r[1], safe_dt, tau_r)

        self._tap_depth_l = _exp_blend(
            self._tap_depth_l, 1.0 if effective_left_down else 0.0, safe_dt, 0.045
        )
        self._tap_depth_r = _exp_blend(
            self._tap_depth_r, 1.0 if effective_right_down else 0.0, safe_dt, 0.045
        )

        reach_blend = _clamp(max(self.typing_posture_mix, self.reach_mix, idle_gesture_env), 0.0, 1.0)
        is_chibi = self.manifest.get("skin") == "small-chibi"
        lean_y = (24.0 if is_chibi else 20.0) * self.typing_posture_mix
        sh_off_l = (
            body_tx + (self._left_hand_target[0] - mid_x) * 0.07 * self.typing_posture_mix,
            body_ty + lean_y,
        )
        sh_off_r = (
            body_tx + (self._right_hand_target[0] - mid_x) * 0.07 * self.typing_posture_mix,
            body_ty + lean_y,
        )
        ik_l, j_l = _solve_arm_ik_joints(
            arm_l_meta,
            "L",
            self._left_hand_target[0],
            self._left_hand_target[1],
            hand_tilt_deg=tilt_l,
            reach_blend=reach_blend,
            shoulder_offset=sh_off_l,
        )
        ik_r, j_r = _solve_arm_ik_joints(
            arm_r_meta,
            "R",
            self._right_hand_target[0],
            self._right_hand_target[1],
            hand_tilt_deg=tilt_r,
            reach_blend=reach_blend,
            shoulder_offset=sh_off_r,
        )

        if walking_in:
            ik_l["shoulder_deg"] = _clamp(ik_l["shoulder_deg"] + self.arm_swing * 0.75, -45.0, 45.0)
            ik_r["shoulder_deg"] = _clamp(ik_r["shoulder_deg"] + self.arm_swing * 0.75, -45.0, 45.0)

        cute_on = self.cute_fists_mix > 0.005
        if self.is_hybrid_v6:
            alpha_l = 0.0 if cute_on else 1.0
            alpha_r = 0.0 if cute_on else 1.0
        else:
            idle_gl, idle_gr = _get_idle_gesture_arm_mask(self.idle_action, idle_gesture_env, self.compact_perch)
            reach_s_code = "R" if self.claw_slash_side == "right" else "L"
            alpha_l = 0.0 if (idle_gl > 0.005 or (self.reach_mix > 0.005 and reach_s_code == "L") or cute_on) else 1.0
            alpha_r = 0.0 if (idle_gr > 0.005 or (self.reach_mix > 0.005 and reach_s_code == "R") or cute_on) else 1.0

        self.arm_joints = {
            "L": {**j_l, "alpha": alpha_l},
            "R": {**j_r, "alpha": alpha_r},
        }

        self.left_arm_pose = {
            **ik_l,
            "tap_depth": round(self._tap_depth_l, 4),
            "target_x": round(self._left_hand_target[0], 2),
            "target_y": round(self._left_hand_target[1], 2),
        }
        self.right_arm_pose = {
            **ik_r,
            "tap_depth": round(self._tap_depth_r, 4),
            "target_x": round(self._right_hand_target[0], 2),
            "target_y": round(self._right_hand_target[1], 2),
        }
        return self.left_arm_pose, self.right_arm_pose

    def _step_lip_sync(
        self,
        safe_dt: float,
        *,
        whisper_active: bool,
        happy_mix: float,
        dizzy_active: bool,
        idle_pose: dict[str, Any],
        idle_prog: float,
    ) -> tuple[str, float, float]:
        """Compute bubble-text lip-sync mouth viseme ('closed'|'a'|'i'|'u'|'o'), open_y, and form."""
        viseme = "closed"
        target_open = 0.0
        target_form = 0.25 + happy_mix * 0.65 - (0.55 if dizzy_active else 0.0)

        if idle_pose.get("yawn") and 0.16 < idle_prog < 0.84:
            bell = math.sin(idle_prog * math.pi)
            viseme = "o" if bell < 0.72 else "a"
            target_open = 0.82 * bell
            target_form = -0.35
        elif whisper_active and self.whisper_text:
            clean = self.whisper_text.strip()
            el = max(0.0, self.t - self._whisper_started_at)
            step_sec = 0.11
            speech_dur = min(2.6, max(0.75, len(clean) * step_sec))
            if clean and el < speech_dur:
                idx = min(len(clean) - 1, int(el / step_sec))
                ch = clean[idx]
                local_phase = (el % step_sec) / step_sec
                if ch in _SPEECH_PAUSE_CHARS or ord(ch) > 0x1F000:
                    viseme = "closed"
                    target_open = 0.05
                else:
                    viseme = _char_to_viseme(ch)
                    target_open = 0.35 + 0.58 * math.sin(local_phase * math.pi)
                    target_form = 0.45 if viseme in ("a", "i") else -0.15

        idle_env_m = math.sin(idle_prog * math.pi) if idle_pose else 0.0
        if viseme == "closed" and idle_env_m > 0.15:
            am = str(idle_pose.get("arm_mode") or "")
            if am == "sip_tea":
                sip = 0.32 + 0.34 * math.sin(self.t * 6.5)
                viseme = "u" if sip > 0.42 else "o"
                target_open = sip * idle_env_m
                target_form = -0.35
            elif am == "groom":
                lick = 0.5 + 0.5 * math.sin(self.t * 8.2)
                viseme = "a" if lick > 0.55 else "u"
                target_open = 0.42 * lick * idle_env_m
                target_form = 0.35
            elif am == "warm_paws":
                viseme = "u"
                target_open = 0.46 * idle_env_m
                target_form = -0.45

        if viseme == "closed" and happy_mix > 0.65 and not whisper_active:
            viseme = "i"
            target_open = 0.12

        self.mouth_open_y = _exp_blend(self.mouth_open_y, _clamp(target_open, 0.0, 1.0), safe_dt, 0.042)
        self.mouth_form = _exp_blend(self.mouth_form, _clamp(target_form, -1.0, 1.0), safe_dt, 0.065)
        self.mouth_viseme = viseme if (self.mouth_open_y > 0.04 or viseme == "i") else "closed"
        return self.mouth_viseme, self.mouth_open_y, self.mouth_form

    def step(self, dt: float) -> dict[str, Any]:
        safe_dt = max(0.001, min(0.05, float(dt)))
        self.t += safe_dt

        # Advance startup entrance choreography if active
        if self._entrance_active:
            self.entrance_elapsed += safe_dt
            self._sync_entrance_state(trigger_events=True)

        # Advance #2 Bug Swat, #10 Goodnight Ritual & Fish Feast timelines
        if self.bug_phase != "none":
            self.bug_elapsed += safe_dt
            self._sync_bug_swat_state(trigger_events=True)
        if self.goodnight_phase not in ("none", "done"):
            self.goodnight_elapsed += safe_dt
            self._sync_goodnight_state(trigger_events=True)
        if self.fish_phase != "none":
            self.fish_elapsed += safe_dt
            self._sync_fish_feast_state(trigger_events=True)

        # Advance active idle micro-action
        if self.idle_action != "none":
            el_idle = self.t - self._idle_action_start
            if el_idle >= self._idle_action_dur:
                self._cancel_idle_action()
            else:
                self.idle_action_progress = _clamp(el_idle / max(0.1, self._idle_action_dur), 0.0, 1.0)
        idle_meta = IDLE_MICRO_ACTION_BY_ID.get(self.idle_action) or {}
        idle_pose = idle_meta.get("pose") or {}

        # Smooth squeezed transition & evolution flash decay
        squeeze_target = 1.0 if self.squeezed else 0.0
        self.squeeze_progress += (squeeze_target - self.squeeze_progress) * min(1.0, safe_dt * 10.0)
        if abs(squeeze_target - self.squeeze_progress) < 0.002:
            self.squeeze_progress = squeeze_target
        self.evolution_flash = max(0.0, self.evolution_flash - safe_dt * 1.15)

        # Smooth camera interpolation
        cam_blend = min(1.0, safe_dt * 7.5)
        self.cur_scale += (self.target_cam["scale"] - self.cur_scale) * cam_blend
        self.cur_cx += (self.target_cam["centerX"] - self.cur_cx) * cam_blend
        self.cur_cy += (self.target_cam["centerY"] - self.cur_cy) * cam_blend

        # Smooth gaze tracking (#2 spot locks eye focus onto scurrying bug!)
        dizzy_active = self.t < self.dizzy_until
        prox_chase = (
            (not self.is_hybrid_v6)
            and not dizzy_active
            and (self.t < self.proximity_chase_until)
            and ((self.t - self.last_typing_at) >= 1.4)
            and not self.squeezed
            and self.goodnight_phase == "none"
        )
        chase_active = (self.t < self.chase_until) and not dizzy_active
        reach_target_active = (not self.is_hybrid_v6) and (chase_active or prox_chase) and not dizzy_active and not self.compact_perch
        if self.is_hybrid_v6:
            self.reach_mix = 0.0
        else:
            self.reach_mix = _exp_blend(self.reach_mix, 1.0 if reach_target_active else 0.0, safe_dt, 0.068 if reach_target_active else 0.09)
        if self.reach_mix > 0.01:
            self.reach_grab_phase += safe_dt * 3.2
            g_phase = self.qa_grab_phase if self.qa_grab_phase is not None else (self.reach_grab_phase % 1.0)
            self.reach_grab_curl = 0.5 - 0.5 * math.cos(g_phase * math.pi * 2.0)
        else:
            self.reach_grab_curl = _exp_blend(self.reach_grab_curl, 0.0, safe_dt, 0.08)

        posture_on = (
            (not self.compact_perch)
            and (not reach_target_active)
            and (not dizzy_active)
            and (self.idle_action == "none")
            and ((self.t - self.last_typing_at) < 3.0)
            and not (
                self.mouse_tracking
                and (self.t < self.mouse_active_until)
                and not (self.right_down or self.t < self.right_tap_hold_until)
                and not (self.left_down or self.t < self.left_tap_hold_until)
            )
        )
        tp_tau_up = 0.025 if self.is_hybrid_v6 else 0.055
        self.typing_posture_mix = _exp_blend(self.typing_posture_mix, 1.0 if posture_on else 0.0, safe_dt, tp_tau_up if posture_on else 0.28)
        self.typing_focus_mix = _exp_blend(self.typing_focus_mix, 1.0 if posture_on else 0.0, safe_dt, 0.18 if posture_on else 0.35)
        raw_side_bias = (
            (0.08 if self.last_typed_side == "right" else -0.08)
            if (posture_on and (self.left_down or self.right_down or (self.t - self._last_key_down_t) < 0.55))
            else 0.0
        )
        self.typing_gaze_smooth_x = _exp_blend(self.typing_gaze_smooth_x, raw_side_bias, safe_dt, 0.45)
        self._step_ten_fingers(safe_dt)

        if self.bug_phase == "spot":
            gaze_x = max(-1.0, min(1.0, (self.bug_x - 360.0) / 140.0))
            gaze_y = max(-1.0, min(1.0, (self.bug_y - 240.0) / 160.0))
        elif self.idle_action == "catch_star":
            p_cs = self.idle_action_progress
            sx_cs = 344.0 + math.cos(p_cs * math.pi * 1.35) * 64.0
            sy_cs = 232.0 - math.sin(p_cs * math.pi) * 56.0
            gaze_x = _clamp((sx_cs - 512.0) / 260.0, -1.0, 1.0)
            gaze_y = _clamp((sy_cs - 330.0) / 220.0, -1.0, 1.0)
        elif self.idle_action == "count_stars":
            gaze_x = 0.15 + (0.58 - 0.15) * self.idle_action_progress
            gaze_y = -0.82
        elif idle_pose.get("look_scan"):
            gaze_x = math.sin(self.idle_action_progress * math.pi * 2.5) * 0.88
            gaze_y = math.cos(self.idle_action_progress * math.pi * 2.0) * 0.22
        elif "gaze" in idle_pose:
            gx_i, gy_i = idle_pose["gaze"]
            gaze_x, gaze_y = float(gx_i), float(gy_i)
        else:
            # Subtle organic micro-drift when idle
            gaze_x = _clamp(self.target_look_x + fbm_noise(self.t * 0.35, seed=5.1) * 0.06, -1.0, 1.0)
            gaze_y = _clamp(self.target_look_y + fbm_noise(self.t * 0.30, seed=9.7) * 0.04, -1.0, 1.0)
        if self.typing_focus_mix > 0.005 and not dizzy_active and self.idle_action == "none":
            tfm = self.typing_focus_mix
            # Calm focused-down gaze onto the keyboard (zero side-snap twitch or sine wobble)
            gaze_x = gaze_x + (self.typing_gaze_smooth_x - gaze_x) * tfm
            gaze_y = gaze_y + (0.72 - gaze_y) * tfm
        if self.reach_mix > 0.02:
            rx_gaze = _clamp((self.cursor_target_bx - 512.0) / 340.0, -1.0, 1.0)
            ry_gaze = _clamp((self.cursor_target_by - 310.0) / 260.0, -1.0, 1.0)
            gaze_x = gaze_x + (rx_gaze - gaze_x) * self.reach_mix
            gaze_y = gaze_y + (ry_gaze - gaze_y) * self.reach_mix
        look_blend = min(1.0, safe_dt * (16.0 if (chase_active or reach_target_active) else 10.5))
        self.prev_look_x = self.look_x
        self.look_x += (gaze_x - self.look_x) * look_blend
        self.look_y += (gaze_y - self.look_y) * look_blend

        # Decay tap pulses & drag inertia
        self.left_tap_pulse = max(0.0, self.left_tap_pulse - safe_dt * 6.5)
        self.right_tap_pulse = max(0.0, self.right_tap_pulse - safe_dt * 6.5)
        if self.t >= self._drag_active_until:
            self._drag_vel_x = _exp_blend(self._drag_vel_x, 0.0, safe_dt, 0.09)
            self._drag_vel_y = _exp_blend(self._drag_vel_y, 0.0, safe_dt, 0.09)

        # Idle 28s cozy lounge transition & automatic micro-action scheduler
        idle_sec = self.t - self.last_activity_at
        cozy_idle = idle_sec >= self.IDLE_LOUNGE_SEC
        if cozy_idle and not self._was_cozy_idle and not self.focus_mode and self.t >= self.whisper_until:
            self.set_whisper("呼噜呼噜~ 好安静喵，本猫靠在椅背打个盹喵 🌙", 3.4, "cozy")
        self._was_cozy_idle = cozy_idle
        if self.expression_override != "auto" and self.t > self.expression_until:
            self.expression_override = "auto"

        if (
            not self.focus_mode
            and self.idle_action == "none"
            and idle_sec >= 6.5
            and not self._entrance_active
            and not self.squeezed
            and self.bug_phase == "none"
            and self.goodnight_phase == "none"
            and not dizzy_active
            and not chase_active
            and self.t >= self._next_idle_action_at
        ):
            self.trigger_idle_action(None, whisper=(idle_sec < 24.5))

        cozy_active = (
            self.expression_override == "cozy"
            or cozy_idle
            or bool(idle_pose.get("cozy"))
        )
        headpat_active = self.t < self.headpat_until
        belly_pet_active = self.t < self.belly_pet_until
        tail_pet_active = self.t < self.tail_pet_until
        happy_active = (
            headpat_active
            or belly_pet_active
            or tail_pet_active
            or self.t < self.happy_until
            or self.expression_override in ("happy", "starry")
            or self.bug_phase == "victory"
            or self.goodnight_phase in ("recap", "lantern_wave")
            or bool(idle_pose.get("happy"))
        )

        # Smooth crossfade state machine (~220ms settle)
        target_happy = 1.0 if (happy_active and not dizzy_active) else 0.0
        self.happy_mix = _exp_blend(self.happy_mix, target_happy, safe_dt, 0.075)
        self.cozy_mix = _exp_blend(self.cozy_mix, 1.0 if cozy_active else 0.0, safe_dt, 0.095)
        cute_fists_active = (self.t < self.cute_fists_until) and not dizzy_active
        self.cute_fists_mix = _exp_blend(self.cute_fists_mix, 1.0 if cute_fists_active else 0.0, safe_dt, 0.075)

        target_blush = 0.35
        if headpat_active or belly_pet_active or tail_pet_active or (self.t < self.ear_blush_until):
            target_blush = 0.95
        elif "blush" in idle_pose:
            target_blush = float(idle_pose["blush"])
        elif happy_active:
            target_blush = 0.78
        elif cozy_active:
            target_blush = 0.62
        self.blush_mix = _exp_blend(self.blush_mix, target_blush, safe_dt, 0.085)

        target_squint = 0.0
        if "squint" in idle_pose:
            target_squint = float(idle_pose["squint"])
        elif cozy_active:
            target_squint = 0.80
        elif happy_active:
            target_squint = 0.45
        elif self.typing_focus_mix > 0.02 and not dizzy_active:
            target_squint = 0.18 * self.typing_focus_mix
        self.squint_mix = _exp_blend(self.squint_mix, target_squint, safe_dt, 0.095 if target_squint <= 0.2 else 0.075)

        target_brow = 0.0
        if self.bug_phase == "spot" or dizzy_active:
            target_brow = -0.45
        elif happy_active or chase_active:
            target_brow = 0.45
        elif cozy_active:
            target_brow = -0.20
        self.brow_y = _exp_blend(self.brow_y, target_brow, safe_dt, 0.075)

        typing_now = bool(self.left_down or self.right_down or (self.t - self._last_key_down_t) < 0.55)
        self.typing_mix = _exp_blend(
            self.typing_mix,
            1.0 if typing_now else 0.0,
            safe_dt,
            0.055 if typing_now else 0.11,
        )

        # Asymmetric blink + 18% double-blink
        blink_mix = self._step_blink(
            happy_active=happy_active,
            idle_pose=idle_pose,
            idle_prog=self.idle_action_progress,
        )

        # Auto ear twitch + harmonic/noise drift
        if self.t >= self.next_twitch_at:
            self.twitch_start = self.t
            self.twitch_side = "left" if random.random() < 0.5 else "right"
            self.next_twitch_at = self.t + 3.4 + random.random() * 3.0
        twitch_el = self.t - self.twitch_start
        ear_drift = fbm_noise(self.t * 0.85, seed=13.7) * 1.4
        ear_l_deg = ear_drift
        ear_r_deg = -ear_drift * 0.85
        if 0.0 <= twitch_el < 0.28:
            tw = math.sin((twitch_el / 0.28) * math.pi) * 6.2
            if self.twitch_side == "left":
                ear_l_deg -= tw
            else:
                ear_r_deg += tw
        if self.cute_fists_mix > 0.05:
            ear_l_deg -= 2.2 * self.cute_fists_mix * math.sin(self.t * 8.0)
            ear_r_deg += 2.2 * self.cute_fists_mix * math.sin(self.t * 8.0)
        ia_env_cur = math.sin(self.idle_action_progress * math.pi) if self.idle_action != "none" else 0.0
        if idle_pose.get("yawn"):
            ear_l_deg -= 10.5 * ia_env_cur
            ear_r_deg += 10.5 * ia_env_cur
        if chase_active or self.bug_phase == "spot" or idle_pose.get("ear_radar"):
            radar = math.sin(self.t * 9.5) * 8.5 * ia_env_cur if idle_pose.get("ear_radar") else 0.0
            ear_l_deg += 5.5 + radar
            ear_r_deg -= 5.5 - radar

        # Clean expired sparkles, trails, bubbles & 5s keypress window
        for i in range(len(self.sparkles) - 1, -1, -1):
            self.sparkles[i].age += safe_dt
            if self.sparkles[i].age >= self.sparkles[i].dur:
                self.sparkles.pop(i)
        self.trails = [
            tr
            for tr in self.trails
            if tr.end_t is None or (self.t - tr.end_t) < 1.4
        ]
        self.key_bubbles = [
            b for b in self.key_bubbles if (self.t - b.start_t) < b.dur
        ]
        cutoff_5s = self.t - 5.0
        self._key_press_timestamps = [ts for ts in self._key_press_timestamps if ts >= cutoff_5s]

        # Multi-frequency harmonic + fBm breathing & organic posture
        b_freq = 2.15
        breath = (
            0.72 * math.sin(self.t * b_freq)
            + 0.18 * math.sin(self.t * b_freq * 2.0 + 0.55)
            + 0.14 * fbm_noise(self.t * 0.45, seed=1.3)
        )
        chair_y = self.chair_bounce_spring.pos * 0.18 + breath * 1.4
        body_y = breath * 2.2 + self.chair_bounce_spring.pos * 0.22
        if self.idle_action == "stretch_yawn":
            body_y -= 9.5 * ia_env_cur
        body_x = self.look_x * 3.2 + self.hip_sway * 0.85
        if idle_pose.get("posture_shift"):
            body_x += math.sin(self.idle_action_progress * math.pi * 2.0) * 10.0

        head_sway = (
            math.sin(self.t * 1.35) * (1.2 if cozy_active else 0.45)
            + fbm_noise(self.t * 0.55, seed=7.1) * 0.85
        ) * (1.0 - 0.65 * self.typing_focus_mix)
        typing_head_tilt = _clamp(self.typing_gaze_smooth_x * 11.25, -0.9, 0.9)
        head_rot_deg = (
            self.look_x * 2.5 * (1.0 - self.typing_focus_mix)
            + typing_head_tilt * self.typing_focus_mix
            + head_sway
        )
        if "head_tilt_deg" in idle_pose:
            head_rot_deg += float(idle_pose["head_tilt_deg"]) * math.sin(self.idle_action_progress * math.pi) * 0.7
        if idle_pose.get("music_bob"):
            head_rot_deg += math.sin(self.t * 7.2) * 4.5
            body_y += abs(math.sin(self.t * 7.2)) * 2.4
        if idle_pose.get("head_nod"):
            nod_env = math.sin(self.idle_action_progress * math.pi)
            jolt = -4.0 * math.sin(((self.idle_action_progress - 0.82) / 0.18) * math.pi) if self.idle_action_progress > 0.82 else 0.0
            head_tx_extra = 0.0
            head_ty_extra = _clamp(10.0 * nod_env + math.sin(self.t * 2.4) * 2.2 * nod_env + jolt, -4.0, 10.0)
        else:
            head_tx_extra = 5.0 * ia_env_cur if self.idle_action == "chin_rest" else (-4.0 * ia_env_cur if self.idle_action == "peek_master" else 0.0)
            head_ty_extra = 3.0 * ia_env_cur if self.idle_action == "chin_rest" else (3.5 * ia_env_cur if self.idle_action == "peek_master" else 0.0)
            head_ty_extra += 3.0 * self.typing_focus_mix
        if dizzy_active:
            head_rot_deg += math.sin(self.t * 16.0) * 4.5
        head_rot_deg = _clamp(head_rot_deg, -9.5, 9.5)

        head_tx = body_x * 0.65 + _clamp(self.look_x * 4.8 + self.hip_sway * 0.25 + head_tx_extra, -7.5, 7.5)
        head_ty = body_y * 0.70 + _clamp(self.look_y * 3.2 + head_ty_extra, -5.0, 7.0)
        self._last_head_tx = head_tx
        self._last_head_ty = head_ty

        # 2D head velocity & acceleration driving 2D hair physics
        head_vx = (head_tx - self._prev_head_tx) / safe_dt
        head_vy = (head_ty - self._prev_head_ty) / safe_dt
        head_ax = _clamp((head_vx - self._prev_head_vx) / safe_dt, -2500.0, 2500.0)
        head_ay = _clamp((head_vy - self._prev_head_vy) / safe_dt, -2500.0, 2500.0)
        self._prev_head_tx, self._prev_head_ty = head_tx, head_ty
        self._prev_head_vx, self._prev_head_vy = head_vx, head_vy

        drag_fx = -self._drag_vel_x * 0.011
        drag_fy = -self._drag_vel_y * 0.009
        back_x = self.hair_back_spring.step(
            -self.look_x * 6.0 - head_ax * 0.0035 + drag_fx, 95.0, 9.5, safe_dt
        )
        back_y = self.hair_back_y_spring.step(
            -head_ay * 0.003 + breath * 0.8 + drag_fy, 105.0, 9.8, safe_dt
        )
        bangs_x = self.bangs_x_spring.step(
            -self.look_x * 2.2 - head_ax * 0.0018 + drag_fx * 0.45, 175.0, 11.2, safe_dt
        )
        bangs_y = self.bangs_y_spring.step(
            -head_ay * 0.0018 + drag_fy * 0.45, 175.0, 11.2, safe_dt
        )
        lock_lx = self.lock_l_spring.step(
            -self.look_x * 4.5 - head_ax * 0.0025 + drag_fx * 0.7, 130.0, 10.0, safe_dt
        )
        lock_ly = self.lock_l_y_spring.step(
            -head_ay * 0.002 + drag_fy * 0.6, 135.0, 10.2, safe_dt
        )
        lock_rx = self.lock_r_spring.step(
            -self.look_x * 4.5 - head_ax * 0.0025 + drag_fx * 0.7, 130.0, 10.0, safe_dt
        )
        lock_ry = self.lock_r_y_spring.step(
            -head_ay * 0.002 + drag_fy * 0.6, 135.0, 10.2, safe_dt
        )
        ahoge_x = self.ahoge_spring.step(
            -self.look_x * 5.0 - head_ax * 0.004 + drag_fx * 0.9, 165.0, 9.0, safe_dt
        )
        ahoge_y = self.ahoge_y_spring.step(
            -head_ay * 0.003 + drag_fy * 0.8, 165.0, 9.0, safe_dt
        )
        # 27-node coupled 2D spring-pendulum hair solver (2x sub-stepped, calm during typing)
        head_rot_vel = _clamp((head_rot_deg - self._prev_head_rot_deg) / safe_dt, -260.0, 260.0)
        self._prev_head_rot_deg = head_rot_deg
        typing_calm = 1.0 - 0.68 * self.typing_focus_mix
        pat_wave = math.sin(self.t * 14.0) * 4.5 if headpat_active else 0.0
        breeze_x = (
            math.sin(self.t * 1.15) * 1.8
            + math.sin(self.t * 2.35 + 1.1) * 0.75
            + fbm_noise(self.t * 0.52, seed=23.4) * 1.15
        ) * typing_calm
        breeze_y = (math.cos(self.t * 1.6 + 0.4) * 0.65 + breath * 0.55) * typing_calm
        sub_dt = min(0.025, safe_dt) * 0.5
        hair_chains_out: dict[str, list[list[float]]] = {}
        for cname, (cnt, base_k, zeta, drag_f) in self._hair_chain_specs.items():
            nodes = self._hair_chains[cname]
            side_sign = -1.0 if cname.endswith("L") else (1.0 if cname.endswith("R") else 0.0)
            rot_drive = head_rot_vel * 0.022 * typing_calm
            ext_x = (
                -self.look_x * (4.0 if "flow" in cname else 2.4) * typing_calm
                - head_ax * 0.0024 * drag_f * 4.0 * typing_calm
                + drag_fx * (drag_f * 4.2)
                + breeze_x * (1.15 if "flow" in cname else (0.95 if "lock" in cname else 0.65))
                + rot_drive * (1.0 if cname == "ahoge" else (0.55 if "flow" in cname else 0.35))
                + (pat_wave * (0.9 if "bangs" in cname or "bun" in cname else 0.45))
                + side_sign * math.sin(self.t * 0.88 + (0.0 if side_sign < 0 else 1.7)) * 0.55 * typing_calm
            )
            ext_y = (
                -head_ay * 0.0020 * drag_f * 4.0 * typing_calm
                + drag_fy * (drag_f * 3.8)
                + breeze_y * (0.9 if "flow" in cname else 0.5)
                + abs(pat_wave) * 0.18
            )
            for _sub in range(2):
                px_prev, py_prev = 0.0, 0.0
                for ni in range(cnt):
                    frac = (ni + 1) / max(1, cnt)
                    k_n = base_k * (1.12 - 0.36 * frac)
                    c_n = 2.0 * zeta * math.sqrt(k_n)
                    tx_n = px_prev * 0.82 + ext_x * (0.28 + 0.72 * frac)
                    ty_n = py_prev * 0.82 + ext_y * (0.28 + 0.72 * frac)
                    nx, ny, nvx, nvy = nodes[ni]
                    ax_n = (tx_n - nx) * k_n - nvx * c_n
                    ay_n = (ty_n - ny) * k_n - nvy * c_n
                    nvx = _clamp(nvx + ax_n * sub_dt, -180.0, 180.0)
                    nvy = _clamp(nvy + ay_n * sub_dt, -180.0, 180.0)
                    nx = _clamp(nx + nvx * sub_dt, -11.0, 11.0)
                    ny = _clamp(ny + nvy * sub_dt, -6.5, 6.5)
                    nodes[ni] = [nx, ny, nvx, nvy]
                    px_prev, py_prev = nx, ny
            hair_chains_out[cname] = [[round(n[0], 3), round(n[1], 3)] for n in nodes]

        # Squash & stretch spring (volume-preserving bounce)
        drag_lean = _clamp(self._drag_vel_y * 0.00004, -0.06, 0.06)
        self.squash_x_spring.step(-drag_lean * 0.75, 190.0, 11.5, safe_dt)
        self.squash_y_spring.step(drag_lean, 190.0, 11.5, safe_dt)
        squash_x = round(_clamp(1.0 + self.squash_x_spring.pos, 0.82, 1.18), 4)
        squash_y = round(_clamp(1.0 + self.squash_y_spring.pos, 0.82, 1.18), 4)

        self.chair_bounce_spring.step(0.0, 115.0, 8.2, safe_dt)
        self.belly_spring.step(0.0, 145.0, 9.5, safe_dt)
        ear_l_bump = self.ear_l_spring.step(0.0, 185.0, 9.5, safe_dt)
        ear_r_bump = self.ear_r_spring.step(0.0, 185.0, 9.5, safe_dt)
        hairpin_bump = self.hairpin_spring.step(0.0, 195.0, 10.0, safe_dt)
        cheek_l_indent = self.cheek_l_spring.step(0.0, 190.0, 10.5, safe_dt)
        cheek_r_indent = self.cheek_r_spring.step(0.0, 190.0, 10.5, safe_dt)
        arm_l_wiggle = self.arm_l_spring.step(0.0, 195.0, 11.0, safe_dt)
        arm_r_wiggle = self.arm_r_spring.step(0.0, 195.0, 11.0, safe_dt)
        kb_tap_bump = self.kb_tap_spring.step(0.0, 210.0, 12.0, safe_dt)
        ear_l_deg += ear_l_bump * 0.25
        ear_r_deg += ear_r_bump * 0.25

        claw_elapsed = self.t - self.claw_slash_start
        claw_slash_progress = claw_elapsed / 0.42 if 0.0 <= claw_elapsed <= 0.42 else -1.0

        scene_mode = (
            self.scene_override
            if self.scene_override != "auto"
            else self.active_scene
        )

        effective_left_down = (
            self.left_down
            or (self.t < self.left_tap_hold_until)
        )
        effective_right_down = (
            self.right_down
            or (self.t < self.right_tap_hold_until)
            or (self.bug_phase == "slap")
        )
        effective_right_pulse = max(self.right_tap_pulse, 0.9 if self.bug_phase == "slap" else 0.0)
        whisper_active = bool(self.whisper_text and self.t < self.whisper_until)
        whisper_text = self.whisper_text if whisper_active else ""

        tail_boost_active = (self.t < self.tail_wag_boost_until) or tail_pet_active
        tail_chain = self._step_tail_chain(
            safe_dt,
            body_tx=body_x,
            body_ty=body_y,
            tail_boost_active=tail_boost_active,
            tail_pet_active=tail_pet_active,
            idle_pose=idle_pose,
            drag_vx=self._drag_vel_x,
            drag_vy=self._drag_vel_y,
        )
        gesture_env = 0.0 if (reach_target_active or dizzy_active or typing_now or self.typing_posture_mix > 0.25 or self.cute_fists_mix > 0.05) else ia_env_cur
        left_arm_pose, right_arm_pose = self._step_arms(
            safe_dt,
            effective_left_down=effective_left_down,
            effective_right_down=effective_right_down,
            body_tx=body_x,
            body_ty=body_y,
            breath=breath,
            idle_pose=idle_pose,
            idle_prog=self.idle_action_progress,
            chase_active=chase_active,
            idle_gesture_env=gesture_env,
        )
        if abs(arm_l_wiggle) > 1e-4:
            left_arm_pose["elbow_deg"] = _clamp(left_arm_pose["elbow_deg"] + arm_l_wiggle * 0.35, -68.0, 68.0)
            left_arm_pose["wrist_deg"] = _clamp(left_arm_pose["wrist_deg"] + arm_l_wiggle * 0.55, -40.0, 40.0)
        if abs(arm_r_wiggle) > 1e-4:
            right_arm_pose["elbow_deg"] = _clamp(right_arm_pose["elbow_deg"] + arm_r_wiggle * 0.35, -68.0, 68.0)
            right_arm_pose["wrist_deg"] = _clamp(right_arm_pose["wrist_deg"] + arm_r_wiggle * 0.55, -40.0, 40.0)
        for k in EXTENDED_KEYS:
            c = k["code"]
            held = c in self.extended_pressed_codes
            side_k = k["side"]
            active_side_k = self._space_active_side if side_k == "space" else ("right" if side_k == "right" else "left")
            tap_hold_ok = (
                (c == self._right_tap_code and self.t < self.right_tap_hold_until)
                if active_side_k == "right"
                else (c == self._left_tap_code and self.t < self.left_tap_hold_until)
            )
            is_active = held or (self.is_hybrid_v6 and tap_hold_ok)
            prev_a = self.key_press_anim.get(c, 0.0)
            if not is_active and prev_a < 0.005:
                self.key_press_anim.pop(c, None)
                self._key_press_start.pop(c, None)
                continue
            if is_active:
                if self.is_hybrid_v6 and not self.compact_perch:
                    kx, ky = get_keycap_stage_pos(self.desk_kb_quad, c, active_side_k)
                    hx, hy = self._right_hand_target if active_side_k == "right" else self._left_hand_target
                    d_key = math.hypot(hx - kx, hy - ky)
                    contact = 1.0 if d_key <= 14.0 else _clamp((34.0 - d_key) / 20.0, 0.0, 1.0)
                    if held and (self.t - self._key_press_start.get(c, self.t)) >= 0.14:
                        contact = max(contact, 0.75)
                    tgt_a = contact
                else:
                    tgt_a = 1.0
            else:
                tgt_a = 0.0
            nxt_a = _exp_blend(prev_a, tgt_a, safe_dt, 0.018 if tgt_a > prev_a else 0.065)
            if nxt_a < 0.005 and not is_active:
                self.key_press_anim.pop(c, None)
                self._key_press_start.pop(c, None)
            else:
                self.key_press_anim[c] = nxt_a
        mouth_viseme, mouth_open_y, mouth_form = self._step_lip_sync(
            safe_dt,
            whisper_active=whisper_active,
            happy_mix=self.happy_mix,
            dizzy_active=dizzy_active,
            idle_pose=idle_pose,
            idle_prog=self.idle_action_progress,
        )

        hair_physics = {
            "back_x": round(back_x, 3),
            "back_y": round(back_y, 3),
            "bangs_x": round(bangs_x, 3),
            "bangs_y": round(bangs_y, 3),
            "lock_l_x": round(lock_lx, 3),
            "lock_l_y": round(lock_ly, 3),
            "lock_r_x": round(lock_rx, 3),
            "lock_r_y": round(lock_ry, 3),
            "ahoge_x": round(ahoge_x, 3),
            "ahoge_y": round(ahoge_y, 3),
            "chains": hair_chains_out,
        }

        idle_gesture_l, idle_gesture_r = _get_idle_gesture_arm_mask(self.idle_action, gesture_env, self.compact_perch)
        wink_r = 0.90 * ia_env_cur if idle_pose.get("wink_r") else 0.0

        w_blink = _clamp(max(blink_mix, wink_r), 0.0, 1.0)
        w_happy = _clamp(self.happy_mix if not dizzy_active else 0.0, 0.0, 1.0)
        w_sleepy = _clamp(
            max(
                self.cozy_mix,
                ia_env_cur if self.idle_action == "desk_doze" else 0.0,
                0.75 if (scene_mode == "night" and self.typing_mix < 0.2) else 0.0,
            ),
            0.0,
            1.0,
        )
        w_comfort = _clamp(
            max(
                0.85 if scene_mode == "comfort" else 0.0,
                ia_env_cur if self.idle_action in ("sip_milk_tea", "warm_paws") else 0.0,
            ),
            0.0,
            1.0,
        )
        w_curious = _clamp(
            max(
                ia_env_cur
                if self.idle_action in ("ear_radar", "look_around", "count_stars", "peek_master", "play_tail", "catch_star")
                else 0.0,
                0.85 if (chase_active or self.bug_phase == "spot") else 0.0,
            ),
            0.0,
            1.0,
        )
        w_focus = _clamp(
            max(
                self.typing_mix if self.typing_mix > 0.35 else 0.0,
                0.85 if scene_mode == "academic" else 0.0,
            ),
            0.0,
            1.0,
        )
        expr_weights: dict[str, float] = {
            "expr_blink": round(w_blink, 4),
            "expr_happy_purr": round(w_happy, 4),
            "expr_focus": round(w_focus, 4),
            "expr_curious": round(w_curious, 4),
            "expr_comfort": round(w_comfort, 4),
            "expr_sleepy": round(w_sleepy, 4),
        }

        walking_in = self.cat_visible and abs(self.entrance_offset_x) > 1.5
        # Mouse tracking grab & pad sweep state (viewer-RIGHT hand + white mouse live in pose_left_tap)
        mouse_want = (
            self.is_hybrid_v6
            and self.mouse_tracking
            and not self.squeezed
            and not self.compact_perch
            and not walking_in
            and not effective_right_down
            and not dizzy_active
            and self.goodnight_phase == "none"
            and self.idle_action == "none"
            and self.cute_fists_mix < 0.05
            and (self.t - self._last_right_typing_at) > 0.35
            and (self.t < self.mouse_active_until)
        )
        self.mouse_grab_mix = _exp_blend(
            self.mouse_grab_mix,
            1.0 if mouse_want else 0.0,
            safe_dt,
            0.09 if mouse_want else 0.14,
        )
        tgt_sw_x = _clamp(self.look_x * 22.0, -22.0, 22.0) if self.mouse_tracking else 0.0
        tgt_sw_y = _clamp(self.look_y * 9.5, -9.5, 9.5) if self.mouse_tracking else 0.0
        self._mouse_prev_sweep_x = self.mouse_sweep_x
        self._mouse_prev_sweep_y = self.mouse_sweep_y
        self.mouse_sweep_x = _exp_blend(self.mouse_sweep_x, tgt_sw_x, safe_dt, 0.075)
        self.mouse_sweep_y = _exp_blend(self.mouse_sweep_y, tgt_sw_y, safe_dt, 0.075)
        sw_vx = (self.mouse_sweep_x - self._mouse_prev_sweep_x) / safe_dt
        tgt_tilt = _clamp(sw_vx * 0.065 + self.mouse_sweep_x * 0.16, -10.5, 10.5)
        self.mouse_tilt_deg = _exp_blend(self.mouse_tilt_deg, tgt_tilt, safe_dt, 0.08)
        self.mouse_click_flash = max(0.0, self.mouse_click_flash - safe_dt * 3.8)

        w_both_tap = 0.0
        w_left_tap = 0.0
        w_right_tap = 0.0
        if not self.is_hybrid_v6 and not self.compact_perch and not walking_in:
            if effective_left_down and effective_right_down:
                w_both_tap = _clamp(
                    max(self.left_tap_pulse, effective_right_pulse, 1.0 if (self.left_down and self.right_down) else 0.0),
                    0.0,
                    1.0,
                )
            elif effective_left_down:
                w_left_tap = _clamp(max(self.left_tap_pulse, 1.0 if self.left_down else 0.0), 0.0, 1.0)
            elif effective_right_down:
                w_right_tap = _clamp(max(effective_right_pulse, 1.0 if self.right_down else 0.0), 0.0, 1.0)
        elif self.is_hybrid_v6 and not self.compact_perch and not walking_in and self.mouse_grab_mix > 0.01:
            # Verified inverted name in build_v6_rig.py / atlas: pose_left_tap = viewer-RIGHT arm + white wireless mouse
            w_left_tap = _clamp(self.mouse_grab_mix, 0.0, 1.0)
        w_knead_kb = (
            _clamp(ia_env_cur, 0.0, 1.0)
            if (self.idle_action == "wipe_keyboard" and not self.compact_perch and not walking_in)
            else 0.0
        )
        w_cute_fists = _clamp(self.cute_fists_mix, 0.0, 1.0) if (self.cute_fists_mix > 0.01 and not walking_in) else 0.0
        pose_weights: dict[str, float] = {
            "pose_left_tap": round(w_left_tap, 4),
            "pose_right_tap": round(w_right_tap, 4),
            "pose_both_tap": round(w_both_tap, 4),
            "pose_knead_kb": round(w_knead_kb, 4),
            "pose_cute_fists": round(w_cute_fists, 4),
        }
        active_pose = max(pose_weights.items(), key=lambda kv: kv[1])[0] if any(v > 0.01 for v in pose_weights.values()) else None

        cubism_params: dict[str, float] = {
            "ParamAngleX": round(self.look_x * 26.0, 3),
            "ParamAngleY": round(-self.look_y * 22.0, 3),
            "ParamAngleZ": round(_clamp(head_rot_deg, -30.0, 30.0), 3),
            "ParamEyeLOpen": round(1.0 - blink_mix, 4),
            "ParamEyeROpen": round(max(0.0, 1.0 - max(blink_mix, wink_r)), 4),
            "ParamEyeBallX": round(self.look_x, 4),
            "ParamEyeBallY": round(-self.look_y, 4),
            "ParamBrowLY": round(self.brow_y, 4),
            "ParamBrowRY": round(self.brow_y, 4),
            "ParamMouthOpenY": round(mouth_open_y, 4),
            "ParamMouthForm": round(mouth_form, 4),
            "ParamCheek": round(self.blush_mix, 4),
            "ParamSmile": round(self.happy_mix, 4),
            "ParamBreath": round(_clamp(0.5 + 0.5 * breath, 0.0, 1.0), 4),
            "ParamBodyAngleX": round(self.look_x * 8.0 + self.hip_sway * 0.5, 3),
            "ParamBodyAngleY": round(body_y * 1.6, 3),
            "ParamBodyAngleZ": round(self.hip_sway * 0.6, 3),
            "ParamSquashX": squash_x,
            "ParamSquashY": squash_y,
            "ParamHairFront": round(_clamp(bangs_x / 10.0, -1.0, 1.0), 4),
            "ParamHairSide": round(_clamp((lock_lx + lock_rx) / 14.0, -1.0, 1.0), 4),
            "ParamHairBack": round(_clamp(back_x / 12.0, -1.0, 1.0), 4),
            "ParamTailWag": round(_clamp(tail_chain[2][0] / 0.35, -1.0, 1.0), 4),
            "ParamArmLShoulder": left_arm_pose["shoulder_deg"],
            "ParamArmLElbow": left_arm_pose["elbow_deg"],
            "ParamArmLHand": left_arm_pose["wrist_deg"],
            "ParamArmRShoulder": right_arm_pose["shoulder_deg"],
            "ParamArmRElbow": right_arm_pose["elbow_deg"],
            "ParamArmRHand": right_arm_pose["wrist_deg"],
        }

        return {
            "t": self.t,
            "breath": breath,
            "look_x": self.look_x,
            "look_y": self.look_y,
            "chair_tx": self.look_x * 1.5,
            "chair_ty": chair_y,
            "body_tx": body_x,
            "body_ty": body_y,
            "head_tx": head_tx,
            "head_ty": head_ty,
            "head_rot_deg": head_rot_deg,
            "iris_dx": self.look_x * float(self.iris_travel.get("maxX", 2.9)),
            "iris_dy": self.look_y * float(self.iris_travel.get("maxY", 2.1)),
            "hair_back_dx": back_x,
            "lock_l_deg": lock_lx * 0.32 + math.sin(self.t * 1.8) * 1.4,
            "lock_r_deg": lock_rx * 0.32 - math.sin(self.t * 1.8 + 0.5) * 1.4,
            "ahoge_deg": ahoge_x * 0.45 + math.sin(self.t * 2.6) * 2.2,
            "ear_l_deg": ear_l_deg,
            "ear_r_deg": ear_r_deg,
            "blink_mix": blink_mix,
            "happy_mix": round(self.happy_mix, 4),
            "cozy_mix": round(self.cozy_mix, 4),
            "blush_mix": round(self.blush_mix, 4),
            "squint_mix": round(self.squint_mix, 4),
            "brow_y": round(self.brow_y, 4),
            "typing_mix": round(self.typing_mix, 4),
            "headpat_active": headpat_active,
            "belly_pet_active": belly_pet_active,
            "belly_squish": self.belly_spring.pos,
            "tail_pet_active": tail_pet_active,
            "cozy_active": cozy_active,
            "left_down": effective_left_down,
            "right_down": effective_right_down,
            "left_tap_pulse": self.left_tap_pulse,
            "right_tap_pulse": effective_right_pulse,
            "whisper_active": whisper_active,
            "whisper_text": whisper_text,
            "whisper_kind": self.whisper_kind,
            "scene_mode": scene_mode,
            "milestone": dict(self.milestone),
            "entrance_phase": self.entrance_phase,
            "cat_visible": self.cat_visible,
            "entrance_offset_x": self.entrance_offset_x,
            "entrance_hop_y": self.entrance_hop_y,
            "squeezed": self.squeezed,
            "squeeze_progress": self.squeeze_progress,
            "squeeze_quote": self.squeeze_quote,
            "desk_active_keys": list(self.desk_active_keys),
            "recent_typed_text": self.recent_typed_text,
            "evolution_flash": self.evolution_flash,
            "chase_active": chase_active,
            "claw_slash_progress": claw_slash_progress,
            "claw_slash_side": self.claw_slash_side,
            "dizzy_active": dizzy_active,
            "bug_phase": self.bug_phase,
            "bug_x": self.bug_x,
            "bug_y": self.bug_y,
            "bug_progress": self.bug_progress,
            "goodnight_phase": self.goodnight_phase,
            "goodnight_alpha": self.goodnight_alpha,
            "goodnight_summary": dict(self.goodnight_summary),
            "goodnight_finished": self.goodnight_finished,
            # v5 ArtMesh & Cubism extensions
            "params": cubism_params,
            "mouth_viseme": mouth_viseme,
            "mouth_open_y": round(mouth_open_y, 4),
            "mouth_form": round(mouth_form, 4),
            "tail_chain": tail_chain,
            "left_arm_pose": dict(left_arm_pose),
            "right_arm_pose": dict(right_arm_pose),
            "arm_joints": {k: dict(v) for k, v in self.arm_joints.items()},
            "idle_action": self.idle_action,
            "idle_action_progress": round(self.idle_action_progress, 4),
            "idle_gesture_l": round(idle_gesture_l, 4),
            "idle_gesture_r": round(idle_gesture_r, 4),
            "wink_r": round(wink_r, 4),
            "squash_x": squash_x,
            "squash_y": squash_y,
            "compact_perch": self.compact_perch,
            "hair_physics": hair_physics,
            "walk_stride_phase": round(self.walk_stride_phase, 4),
            "hip_sway": round(self.hip_sway, 3),
            "arm_swing": round(self.arm_swing, 3),
            "typing_posture_mix": round(self.typing_posture_mix, 4),
            "typing_focus_mix": round(self.typing_focus_mix, 4),
            "key_press_anim": dict(self.key_press_anim),
            "fingers": {
                side: [dict(f) for f in self.fingers[side]] for side in ("left", "right")
            },
            "reach_mix": round(self.reach_mix, 4),
            "reach_grab_curl": round(self.reach_grab_curl, 4),
            "reach_side": self.claw_slash_side,
            "cursor_target_bx": round(self.cursor_target_bx, 2),
            "cursor_target_by": round(self.cursor_target_by, 2),
            "use_articulated_hands": bool(not self.is_hybrid_v6 and not self.squeezed and not self.compact_perch and self.cute_fists_mix < 0.35),
            "is_hybrid_v6": self.is_hybrid_v6,
            "rig_model": self.rig_model,
            "expr_weights": expr_weights,
            "pose_weights": pose_weights,
            "active_pose": active_pose,
            "skin": str(self.manifest.get("skin") or ("grown-adult" if self.is_hybrid_v6 else "starry-modest")),
            "hairpin_bump": round(hairpin_bump, 4),
            "cheek_l_indent": round(cheek_l_indent, 4),
            "cheek_r_indent": round(cheek_r_indent, 4),
            "kb_tap_offset": round(kb_tap_bump * 0.08, 4),
            "cute_fists_mix": round(self.cute_fists_mix, 4),
            "fish_phase": self.fish_phase,
            "fish_progress": round(self.fish_progress, 4),
            "fish_bites": int(self.fish_bites),
            "tail_wag_boost": tail_boost_active,
            "language": self._resolved_lang(),
            "mouse_grab_mix": round(self.mouse_grab_mix, 4),
            "mouse_sweep_x": round(self.mouse_sweep_x, 3),
            "mouse_sweep_y": round(self.mouse_sweep_y, 3),
            "mouse_tilt_deg": round(self.mouse_tilt_deg, 3),
            "mouse_click_flash": round(self.mouse_click_flash, 4),
            "wpm": self.get_wpm(),
            "keys_per_5s": self.get_keys_per_5s(),
            "center_reach_left": round(self._left_center_reach, 3),
            "center_reach_right": round(self._right_center_reach, 3),
            "left_active_key": self._left_active_key_code if effective_left_down else None,
            "right_active_key": self._right_active_key_code if effective_right_down else None,
            "active_key_x_left": round(float(self._left_hand_target[0]), 2),
            "active_key_x_right": round(float(self._right_hand_target[0]), 2),
        }
