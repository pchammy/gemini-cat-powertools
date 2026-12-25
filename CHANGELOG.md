# Changelog

All notable changes to **Gemini Cat PowerTools** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.1] - 2026-12-25

### Added

- **Non-Focus-Stealing Desktop Window**: Enabled `Qt.WindowType.WindowDoesNotAcceptFocus` and `WA_ShowWithoutActivating` on `GeminiCatPetWindow` so showing or restoring the desktop pet never steals keyboard focus from the active editor.
- **Fullscreen App Auto-Hide**: Added Win32 `SHQueryUserNotificationState` and borderless monitor-coverage detection (ignoring desktop shell classes `Progman`/`WorkerW`/`Shell_TrayWnd` and own windows), controlled by persisted `autoHideFullscreen` (default ON).
- **Multi-Monitor Drag & Mixed-DPI Scaling**: Added cross-screen bounds clamping (`clamp_position_screens`) and per-window DPI scale lookup (`GetDpiForWindow`) for seamless secondary-monitor dragging, startup restoration, and mixed-DPI auto-squeeze.
- **One-Click Focus Mode (DND)**: Added `Ctrl+Shift+D` shortcut and right-click menu toggle (`focusMode`) across both Desktop Pet and Antigravity Overlay to suppress autonomous idle actions, composer roaming, non-forced whispers, and auto-popping task bubbles while reducing idle FPS.
- **Low-Power Adaptive Input Polling & Desktop Autostart Option**: Dynamically throttles desktop Win32 key polling (`20 ms` active / `60 ms` calm / `120 ms` asleep or focus / `300 ms` hidden), and added `--with-pet` / `--pet-only` flags to `scripts/install-startup.mjs` and `scripts/uninstall-startup.mjs`.
- **Zero-Penalty Companion Ranks**: Added a 5-tier positive progression badge (`COMPANION_RANKS`) computed from lifetime tokens and keystrokes with zero decay, rank-up celebrations, and progress display in Typing Stats on both runtimes (preserving `grown-adult` visual lock).
- **OpenAI & Local Ollama LLM Protocol Support**: Added `aiProtocol` (`auto` / `gemini` / `openai`) and loopback detection in `sidecar/ownerStyle.mjs` and `sidecar/server.mjs`, supporting `/v1/chat/completions`, native Ollama `/api/chat`, colon-tagged local model names (e.g. `qwen2.5:7b`), and keyless local loopback endpoints while preserving HTTPS key requirements.

## [1.0.0] - 2026-12-21

### Added

- **Antigravity In-Page Native Overlay (Shadow DOM)**:
  - Unified `grown-adult` hybrid ArtMesh rig (`2048x1792` WebP atlas, WebGL2 with Canvas2D fallback) with 16 idle micro-actions, mouse tracking, composer roaming, and small-scale prop simplification (`scale < 0.9`).
  - Live **Agent State Badge** (`idle`, `thinking`, `running_tool`, `waiting_approval`, `error`, `done`) with deep-link click navigation to `/c/<conversationId>`.
  - **Dual-Arc Quota Ring** (5-hour inner arc + weekly outer arc) paired with automatic USD task-cost bubbles.
  - Deduplicated Base64 atlas payload in `sidecar/nativeOverlayHost.mjs` and `hubPathPattern` route scoping via `media/sharedRules.json`.
  - Streamlined v2 right-click menu (`media/menuSpec.json`) with bilingual localization (`media/i18n.json`).
- **Windows Desktop Pet (PyQt6 / QtOpenGL)**:
  - Frameless translucent companion window with adaptive frame-rate throttling (`4 fps` asleep / `5 fps` calm / `16 fps` pulse / `60 fps` active input), global shortcuts, auto-squeeze, and Antigravity foreground follow mode.
  - Standalone popup renderer (`desktop/quota_bubble_popup.py`) and optional Windows Startup watcher scripts (`install-startup.mjs` / `uninstall-startup.mjs`).
- **Local-First Memory & Style Mirror (Opt-In)**:
  - Disabled by default (`ownerStyle.enabled: false`). When enabled, incrementally parses local user prompts only (redacting code blocks, URLs, tags, and secret-like tokens) into `owner-style.json` and editable `catgirl-persona.md`.
  - Optional manual AI persona distillation (`aiDistillEnabled: false` by default) with local API key isolation (`owner-style-secret.json`) and daily call cap (`aiDailyCap: 5`).
- **VS Code Companion Status Extension**:
  - Activity Bar view container and webview status panel (`src/extension.ts`, `media/panel.html`).
- **Automation & Quality Suite**:
  - Node tests (`tests/core.test.mjs`, `tests/ownerStyle.test.mjs`), Python unit tests (`tests/desktop_pet_test.py`), TypeScript compilation, and GitHub Actions CI.
  - Lean Antigravity plugin deployment script (`scripts/deploy-antigravity-plugin.mjs`) excluding non-runtime directories and retired assets.
