"""Zero-dependency simulation data types and semantic pose aliases for Gemini Cat Desktop Pet."""

from __future__ import annotations

from dataclasses import dataclass

# Verified historical inverted atlas layer names in build_v6_rig.py / catRigManifest*.json:
# - pose_left_tap actually renders the viewer-RIGHT arm gripping the white wireless mouse.
# - pose_right_tap actually renders the viewer-LEFT arm typing pose.
POSE_LAYER_ALIASES: dict[str, str] = {
    "pose_viewer_right_mouse": "pose_left_tap",
    "pose_viewer_left_tap": "pose_right_tap",
}


def resolve_pose_layer_alias(name: str) -> str:
    """Resolve semantic pose layer aliases to canonical manifest layer names."""
    key = str(name or "").strip()
    return POSE_LAYER_ALIASES.get(key, key)


@dataclass
class SpringValue:
    pos: float = 0.0
    vel: float = 0.0

    def step(self, target: float, stiffness: float, damping: float, dt: float) -> float:
        # Symplectic (semi-implicit) Euler with sub-stepping for stiff springs at low FPS.
        safe_dt = max(0.0, float(dt))
        steps = 2 if (stiffness * safe_dt * safe_dt) > 0.25 else 1
        h = safe_dt / steps
        for _ in range(steps):
            acc = (target - self.pos) * stiffness - self.vel * damping
            self.vel += acc * h
            self.pos += self.vel * h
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
