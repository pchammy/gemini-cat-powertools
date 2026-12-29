"""Security, stability, performance, and SSOT audit regression tests for desktop pet."""

from __future__ import annotations

import ast
import contextlib
import io
import json
import logging
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
DESKTOP_DIR = PLUGIN_ROOT / "desktop"
if str(DESKTOP_DIR) not in sys.path:
    sys.path.insert(0, str(DESKTOP_DIR))

from PyQt6.QtGui import QColor, QImage, QPainter  # noqa: E402
from PyQt6.QtCore import QRectF  # noqa: E402
from PyQt6.QtWidgets import QApplication  # noqa: E402

import gemini_cat_pet  # noqa: E402
import pet_owner_style  # noqa: E402
import pet_platform  # noqa: E402
import pet_roadmap  # noqa: E402
from pet_core import RigSimulation, TypingStatsTracker, load_rig_manifest  # noqa: E402
from pet_mesh_renderer import CharacterStageRenderer  # noqa: E402


class SecurityAuditPythonTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._app = QApplication.instance() or QApplication([])

    def test_t3_typing_stats_lock_protocol_and_stale_recovery(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            tmp = Path(raw)
            target = tmp / "typing-stats.json"
            lock_path = tmp / "typing-stats.json.lock"

            # Stale lock with dead PID is reclaimed and removed cleanly on exit
            lock_path.write_text("99999999:1000:deadbeef", encoding="utf-8")
            ran = []
            pet_platform.with_file_lock(target, lambda: ran.append(True))
            self.assertEqual(ran, [True])
            self.assertFalse(lock_path.exists())

            # Expired lock (>15s) owned by a new holder token must NOT be deleted by old holder
            def _steal() -> None:
                self.assertTrue(lock_path.exists())
                token = lock_path.read_text(encoding="utf-8")
                parts = token.split(":")
                self.assertEqual(len(parts), 3, f"expected pid:tsMs:rand token, got {token!r}")
                lock_path.write_text("88888888:123456:newholder", encoding="utf-8")

            pet_platform.with_file_lock(target, _steal)
            self.assertTrue(lock_path.exists())
            self.assertEqual(lock_path.read_text(encoding="utf-8"), "88888888:123456:newholder")
            lock_path.unlink(missing_ok=True)

            # Atomic read-modify-write via TypingStatsTracker merges counts accurately
            tracker = TypingStatsTracker(data_dir=tmp, sidecar_url="http://127.0.0.1:9")
            tracker.record_key("KeyA")
            tracker.record_key("KeyB")
            self.assertTrue(tracker.flush(force=True))
            stats = tracker.load_stats()
            self.assertEqual(stats["totalChars"], 2)
            self.assertFalse((tmp / "typing-stats.json.lock").exists())

    def test_t4_mixed_dpi_monitor_coordinate_mapping(self) -> None:
        # Primary 100% (1920x1080), secondary 200% at physical x=1920..5760
        primary_scr = SimpleNamespace(
            name=lambda: r"\\.\DISPLAY1",
            devicePixelRatio=lambda: 1.0,
            geometry=lambda: SimpleNamespace(x=lambda: 0, y=lambda: 0, width=lambda: 1920, height=lambda: 1080),
        )
        secondary_scr = SimpleNamespace(
            name=lambda: r"\\.\DISPLAY2",
            devicePixelRatio=lambda: 2.0,
            geometry=lambda: SimpleNamespace(x=lambda: 1920, y=lambda: 0, width=lambda: 1920, height=lambda: 1080),
        )
        mapped = pet_platform.map_physical_rect_to_qt_logical(
            (2220, 200, 1200, 800),
            fg_hwnd=1234,
            screens=[primary_scr, secondary_scr],
            monitor_info=((1920, 0, 3840, 2160), r"\\.\DISPLAY2", 99),
            dpi_scale=2.0,
        )
        self.assertEqual(mapped, (2070, 100, 600, 400))

    def test_t5_default_hotkeys_do_not_steal_alt_1_to_5(self) -> None:
        specs = gemini_cat_pet._HOTKEY_SPECS
        self.assertGreaterEqual(len(specs), 12)
        for name, need_cas, _need_alt, _vk in specs:
            self.assertTrue(need_cas, f"Hotkey {name!r} must require Ctrl+Alt+Shift instead of plain Alt+")
        exp_names = {s[0] for s in specs}
        for i in range(1, 6):
            self.assertIn(f"exp{i}", exp_names)

    def test_t9_fullscreen_excludes_wallpaper_and_shell_windows(self) -> None:
        with patch.object(pet_platform, "query_user_notification_state", return_value=2):
            for cls_name in ("WorkerW", "Progman", "Shell_TrayWnd", "WallpaperEngine", "WPEMain", "LivelyWallpaper", "RainmeterMeterWindow"):
                with (
                    patch.object(pet_platform, "get_window_class_name", return_value=cls_name),
                    patch.object(pet_platform, "get_process_name_for_pid", return_value="explorer"),
                    patch.object(pet_platform, "get_monitor_rect_for_window", return_value=(0, 0, 1920, 1080)),
                ):
                    self.assertFalse(
                        pet_platform.is_fullscreen_app_active(999, (0, 0, 1920, 1080), own_hwnd=1, own_pid=10, fg_pid=20),
                        f"{cls_name} must not trigger fullscreen hide",
                    )
            for proc_name in ("wallpaper64.exe", "wallpaper32.exe", "lively.exe", "rainmeter.exe", "translucenttb.exe"):
                with (
                    patch.object(pet_platform, "get_window_class_name", return_value="CustomHost"),
                    patch.object(pet_platform, "get_process_name_for_pid", return_value=proc_name.removesuffix(".exe")),
                    patch.object(pet_platform, "get_monitor_rect_for_window", return_value=(0, 0, 1920, 1080)),
                ):
                    self.assertFalse(
                        pet_platform.is_fullscreen_app_active(999, (0, 0, 1920, 1080), own_hwnd=1, own_pid=10, fg_pid=20),
                        f"{proc_name} must not trigger fullscreen hide",
                    )

    def test_t10_ctypes_signatures_declared_explicitly(self) -> None:
        plat_src = (DESKTOP_DIR / "pet_platform.py").read_text(encoding="utf-8")
        tree = ast.parse(plat_src)
        assigned_argtypes: set[str] = set()
        assigned_restype: set[str] = set()
        aliases: dict[str, str] = {}
        for node in ast.walk(tree):
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Attribute):
                for tgt in node.targets:
                    if isinstance(tgt, ast.Name):
                        aliases[tgt.id] = node.value.attr

        def _collect_target(node: ast.AST) -> None:
            if isinstance(node, (ast.Tuple, ast.List)):
                for elt in node.elts:
                    _collect_target(elt)
            elif isinstance(node, ast.Attribute) and node.attr in ("argtypes", "restype"):
                fn_name = (
                    node.value.attr
                    if isinstance(node.value, ast.Attribute)
                    else aliases.get(node.value.id, "")
                    if isinstance(node.value, ast.Name)
                    else ""
                )
                if fn_name:
                    if node.attr == "argtypes":
                        assigned_argtypes.add(fn_name)
                    else:
                        assigned_restype.add(fn_name)

        for node in ast.walk(tree):
            if isinstance(node, ast.Assign):
                for tgt in node.targets:
                    _collect_target(tgt)
        for required_fn in (
            "RegisterHotKey",
            "UnregisterHotKey",
            "SetWindowsHookExW",
            "UnhookWindowsHookEx",
            "CallNextHookEx",
            "GetForegroundWindow",
            "GetWindowTextW",
            "GetWindowThreadProcessId",
            "OpenProcess",
            "TerminateProcess",
            "CryptProtectData",
            "CryptUnprotectData",
            "LocalFree",
            "GetDpiForMonitor",
            "SystemParametersInfoW",
        ):
            self.assertIn(required_fn, assigned_argtypes, f"{required_fn} missing argtypes")
            self.assertIn(required_fn, assigned_restype, f"{required_fn} missing restype")

    def test_t11_crash_excepthooks_write_rotating_log(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            tmp = Path(raw)
            prev_sys = sys.excepthook
            prev_thr = threading.excepthook
            try:
                log_path = pet_platform.install_crash_excepthooks(tmp)
                self.assertIsNotNone(log_path)
                assert log_path is not None
                self.assertEqual(log_path.parent, tmp / "logs")
                # Invoke the installed hook directly with a synthetic exception
                try:
                    raise RuntimeError("synthetic_crash_probe")
                except RuntimeError:
                    exc_type, exc_val, exc_tb = sys.exc_info()
                    with contextlib.redirect_stderr(io.StringIO()):
                        sys.excepthook(exc_type, exc_val, exc_tb)
                for h in list(logging.getLogger("gemini_cat").handlers):
                    try:
                        h.flush()
                    except Exception:
                        pass
                content = log_path.read_text(encoding="utf-8")
                self.assertIn("synthetic_crash_probe", content)
            finally:
                sys.excepthook = prev_sys
                threading.excepthook = prev_thr
                pkg_log = logging.getLogger("gemini_cat")
                for h in list(pkg_log.handlers):
                    if isinstance(h, logging.FileHandler) and str(tmp) in str(getattr(h, "baseFilename", "")):
                        pkg_log.removeHandler(h)
                        h.close()

    def test_t12_missing_atlas_renders_visible_fallback_error_card(self) -> None:
        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.json")
        renderer = CharacterStageRenderer(None, plugin_root=PLUGIN_ROOT)
        with self.assertLogs("gemini_cat.renderer", level="ERROR"):
            renderer.set_atlas(PLUGIN_ROOT / "media" / "__nonexistent_atlas__.webp", manifest)
        self.assertIsNotNone(renderer.atlas_load_error)
        self.assertEqual(renderer.renderer_kind, "error")

        img = QImage(320, 280, QImage.Format.Format_ARGB32_Premultiplied)
        img.fill(QColor(0, 0, 0, 0))
        p = QPainter(img)
        try:
            renderer.render_to_painter(p, QRectF(0, 0, 320, 280), {"scene_mode": "casual", "language": "zh"})
        finally:
            p.end()
        # Ensure error card drew visible opaque pixels instead of leaving canvas blank
        has_opaque = any(img.pixelColor(x, y).alpha() > 100 for x in range(60, 260, 10) for y in range(60, 220, 10))
        self.assertTrue(has_opaque, "missing atlas fallback must paint visible error card")

    def test_t13_long_key_hold_does_not_auto_release(self) -> None:
        manifest = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.json")
        sim = RigSimulation(manifest)
        sim.skip_entrance()
        sim.apply_extended_pressed_codes({"KeyG"})
        fk = None
        for _ in range(200):  # 4.0 seconds continuous hold (> 0.55s and > 3.0s)
            fk = sim.step(0.02)
        assert fk is not None
        self.assertGreaterEqual(fk["key_press_anim"].get("KeyG", 0.0), 0.99)
        self.assertGreaterEqual(fk["typing_posture_mix"], 0.99)
        self.assertTrue(fk["right_down"] or fk["left_down"])
        # Release cleanly decays
        sim.apply_extended_pressed_codes(set())
        for _ in range(60):
            fk_rel = sim.step(0.02)
        self.assertLess(fk_rel["key_press_anim"].get("KeyG", 0.0), 0.1)

    def test_s3_and_p4_terminal_exclusion_and_event_driven_listener(self) -> None:
        for proc, title in (
            ("WindowsTerminal.exe", "PowerShell"),
            ("pwsh.exe", "Admin"),
            ("cmd.exe", "Command Prompt"),
            ("alacritty.exe", "dev"),
            ("Code.exe", "ssh prod@server - Visual Studio Code"),
            ("Antigravity.exe", "sudo npm login"),
            ("Antigravity.exe", "Enter passphrase for key"),
        ):
            self.assertTrue(
                pet_platform.is_sensitive_or_terminal_window(proc, title),
                f"must exclude ({proc!r}, {title!r})",
            )
            self.assertFalse(pet_platform.is_allowed_key_poll_foreground(999, title, 123, proc_name=proc))
        self.assertFalse(pet_platform.is_sensitive_or_terminal_window("Antigravity.exe", "main.py - Antigravity"))
        self.assertTrue(hasattr(pet_platform, "Win32LowLevelKeyListener"))

    def test_s5_roadmap_allowlist_and_option_b_temp_subdirs(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            tmp = Path(raw)
            data_dir = tmp / "data"
            allowed_ws = tmp / "allowed-ws"
            outside_ws = tmp / "outside-ws"
            for d in (data_dir, allowed_ws / "ProjA", outside_ws / "ProjB"):
                d.mkdir(parents=True, exist_ok=True)
            doc = json.dumps({"version": 1, "project": "P", "name": "P", "layers": [], "items": []})
            (allowed_ws / "ProjA" / pet_roadmap.ROADMAP_FILENAME).write_text(doc, encoding="utf-8")
            (outside_ws / "ProjB" / pet_roadmap.ROADMAP_FILENAME).write_text(doc, encoding="utf-8")

            # Forbidden bare temp root, drive root, home, and Windows dirs
            self.assertTrue(pet_roadmap._is_forbidden_roadmap_root(Path(tempfile.gettempdir())))
            self.assertTrue(pet_roadmap._is_forbidden_roadmap_root(Path.home()))
            if sys.platform == "win32":
                self.assertTrue(pet_roadmap._is_forbidden_roadmap_root(Path("C:\\")))
                local_app = os.environ.get("LOCALAPPDATA")
                if local_app:
                    self.assertTrue(pet_roadmap._is_forbidden_roadmap_root(Path(local_app)))
                    self.assertTrue(pet_roadmap._is_forbidden_roadmap_root(Path(local_app) / "Programs"))
            # Proper temp subdir allowed under Option B
            self.assertFalse(pet_roadmap._is_forbidden_roadmap_root(allowed_ws))

            # Explicit allowlist blocks outside directories and traversal exports
            with patch.dict(os.environ, {"GCP_ROADMAP_ALLOWED_ROOTS": str(allowed_ws)}):
                store = pet_roadmap.FeatureRoadmapStore(data_dir=data_dir, sidecar_url="http://127.0.0.1:1")
                ok = store.register_root(str(allowed_ws))
                self.assertEqual(len(ok["projects"]), 1)
                denied = store.register_root(str(outside_ws))
                self.assertFalse(denied.get("ok", True))

    def test_s6_dpapi_envelope_and_legacy_plaintext_migration(self) -> None:
        if sys.platform != "win32":
            self.skipTest("DPAPI test requires Windows")
        with tempfile.TemporaryDirectory() as raw:
            secret_file = Path(raw) / "owner-style-secret.json"
            payload = {"aiApiKey": "sk-dpapi-secret-value-12345"}
            self.assertTrue(pet_platform.write_secret_json_secure(secret_file, payload))
            raw_obj = json.loads(secret_file.read_text(encoding="utf-8"))
            self.assertTrue(pet_platform.is_dpapi_envelope(raw_obj))
            self.assertEqual(raw_obj["dpapi"], True)
            self.assertEqual(raw_obj["v"], 1)
            self.assertNotIn("sk-dpapi-secret-value-12345", secret_file.read_text(encoding="utf-8"))
            loaded = pet_platform.read_secret_json_secure(secret_file, migrate=False)
            self.assertEqual(loaded["aiApiKey"], "sk-dpapi-secret-value-12345")

            # Legacy plaintext transparently migrates to DPAPI envelope on read
            legacy_file = Path(raw) / "sidecar-auth.json"
            legacy_file.write_text(json.dumps({"token": "tok-migrate-999", "port": 47121}), encoding="utf-8")
            migrated_val = pet_platform.read_secret_json_secure(legacy_file, migrate=True)
            self.assertEqual(migrated_val["token"], "tok-migrate-999")
            migrated_raw = json.loads(legacy_file.read_text(encoding="utf-8"))
            self.assertTrue(pet_platform.is_dpapi_envelope(migrated_raw))

    def test_s8_redaction_parity(self) -> None:
        samples = [
            ("posix_home", "read /home/alice/.ssh/id_rsa please", "alice"),
            ("macos_users", "cat /Users/bob/secrets.txt", "bob"),
            ("db_uri", "postgres://admin:superpw99@db.local:5432/app", "superpw99"),
            ("pem", "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----", "MIIEpAIBAAKCAQEA"),
            ("export_env", 'export API_KEY="topsecret123"', "topsecret123"),
            ("ps_env", "$env:OPENAI_API_KEY='pssecret456'", "pssecret456"),
            ("cmd_set", "set MY_SECRET=cmdsecret789\n", "cmdsecret789"),
        ]
        for label, text, leaked in samples:
            out = pet_owner_style.redact_secrets(text)
            self.assertNotIn(leaked, out, f"S8 failed to redact {label}: {out!r}")

    def test_s9_and_s10_pid_identity_and_verified_pythonw(self) -> None:
        # S9: wrong exe/title must NOT verify as pet process
        self.assertFalse(pet_platform.is_verified_pet_process(0))
        self.assertFalse(pet_platform.is_verified_pet_process(os.getpid(), exe_path=r"C:\Windows\System32\notepad.exe", hwnd_titles=["Untitled - Notepad"]))

        # S10: relative or temp python paths must be rejected
        self.assertIsNone(pet_platform.resolve_verified_pythonw_executable("python.exe"))
        with tempfile.TemporaryDirectory() as raw:
            fake_py = Path(raw) / "python.exe"
            fake_pyw = Path(raw) / "pythonw.exe"
            fake_py.write_text("", encoding="utf-8")
            fake_pyw.write_text("", encoding="utf-8")
            self.assertIsNone(pet_platform.resolve_verified_pythonw_executable(fake_py))

    def test_a5_json_manifest_and_reduced_motion(self) -> None:
        manifest_js = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.js")
        manifest_json = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.json")
        self.assertEqual(manifest_js, manifest_json)

        sim = RigSimulation(manifest_json)
        sim.skip_entrance()
        sim.set_reduced_motion(True)
        self.assertTrue(sim.reduced_motion)
        f1 = sim.step(0.05)
        f2 = sim.step(0.35)
        self.assertTrue(f1["reduced_motion"])
        self.assertTrue(f2["reduced_motion"])
        self.assertAlmostEqual(f1.get("breath", 0.0), 0.0, places=5)
        self.assertAlmostEqual(f2.get("breath", 0.0), 0.0, places=5)

        with patch.dict(os.environ, {"GCP_REDUCED_MOTION": "1"}):
            self.assertTrue(pet_platform.get_os_reduced_motion())
        with patch.dict(os.environ, {"GCP_REDUCED_MOTION": "0"}):
            self.assertFalse(pet_platform.get_os_reduced_motion())

    def test_stab01_no_qwidget_native_event_and_atexit_dedup(self) -> None:
        # PyQt6 6.11 QWidget.nativeEvent calling super() crashes in QtCore.pyd+0x249b0; must use QAbstractNativeEventFilter.
        self.assertNotIn("nativeEvent", gemini_cat_pet.GeminiCatPetWindow.__dict__)
        self.assertTrue(hasattr(gemini_cat_pet, "_Win32HotkeyEventFilter"))

        # closeEvent must close _roadmap_popup as well
        src = (DESKTOP_DIR / "gemini_cat_pet.py").read_text(encoding="utf-8")
        self.assertIn("self._roadmap_popup", src.split("def closeEvent")[1])
        self.assertIn("enable_faulthandler_log", src.split("def main(")[1])

        # Win32LowLevelKeyListener.start() must register atexit at most once
        listener = pet_platform.Win32LowLevelKeyListener()
        self.assertFalse(listener._atexit_registered)

        class _FakeThread:
            def __init__(self, target=None, daemon=None, name=None):
                pass
            def start(self):
                listener._hook_handle = 123
                listener._ready.set()
            def is_alive(self):
                return True

        with patch.object(pet_platform.threading, "Thread", _FakeThread), patch.object(pet_platform.atexit, "register") as mock_reg:
            self.assertTrue(listener.start())
            self.assertTrue(listener.start())
            # Force re-entry past is_active guard to prove _atexit_registered prevents duplicate registration
            listener._hook_handle = None
            self.assertTrue(listener.start())
            self.assertEqual(mock_reg.call_count, 1)

    def test_sec03_anchored_electron_and_denied_processes(self) -> None:
        self.assertTrue(pet_platform.is_allowed_key_poll_foreground(10, "Project - Antigravity", 1234, proc_name="electron"))
        self.assertTrue(pet_platform.is_allowed_key_poll_foreground(10, "Antigravity", 1234, proc_name="electron"))
        # Substring spoofing or terminal/secret titles must be rejected
        self.assertFalse(pet_platform.is_allowed_key_poll_foreground(10, "Antigravity Notes App", 1234, proc_name="electron"))
        self.assertFalse(pet_platform.is_allowed_key_poll_foreground(10, "fake-antigravity-clone", 1234, proc_name="electron"))
        self.assertFalse(pet_platform.is_allowed_key_poll_foreground(10, "Antigravity - Command Prompt", 1234, proc_name="electron"))
        self.assertFalse(pet_platform.is_allowed_key_poll_foreground(10, "Antigravity - Git Bash", 1234, proc_name="electron"))
        self.assertFalse(pet_platform.is_allowed_key_poll_foreground(10, "pinentry prompt", 1234, proc_name="antigravity"))
        self.assertFalse(pet_platform.is_allowed_key_poll_foreground(10, "API secret config", 1234, proc_name="code"))
        self.assertFalse(pet_platform.is_allowed_key_poll_foreground(10, "editor", 1234, proc_name="pinentry"))
        self.assertFalse(pet_platform.is_allowed_key_poll_foreground(10, "editor", 1234, proc_name="putty"))

    def test_sec04_offline_endpoint_validation(self) -> None:
        with patch.dict(os.environ, {"GCP_ALLOW_LOOPBACK_TEST_ENDPOINT": "0"}):
            ok, _ = pet_owner_style.is_allowed_endpoint_url("https://generativelanguage.googleapis.com/v1beta/models")
            self.assertTrue(ok)
            ok_loop, reason_loop = pet_owner_style.is_allowed_endpoint_url("http://127.0.0.1:11434/v1/chat/completions")
            self.assertFalse(ok_loop)
            self.assertEqual(reason_loop, "endpoint_loopback_disabled")
            ok_bad, _ = pet_owner_style.is_allowed_endpoint_url("https://evil.example.com/v1/chat/completions")
            self.assertFalse(ok_bad)
            ok_http, _ = pet_owner_style.is_allowed_endpoint_url("http://api.openai.com/v1/chat/completions")
            self.assertFalse(ok_http)
            ok_userinfo, _ = pet_owner_style.is_allowed_endpoint_url("https://user:pw@api.openai.com/v1/chat/completions")
            self.assertFalse(ok_userinfo)
        with patch.dict(os.environ, {"GCP_ALLOW_LOOPBACK_TEST_ENDPOINT": "1"}):
            ok_loop2, _ = pet_owner_style.is_allowed_endpoint_url("http://127.0.0.1:11434/v1/chat/completions")
            self.assertTrue(ok_loop2)

        with tempfile.TemporaryDirectory() as raw:
            store = pet_owner_style.OwnerStyleStore(Path(raw), sidecar_url="http://127.0.0.1:9")
            with patch.dict(os.environ, {"GCP_ALLOW_LOOPBACK_TEST_ENDPOINT": "0"}):
                res = store.update_config({"aiEndpoint": "https://evil.example.com/steal"})
                self.assertFalse(res.get("ok", True))
                self.assertFalse((Path(raw) / "owner-style-secret.json").exists())

    def test_int01_pricing_table_ssot_parity(self) -> None:
        import pet_constants

        g4 = pet_constants.match_pricing_for_model("gemini-4-neon-xhigh")
        self.assertIsNotNone(g4)
        self.assertEqual(g4["id"], "gemini-4-neon")
        self.assertFalse(g4["isFallback"])

        c_haiku = pet_constants.match_pricing_for_model("claude-haiku-4-5")
        self.assertIsNotNone(c_haiku)
        self.assertEqual(c_haiku["id"], "claude-haiku-4-5")
        self.assertFalse(c_haiku["isFallback"])

        unk = pet_constants.match_pricing_for_model("totally-unknown-model-99")
        self.assertIsNotNone(unk)
        self.assertTrue(unk["isFallback"])
        self.assertEqual(unk["fallbackLabel"]["zh"], "估算 · 默认费率")

        cost_info = pet_owner_style._pt_compute_cost(
            {"model": "mystery-99", "inputTokens": 1000, "outputTokens": 500},
            pricing_data=None,
            fx_rate=None,
            now_ms=time.time() * 1000.0,
        )
        self.assertTrue(cost_info["isFallback"])
        self.assertFalse(cost_info["pricingMatched"])
        self.assertEqual(cost_info["pricingSource"], "media/pricingTable.json")

    def test_phase4_lru_idle_audio_channels_pose_alias_and_cache_cap(self) -> None:
        import pet_audio
        import pet_roam_window
        import pet_types

        # Pose semantic aliases
        self.assertEqual(pet_types.resolve_pose_layer_alias("pose_viewer_right_mouse"), "pose_left_tap")
        self.assertEqual(pet_types.resolve_pose_layer_alias("pose_viewer_left_tap"), "pose_right_tap")

        # Audio per-channel toggles
        with tempfile.TemporaryDirectory() as raw:
            mgr = pet_audio.PetAudioManager(cache_dir=Path(raw), muted=False, volume=0.5, channels={"typing": False, "purr": True, "chime": True})
            self.assertFalse(mgr.get_channel_enabled("typing"))
            self.assertTrue(mgr.get_channel_enabled("purr"))
            self.assertFalse(mgr.play("tick"))
            mgr.set_channel_enabled("typing", True)
            self.assertTrue(mgr.get_channel_enabled("typing"))

        # Texture cache LRU caps
        renderer = CharacterStageRenderer(None, plugin_root=PLUGIN_ROOT)
        self.assertLessEqual(renderer._max_cache_entries, 48)
        for i in range(60):
            renderer._lru_put(renderer._action_pix_cache, f"k{i}", object())
        self.assertEqual(len(renderer._action_pix_cache), 48)
        self.assertNotIn("k0", renderer._action_pix_cache)

        walker = pet_roam_window.RoamWalkerWindow(plugin_root=PLUGIN_ROOT)
        try:
            self.assertLessEqual(walker._max_pix_cache_entries, 48)
        finally:
            walker.close()

        # Idle LRU window & mood coupling + goodnight highlights
        manifest_json = load_rig_manifest(PLUGIN_ROOT / "media" / "catRigManifest.json")
        sim = RigSimulation(manifest_json)
        sim.skip_entrance()
        self.assertGreaterEqual(sim._idle_lru_size, 3)
        self.assertLessEqual(sim._idle_lru_size, 5)
        seen = []
        for _ in range(4):
            a = sim.trigger_idle_action(whisper=False)
            seen.append(a)
            sim.t += 100.0
        self.assertEqual(len(set(seen)), 4)

        now_ms = int(time.time() * 1000)
        summary = pet_platform.summarize_today_tasks(
            {
                "history": [
                    {"eventId": "e1", "completedAtMs": now_ms - 30000, "status": "error", "terminationReason": "error", "totalTokens": 1000},
                    {"eventId": "e2", "completedAtMs": now_ms - 10000, "status": "success", "durationMs": 120000, "totalTokens": 5000, "totalCostUsd": 0.02},
                ]
            }
        )
        self.assertEqual(summary["longest_focus_ms"], 120000)
        self.assertEqual(summary["errors_fixed"], 1)

        # No starry-modest leftover in frame output
        f = sim.step(0.05)
        self.assertNotEqual(f["skin"], "starry-modest")


if __name__ == "__main__":
    unittest.main()
