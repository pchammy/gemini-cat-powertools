# Changelog

All notable changes to **Gemini Cat PowerTools** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
