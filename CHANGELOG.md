# Changelog

All notable changes to **Gemini Cat PowerTools** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2026-12-29

### Added

- **SSOT Pricing Table & Rules Convergence**: Extracted `media/pricingTable.json` (shared JS/Python rates across Gemini 2.5/3/4, Claude 4.x, GPT, and o1/o3/o4 with explicit `估算 · 默认费率` fallback and no cross-generation forcing), unified `deniedProcesses`, `sensitiveTitlePattern`, anchored `electron` regex, expanded `redactionPatterns`, `idleCooldowns`, and `atlasSize: [2048, 1776]` in `media/sharedRules.json`.
- **IDE Diagnostic / Terminal / Git Hooks**: Added debounced `vscode.languages.onDidChangeDiagnostics` (`error_surge` / `error_cleared`), guarded `onDidEndTerminalShellExecution`, and `.git/COMMIT_EDITMSG` watcher hooks in `src/extension.ts`, wired cleanly into `media/panel.html`.
- **Wardrobe & Roaming**: Added portrait wardrobe (`media/outfitManifest.json`, `desktop/pet_wardrobe.py`), `starry-dress` seated actions & roam sprites (`media/actions/starry-dress/`), `starry-jk` preview outfit (`media/gemini-cat-atlas-jk.webp`, `media/catRigManifestJk.js`), and desktop stroll window (`desktop/pet_roam_window.py`).
- **Dark-Mode Desk Variant & Marketplace PNG Icons**: Added anti-aliased `assets/icon-128.png` / `assets/icon-256.png` (switched `package.json` `icon` to PNG for VS Code Marketplace compliance) and de-fringed `media/prop-desk-table-dark.webp`.
- **Release Packaging Workflow**: Updated `.github/workflows/release.yml` to run CI verification, build `.vsix` + SHA-256 checksum artifacts, and attach them to GitHub Releases.

### Security & Performance

- **CDP Single-Load & Boundary Hardening**: Replaced double full-source CDP injection with a lightweight new-document loader plus chunked isolated-world `Runtime.evaluate` (`<= 600 KB` per chunk), added isolated-world grace recovery and exponential target backoff (`2.5s -> 5s -> 10s -> 30s`), enforced top-frame + loopback checks in bootstrap, and added an explicit `(method, path)` allowlist returning `403` for admin/non-allowlisted RPC routes.
- **Server, Hook & Startup Hardening**: Added `realpathSync` `brainDir` boundary verification in `hooks/task-complete-hook.mjs`, immediate dead SSE eviction + nonce-based strict CSP + `mtime` static caching + coalesced state writes in `sidecar/server.mjs` / `sidecar/atomicFs.mjs`, `Process.Dispose()` + `45 ms` floor in `sidecar/keyMonitor.mjs`, and quoting / `isTrustedPythonwPath` / POSIX PID checks / `--purge` root-home guards in startup scripts.
- **Docs Alignment**: Aligned `SECURITY.md`, `README.md`, and `README.en.md` with `GCP_ALLOW_LOOPBACK_TEST_ENDPOINT=1`, listed `assets/rig-sources/v6-adult-jk/`, and expanded `.github/workflows/ci.yml` with `ruff`, asset integrity, and QA capture steps.

### Changed

- **Desktop Modularization**: Split desktop rendering, simulation, platform, overlays, and owner-style modules into 19+ focused files under `desktop/`.
- **Default Scale & Atlas Spec Alignment**: Fixed `media/menuSpec.json` default preset label (`90% · 默认` / `90% · Default`), updated `media/sharedRules.json` `atlasExpectedSize` (`[2048, 1760]`) with per-outfit expectations, and aligned `armKinematics` in `media/catRigManifestJk.js`.
- **Repository Hygiene**: Archived retired `v4` / `v6-chibi` sources to gitignored `_archive_refs/` and removed them from Git tracking; tracked `assets/rig-sources/v6-adult-jk/` and removed unused `opencv-python-headless` from CI desktop test job.

## [1.0.1] - 2026-12-25

### Added

- **Non-Focus-Stealing Desktop Window**: Enabled `Qt.WindowType.WindowDoesNotAcceptFocus` and `WA_ShowWithoutActivating` on `GeminiCatPetWindow` so showing or restoring the desktop pet never steals keyboard focus from the active editor.
- **Fullscreen App Auto-Hide**: Added Win32 `SHQueryUserNotificationState` and borderless monitor-coverage detection (ignoring desktop shell classes `Progman`/`WorkerW`/`Shell_TrayWnd` and own windows), controlled by persisted `autoHideFullscreen` (default ON).
- **Multi-Monitor Drag & Mixed-DPI Scaling**: Added cross-screen bounds clamping (`clamp_position_screens`) and per-window DPI scale lookup (`GetDpiForWindow`) for seamless secondary-monitor dragging, startup restoration, and mixed-DPI auto-squeeze.
- **One-Click Focus Mode (DND)**: Added `Ctrl+Alt+Shift+D` shortcut and right-click menu toggle (`focusMode`) across both Desktop Pet and Antigravity Overlay to suppress autonomous idle actions, composer roaming, non-forced whispers, and auto-popping task bubbles while reducing idle FPS.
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
