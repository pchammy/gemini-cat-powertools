# Contributing

感谢你对 **Gemini Cat PowerTools** 的关注！欢迎提交 Issue、文档改进与 Pull Request。

Thank you for contributing to **Gemini Cat PowerTools**! Issues, documentation improvements, and Pull Requests are welcome.

## Development Setup

### Prerequisites

- **Node.js** `>= 20` (tested on Node `24`)
- **Python** `>= 3.10` (tested on Python `3.12`)
- **OS**: Windows is required for the PyQt6 desktop pet and Windows Startup scripts; Node tests and TypeScript builds run cross-platform.

### Install Dependencies

```powershell
npm ci
python -m pip install -r desktop/requirements.txt
```

## Verify Your Changes

Before opening a Pull Request, make sure all checks pass locally:

```powershell
npm run compile
npm test
python -m unittest tests.desktop_pet_test
python -m py_compile desktop/*.py
```

On Windows PowerShell 5.1, use `npm.cmd` instead of `npm` if script execution policy blocks `npm.ps1`, and list Python files explicitly when running `py_compile`:

```powershell
python -m py_compile desktop/gemini_cat_pet.py desktop/pet_core.py desktop/pet_menu.py desktop/pet_mesh_renderer.py desktop/pet_moc3_adapter.py desktop/pet_overlays.py desktop/qa_capture_pet.py desktop/quota_bubble_popup.py
```

## Project Conventions

- **Keep changes minimal and focused**: avoid unrelated refactors or unused dependencies.
- **Single source of truth**: keep shared constants in `media/sharedRules.json`, menu entries in `media/menuSpec.json`, and bilingual copy in `media/i18n.json`.
- **Privacy & security**: never commit personal paths, API keys, transcripts, or local `plugin_data/` files. All secret redaction rules must remain covered by tests.
- **Art assets**: only the active `grown-adult` form (`assets/rig-sources/v6-adult/`) is tracked. Do not re-introduce retired `chibi` or `v4` academy assets or unverified `<svg>` illustrations.
- **Plugin deployment**: `scripts/deploy-antigravity-plugin.mjs` must exclude `agents/`, `rig-sources/`, and `exports/` to keep the deployed Antigravity bundle lean.

## Submitting a Pull Request

1. Fork the repository and create a branch from `main` (e.g. `feat/short-name` or `fix/short-name`).
2. Keep commits concise and descriptive (Conventional Commits style is preferred).
3. Run the verification suite above and include visual screenshots for UI/animation changes.
4. Fill in the Pull Request template and submit for review.
