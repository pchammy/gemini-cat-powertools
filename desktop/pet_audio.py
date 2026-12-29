"""Zero-dependency procedural WAV synthesizer and QtMultimedia audio manager for Gemini Cat."""

from __future__ import annotations

import logging
import math
import os
import random
import struct
import time
import wave
from pathlib import Path
from typing import Any

from pet_platform import default_plugin_data_dir

_LOG = logging.getLogger("gemini_cat.audio")

_SAMPLE_RATE = 22050
AUDIO_CLIP_NAMES: tuple[str, ...] = ("purr", "chirp", "tick", "crunch", "chime")
AUDIO_CHANNELS: tuple[str, ...] = ("typing", "purr", "chime")
CLIP_CHANNEL_MAP: dict[str, str] = {
    "tick": "typing",
    "purr": "purr",
    "crunch": "purr",
    "chime": "chime",
    "chirp": "chime",
}
_MIN_INTERVAL_SEC: dict[str, float] = {
    "purr": 0.45,
    "chirp": 0.35,
    "tick": 0.045,
    "crunch": 0.25,
    "chime": 0.4,
}


def _clamp_s16(sample: float) -> int:
    val = int(round(max(-1.0, min(1.0, sample)) * 32767.0))
    return max(-32768, min(32767, val))


def _write_wav_mono_s16(path: Path, samples: list[float], sample_rate: int = _SAMPLE_RATE) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / f".{path.name}.{os.getpid()}.{time.monotonic_ns()}.tmp"
    packed = struct.pack(f"<{len(samples)}h", *(_clamp_s16(s) for s in samples))
    try:
        with wave.open(str(tmp), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sample_rate)
            wf.writeframes(packed)
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass
    return path


def synthesize_clip_samples(name: str, sample_rate: int = _SAMPLE_RATE) -> list[float]:
    """Generate soft procedural PCM samples in [-1, 1] for built-in cat companion SFX."""
    rng = random.Random(42)
    if name == "purr":
        dur = 0.85
        n = int(sample_rate * dur)
        out: list[float] = []
        for i in range(n):
            t = i / sample_rate
            env = math.sin(math.pi * min(1.0, t / dur)) ** 0.75
            breath = 0.55 + 0.45 * math.sin(2.0 * math.pi * 2.35 * t)
            rumble = 0.6 * math.sin(2.0 * math.pi * 26.0 * t) + 0.25 * math.sin(2.0 * math.pi * 52.0 * t)
            texture = (rng.random() * 2.0 - 1.0) * 0.08 * (0.5 + 0.5 * math.sin(2.0 * math.pi * 24.0 * t))
            out.append((rumble + texture) * env * breath * 0.42)
        return out
    if name == "chirp":
        dur = 0.24
        n = int(sample_rate * dur)
        out = []
        phase = 0.0
        for i in range(n):
            u = i / max(1, n - 1)
            freq = 660.0 + 460.0 * math.sin(u * math.pi * 0.85) + 90.0 * math.sin(u * math.pi * 2.0)
            phase += (2.0 * math.pi * freq) / sample_rate
            env = math.sin(math.pi * u) ** 0.65
            sig = 0.75 * math.sin(phase) + 0.22 * math.sin(phase * 2.0)
            out.append(sig * env * 0.34)
        return out
    if name == "tick":
        dur = 0.042
        n = int(sample_rate * dur)
        out = []
        for i in range(n):
            t = i / sample_rate
            env = math.exp(-t * 145.0)
            thock = math.sin(2.0 * math.pi * 195.0 * t) * 0.55
            snap = (rng.random() * 2.0 - 1.0) * math.exp(-t * 280.0) * 0.42
            out.append((thock + snap) * env * 0.38)
        return out
    if name == "crunch":
        dur = 0.20
        n = int(sample_rate * dur)
        out = []
        prev = 0.0
        for i in range(n):
            t = i / sample_rate
            u = i / max(1, n - 1)
            pulse = max(0.0, math.sin(u * math.pi * 3.0)) ** 1.4
            noise = rng.random() * 2.0 - 1.0
            hp = noise - prev * 0.65
            prev = noise
            env = math.sin(math.pi * u) ** 0.45 * (0.4 + 0.6 * pulse)
            out.append(hp * env * 0.28)
        return out
    if name == "chime":
        dur = 0.56
        n = int(sample_rate * dur)
        out = []
        for i in range(n):
            t = i / sample_rate
            n1 = math.sin(2.0 * math.pi * 783.99 * t) * math.exp(-t * 6.5)  # G5
            t2 = max(0.0, t - 0.09)
            n2 = (math.sin(2.0 * math.pi * 1046.50 * t2) * math.exp(-t2 * 5.8)) if t >= 0.09 else 0.0  # C6
            t3 = max(0.0, t - 0.17)
            n3 = (math.sin(2.0 * math.pi * 1318.51 * t3) * math.exp(-t3 * 5.2)) if t >= 0.17 else 0.0  # E6
            attack = min(1.0, t / 0.008)
            out.append((n1 * 0.42 + n2 * 0.38 + n3 * 0.30) * attack * 0.36)
        return out
    raise ValueError(f"Unknown audio clip name: {name}")


