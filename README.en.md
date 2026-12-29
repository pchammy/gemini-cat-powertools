<div align="center">
  <img src="./media/gemini-cat-avatar.png" width="128" height="128" alt="Gemini Cat PowerTools Avatar" />
  <h1>Gemini Cat PowerTools</h1>
  <p><strong>Antigravity in-page Shadow DOM companion &amp; Windows PyQt6 / QtOpenGL desktop pet</strong></p>
  <p>
    <a href="https://github.com/pchammy/gemini-cat-powertools/actions/workflows/ci.yml"><img src="https://github.com/pchammy/gemini-cat-powertools/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <img src="https://img.shields.io/badge/license-MIT-6366f1.svg" alt="License: MIT" />
    <img src="https://img.shields.io/badge/node-%3E%3D20-339933.svg" alt="Node.js >= 20" />
    <img src="https://img.shields.io/badge/python-%3E%3D3.10-3776AB.svg" alt="Python >= 3.10" />
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20Antigravity-0078D4.svg" alt="Platform" />
  </p>
  <p>
    <a href="./README.md">简体中文</a> · <strong>English</strong> · <a href="./CHANGELOG.md">Changelog</a> · <a href="./CONTRIBUTING.md">Contributing</a> · <a href="./SECURITY.md">Security</a> · <a href="./THIRD_PARTY_NOTICES.md">Third-Party Notices</a>
  </p>
</div>

<p align="center">
  <img src="./docs/preview.png" alt="Gemini Cat PowerTools offscreen QtOpenGL showcase across light/dark themes, typing HUD, idle micro-actions, squeezed peek, quota ring, and status badges" width="100%" />
</p>

## Overview

**Gemini Cat PowerTools** is a lightweight, privacy-conscious companion for Antigravity and Windows desktops, unified around the `grown-adult` hybrid ArtMesh rig and a light starry aesthetic.

- **Antigravity In-Page Native Overlay (Shadow DOM)**
  - `grown-adult` hybrid ArtMesh rig (`starry-dress` and `starry-jk` both ship complete `2048x1776` WebP atlases with full expressions, 8 seated actions, and 8 roam frames; WebGL2 with Canvas2D fallback) featuring 16 idle micro-actions, mouse tracking, composer roaming, desk-away strolling, narrow-window auto-squeeze, and prop simplification when `scale < 0.9`.
  - **Wardrobe & Focus Companion**: Portrait wardrobe (`media/outfitManifest.json`, `desktop/pet_wardrobe.py`), stroll walker (`desktop/pet_roam_window.py`), **Focus Mode (DND)** (`Ctrl+Alt+Shift+D`), and **5-tier zero-penalty Companion Ranks** (`COMPANION_RANKS`).
  - Live **Agent State Badge** (`idle`, `thinking`, `running_tool`, `waiting_approval`, `error`, `done`) with click-to-jump navigation to `/c/<conversationId>`.
  - **Dual-Arc Quota Ring** (5-hour inner arc + weekly outer arc with `20%` warning and `5%` critical thresholds) paired with automatic USD task-cost bubbles.
  - Deduplicated Base64 atlas injection in `sidecar/nativeOverlayHost.mjs`, scoped via `hubPathPattern` in `media/sharedRules.json`.
  - Streamlined v2 right-click menu (`media/menuSpec.json`) with bilingual UI strings (`media/i18n.json`).
- **Windows Desktop Pet (PyQt6 / QtOpenGL)**
  - Frameless, **non-focus-stealing** (`WindowDoesNotAcceptFocus` + `WA_ShowWithoutActivating`) translucent window with **fullscreen app auto-hide** (`autoHideFullscreen`, default ON), **multi-monitor dragging & mixed-DPI scaling** (`GetDpiForWindow`), and adaptive frame/input throttling: `4 fps` asleep, `5 fps` calm, `16 fps` pulse/alerts, and `60 fps` active input (`20/60/120/300 ms` key polling).
  - Global hotkeys, Antigravity foreground follow mode, squeezed edge peek mode, and standalone quota bubble popup (`desktop/quota_bubble_popup.py`).
  - Optional Windows Startup scripts (`npm run startup:install` / `npm run startup:uninstall`, with `--with-pet` and `--pet-only` flags).
- **VS Code Companion Status Extension**
  - Lightweight Activity Bar view and webview status panel (`src/extension.ts`, `media/panel.html`) without duplicating heavy rendering assets inside VS Code webviews.

## Quick Start

### Prerequisites

- **Node.js** `>= 20` (verified on `v24`)
- **Python** `>= 3.10` (verified on `3.12`)
- **OS**: Windows is required for the PyQt6 desktop pet, global key monitor, and Windows Startup scripts; TypeScript compilation and Node tests are cross-platform.

### Install, Build & Test

```powershell
git clone https://github.com/pchammy/gemini-cat-powertools.git
cd gemini-cat-powertools
npm ci
python -m pip install -r desktop/requirements.txt

npm run compile
npm test
npm run test:py
```

On Windows PowerShell 5.1, use `npm.cmd` if script execution policy blocks `npm.ps1`.

### Run the Desktop Pet & Deploy Plugin

```powershell
# Launch desktop pet (background / foreground)
npm run pet
npm run pet:fg

# Deploy lean runtime bundle to %USERPROFILE%\.gemini\config\plugins\gemini-cat-powertools\
npm run deploy:agy

# Optional: install / remove Windows Startup quota watcher
npm run startup:install
npm run startup:uninstall

# Optional: package VS Code .vsix
npm run package
```

## Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+Alt+Shift+T` | Lock position (click-through) |
| `Ctrl+Alt+Shift+D` | Toggle Focus Mode (DND) |
| `Ctrl+Alt+Shift+B` | Task / USD cost bubble |
| `Ctrl+Alt+Shift+K` | Cycle key HUD bar mode |
| `Ctrl+Alt+Shift+F` | Cycle framing (full / half / head / capsule) |
| `Ctrl+Alt+Shift+S` | Squeeze to edge / peek mode |
| `Ctrl+Alt+Shift+G` | Goodnight summary |
| `Alt+1` / `2` / `3` / `4` | Switch expression (natural / happy / squint / lazy) |

## Privacy & Security Model

- **Loopback sidecar**: `sidecar/server.mjs` binds strictly to `127.0.0.1` and supports `X-Sidecar-Token` / `ANTIGRAVITY_SIDECAR_UI_TOKEN`.
- **Key monitoring**: Key polling is restricted to allowlisted foreground IDE windows (Antigravity / VS Code / Cursor) for animation and local counts only; plaintext typed characters are never buffered, displayed in a text ribbon, or uploaded.
- **CDP injection scope**: The in-page overlay injects Shadow DOM scripts only into pages matching `hubPathPattern` in `media/sharedRules.json` (never arbitrary third-party origins or child iframes). Disable the overlay and use the desktop pet mode if your organization forbids local Chromium debugging ports.
- **Memory & Style (opt-in)**: Disabled by default (`ownerStyle.enabled: false`). When enabled, it reads sanitized user prompts only (stripping code blocks, inline commands, URLs, tags, and secret-like strings) into local `owner-style.json` and editable `catgirl-persona.md`.
- **AI distillation (opt-in)**: Both `aiDistillEnabled: false` and `autoDistillEnabled: false` default to OFF. Supports `aiProtocol` (`auto` / `gemini` / `openai`) for Gemini, OpenAI `/v1/chat/completions`, and local Ollama `/api/chat` (e.g. `qwen2.5:7b`). Enabling `aiDistillEnabled` alone runs **only** after explicit manual confirmation. Background auto-distillation runs only if you also explicitly enable `autoDistillEnabled` (remote endpoints must use allowlisted `https://` provider hosts and an API key saved in gitignored `owner-style-secret.json`, never echoed by GET; loopback `127.0.0.1` / `localhost` / `::1` is **rejected by default** and permitted for plain `http://` or keyless local Ollama calls only when `GCP_ALLOW_LOOPBACK_TEST_ENDPOINT=1` is explicitly set), triggering every `15` new messages (with cooldown and daily cap `aiDailyCap: 5`) and sending up to `40` redacted snippets (~`1,000–2,500 tokens/run`).

## Known Limitations

- **External quota data source**: Quota rings and alerts read `quota-samples.json` generated by `agy-powertools` (override path with `AGY_QUOTA_SAMPLES_PATH`). Without that file, quota percentages are shown as unavailable (`N/A`).
- **Estimated USD costs**: Cost bubbles use the shared `media/pricingTable.json` SSOT preset table (read by both JS and Python) and are **not real billing invoices**. Unrecognized or `auto` model names never cross-generation match; they fall back to `Gemini 2.5 Pro` and are explicitly labeled `Est. default rate` (`估算 · 默认费率`).
- **Codebase modularity**: The web overlay and Windows desktop pet maintain separate rendering and interaction stacks with several large core files (`floatingOverlay.js`, `pet_core.py`, `pet_overlays.py`, etc.), slated for staged modularization.

## Rebuilding Art Assets (Optional)

Active `assets/rig-sources/v6-adult/` and `assets/rig-sources/v6-adult-jk/` source art are tracked (retired `v4` / `v6-chibi` references are archived locally in gitignored `_archive_refs/`):

```powershell
python -m pip install opencv-python-headless
python scripts/build_v6_rig.py
python scripts/build_avatar.py
python desktop/qa_capture_pet.py --out docs/preview.png
```

## Contributing, License & Disclaimers

- See [CONTRIBUTING.md](./CONTRIBUTING.md), [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md), and [SECURITY.md](./SECURITY.md).
- Release history is tracked in [CHANGELOG.md](./CHANGELOG.md).
- **Source code license:** Original source code, scripts, and documentation are released under the [MIT License](./LICENSE).
- **Third-party notices:** See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md). No third-party binaries or SDKs are bundled in Git. The desktop pet runtime depends on `PyQt6` (**`GPL-3.0-only`** / commercial license); compiled executable redistribution must comply with GPLv3 or switch to LGPLv3 `PySide6`. `media/live2dRig.js` is zero-dependency code authored for this project and does not bundle the Live2D Cubism SDK or `.moc3` files.
- **Visual asset provenance:** `assets/rig-sources/v6-adult/`, `assets/rig-sources/v6-adult-jk/`, and derived runtime visuals (`avatar`, `atlas`, `props`, `roam`, `docs/preview.png`) were generated with **AI image-generation tools** (such as Gemini / Nano Banana) and curated/post-processed by the maintainer. Because AI-generated output rights vary by jurisdiction and provider terms, these images are provided "AS IS" outside traditional human-authored MIT claims; verify applicable terms or replace them before commercial redistribution.
- **Trademarks & non-affiliation:** **Gemini Cat PowerTools** is an independent, unofficial community project not affiliated with, endorsed by, or sponsored by Google LLC, Anthropic PBC, Live2D Inc., or Microsoft Corporation. `Gemini`, `Google`, `Antigravity`, `Claude`, `Live2D`, `Cubism`, and `VS Code` remain the trademarks of their respective owners.
