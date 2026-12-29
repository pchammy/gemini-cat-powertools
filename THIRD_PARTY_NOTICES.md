# Third-Party Notices, Trademarks & Asset Disclosure

This document clarifies copyright, third-party dependency licenses, trademark ownership, and visual asset provenance for **Gemini Cat PowerTools**.

> Note: This file is provided for transparency and open-source hygiene. It is not legal advice.

## 1. Scope of the Repository License

- The **MIT License** in [`LICENSE`](./LICENSE) applies strictly to the original source code, build scripts, configuration files, and documentation authored for **Gemini Cat PowerTools**.
- Third-party dependencies referenced in `package.json`, `package-lock.json`, and `desktop/requirements.txt` remain under their own licenses listed below. **No third-party dependency binaries, fonts, or proprietary SDKs are bundled in this Git repository.**

## 2. Third-Party Dependencies

### Python Runtime Dependencies (`desktop/requirements.txt`)

These packages are **not vendored** in this repository and are installed separately by users via `pip`.

| Package | Verified Version | License | Notes |
| --- | --- | --- | --- |
| [`PyQt6`](https://www.riverbankcomputing.com/software/pyqt/) | `6.11.0` | **`GPL-3.0-only`** (or commercial license from Riverbank Computing) | **Important:** Source-only MIT code is compatible with GPLv3 when users install `PyQt6` separately. If you bundle and distribute compiled desktop executables (e.g., `.exe`) containing `PyQt6`, you must comply with GPLv3 terms (or obtain a Riverbank commercial license, or migrate to LGPLv3 `PySide6`). |
| `PyQt6-Qt6` | `6.11.1` | `LGPL v3` | Installed transitively with `PyQt6`. |
| [`PyQt6-sip`](https://github.com/Python-SIP/sip) | `13.11.1` | `BSD-2-Clause` | Installed transitively with `PyQt6`. |
| [`numpy`](https://numpy.org) | `2.5.3` | `BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0` | Numerical helpers for desktop rendering and image processing. |
| [`Pillow`](https://python-pillow.org/) | `12.3.0` | `MIT-CMU` | Image loading and texture handling. |

### Optional Asset-Rebuild & CI Dependencies

| Package | License | Notes |
| --- | --- | --- |
| `opencv-python-headless` | PyPI metadata: `Apache 2.0` (wrapper scripts: `MIT`; OpenCV library: `BSD-3-Clause`) | Installed only in CI and when optionally running `scripts/build_v6_rig.py` / `scripts/build_avatar.py`. Depending on wheel build options, bundled multimedia libraries (e.g., FFmpeg) may carry separate licenses such as `LGPL-2.1`. |
| `live2d.v3` (optional runtime probe) | Not bundled | `desktop/pet_moc3_adapter.py` performs an optional `importlib.import_module("live2d.v3")` check at runtime. No Live2D Cubism SDK files, `.moc3` binaries, or third-party models are included in this repository. Users supplying their own runtime or models must comply with the respective Live2D Cubism SDK license terms. |

### Node.js / TypeScript Development Dependencies (`package.json` / `package-lock.json`)

| Package | Verified Version | License |
| --- | --- | --- |
| `typescript` | `5.9.3` | `Apache-2.0` |
| `@types/node` | `22.20.7` | `MIT` |
| `@types/vscode` | `1.146.0` | `MIT` |
| `undici-types` | `6.21.0` | `MIT` |

### Community & Documentation Attribution

- [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) is adapted from the **Contributor Covenant, version 2.1** (`CC BY 4.0`), available at https://www.contributor-covenant.org/version/2/1/code_of_conduct.html.
- [`CHANGELOG.md`](./CHANGELOG.md) follows the **Keep a Changelog** 1.1.0 convention and **Semantic Versioning** 2.0.0.
- The WebGL2 / WebGL1 / Canvas2D renderer in `media/live2dRig.js` is zero-dependency code authored specifically for this project.
- Historical references to `"BongoCat"` inside `tests/core.test.mjs` refer solely to the desk-keyboard companion interaction style; no code or assets from external BongoCat repositories are included.

## 3. Visual & Character Asset Disclosure (AI-Generated Assets)

- **Origin:** The character source images under `assets/rig-sources/v6-adult/` and `assets/rig-sources/v6-adult-jk/`, derived runtime visuals (`media/gemini-cat-avatar.png`, `media/gemini-cat-atlas.webp`, `media/gemini-cat-atlas-jk.webp`, `media/outfit-starry-dress.webp`, `media/outfit-starry-jk.webp`, `media/actions/starry-dress/*.webp`, `media/actions/starry-jk/*.webp`, `media/prop-*.webp` including `media/prop-desk-table-dark.webp`, `assets/icon-128.png`, and the rendered showcase `docs/preview.png`) were created using **AI image-generation tools** (such as Gemini / Nano Banana) and curated, segmented, aligned, and post-processed by the maintainer.
- **License boundary:** Because copyright protection and ownership rules for AI-generated outputs vary by jurisdiction and model provider terms of service, those generated images are **not represented as traditional human-authored works under the MIT grant**. They are provided **"AS IS"** without warranties of non-infringement or exclusive copyright, primarily for non-commercial preview and local companion use.
- **Downstream responsibility:** Before redistributing these images commercially, training derivative models on them, or using them as brand mascots, downstream users should independently verify the applicable generative-AI provider terms and local copyright law (or replace them with their own commissioned/original assets).
- **Project icons:** `assets/icon-128.png` is an anti-aliased PNG export derived from `media/gemini-cat-avatar.png` for the VS Code Marketplace icon slot.

## 4. Trademarks & Non-Affiliation Disclaimer

**Gemini Cat PowerTools** is an **independent, unofficial community project**. It is **not affiliated with, endorsed by, sponsored by, or officially connected to** Google LLC, Anthropic PBC, Live2D Inc., Microsoft Corporation, or any other third party mentioned in this repository.

All product names, logos, and brands remain the property of their respective owners:

- **Google** and **Gemini** are trademarks of Google LLC.
- **Antigravity** is a product name referenced strictly for interoperability and descriptive purposes.
- **Claude** is a trademark of Anthropic PBC (referenced only for optional quota-pool labeling).
- **Live2D** and **Cubism** are trademarks or registered trademarks of Live2D Inc. (used descriptively for parameter naming compatibility; no Live2D SDK or proprietary assets are distributed here).
- **Visual Studio Code** / **VS Code** is a trademark of Microsoft Corporation.