class PetAudioManager:
    """Optional QSoundEffect player backed by synthesized local WAV clips with safe headless fallback."""

    def __init__(
        self,
        cache_dir: Path | str | None = None,
        *,
        muted: bool = False,
        volume: float = 0.35,
        focus_auto_mute: bool = True,
        channels: dict[str, bool] | None = None,
        enabled: bool = True,
        lazy: bool = True,
    ) -> None:
        self.cache_dir = (
            Path(cache_dir)
            if cache_dir is not None
            else default_plugin_data_dir() / "audio_cache"
        )
        self.enabled = bool(enabled)
        self.muted = bool(muted)
        self.volume = max(0.0, min(1.0, float(volume)))
        self.focus_auto_mute = bool(focus_auto_mute)
        self._channels: dict[str, bool] = {ch: True for ch in AUDIO_CHANNELS}
        if isinstance(channels, dict):
            self.set_channels(channels)
        self._clip_paths: dict[str, Path] = {}
        self._effects: dict[str, Any] = {}
        self._last_play_at: dict[str, float] = {}
        self._backend_failed = False
        self._qsound_cls: Any = None
        self._qurl_cls: Any = None
        if not lazy:
            self.ensure_clips()

    def _is_headless(self) -> bool:
        return os.environ.get("QT_QPA_PLATFORM", "").strip().lower() in ("offscreen", "minimal")

    def _ensure_qt_multimedia(self) -> bool:
        if self._backend_failed or self._is_headless():
            return False
        if self._qsound_cls is not None and self._qurl_cls is not None:
            return True
        try:
            from PyQt6.QtCore import QUrl
            from PyQt6.QtMultimedia import QSoundEffect

            self._qsound_cls = QSoundEffect
            self._qurl_cls = QUrl
            return True
        except Exception as exc:
            _LOG.debug("QtMultimedia unavailable, audio muted gracefully: %s", exc)
            self._backend_failed = True
            return False

    def is_available(self) -> bool:
        return self.enabled and self._ensure_qt_multimedia()

    def ensure_clips(self) -> dict[str, Path]:
        out: dict[str, Path] = {}
        for name in AUDIO_CLIP_NAMES:
            target = self.cache_dir / f"gemini_cat_{name}.wav"
            try:
                if not target.exists() or target.stat().st_size < 64:
                    _write_wav_mono_s16(target, synthesize_clip_samples(name))
                out[name] = target
            except OSError as exc:
                _LOG.debug("Failed to synthesize clip %s: %s", name, exc)
        self._clip_paths = out
        return dict(out)

    def _get_effect(self, name: str) -> Any | None:
        if name in self._effects:
            return self._effects[name]
        if not self._ensure_qt_multimedia():
            return None
        path = self._clip_paths.get(name)
        if path is None or not path.exists():
            self.ensure_clips()
            path = self._clip_paths.get(name)
        if path is None or not path.exists():
            return None
        try:
            eff = self._qsound_cls()
            eff.setSource(self._qurl_cls.fromLocalFile(str(path)))
            eff.setVolume(self.volume)
            self._effects[name] = eff
            return eff
        except Exception as exc:
            _LOG.debug("Failed to initialize QSoundEffect for %s: %s", name, exc)
            self._backend_failed = True
            return None

    @property
    def channels(self) -> dict[str, bool]:
        return dict(self._channels)

    def get_channel_enabled(self, channel: str) -> bool:
        key = str(channel or "").strip().lower()
        return bool(self._channels.get(key, True))

    def set_channel_enabled(self, channel: str, enabled: bool) -> None:
        key = str(channel or "").strip().lower()
        if key in AUDIO_CHANNELS:
            self._channels[key] = bool(enabled)

    def set_channels(self, channels: dict[str, bool]) -> None:
        if not isinstance(channels, dict):
            return
        for key in AUDIO_CHANNELS:
            if key in channels:
                self._channels[key] = bool(channels[key])

    def set_enabled(self, enabled: bool) -> None:
        self.muted = not bool(enabled)

    def set_muted(self, muted: bool) -> None:
        self.muted = bool(muted)

    def set_volume(self, volume: float) -> None:
        self.volume = max(0.0, min(1.0, float(volume)))
        for eff in self._effects.values():
            try:
                eff.setVolume(self.volume)
            except Exception as exc:
                _LOG.debug("Audio setVolume failed: %s", exc)

    def set_focus_auto_mute(self, enabled: bool) -> None:
        self.focus_auto_mute = bool(enabled)

    def play(self, name: str, *, focus_mode: bool = False) -> bool:
        if not self.enabled or self.muted or self.volume <= 0.001:
            return False
        if self.focus_auto_mute and focus_mode:
            return False
        if name not in AUDIO_CLIP_NAMES:
            return False
        ch = CLIP_CHANNEL_MAP.get(name, "")
        if ch and not self._channels.get(ch, True):
            return False
        now = time.monotonic()
        min_gap = _MIN_INTERVAL_SEC.get(name, 0.15)
        if (now - self._last_play_at.get(name, -10.0)) < min_gap:
            return False
        eff = self._get_effect(name)
        if eff is None:
            return False
        try:
            eff.setVolume(self.volume)
            eff.play()
            self._last_play_at[name] = now
            return True
        except Exception as exc:
            _LOG.debug("Audio playback failed for %s: %s", name, exc)
            return False

    def cleanup(self) -> None:
        for eff in self._effects.values():
            try:
                eff.stop()
                eff.deleteLater()
            except Exception as exc:
                _LOG.debug("Audio effect cleanup failed: %s", exc)
        self._effects.clear()
