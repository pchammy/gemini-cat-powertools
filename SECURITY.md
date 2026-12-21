# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `1.0.x` | Yes |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, open a private report using GitHub **Security Advisories** (**Security -> Report a vulnerability**) on this repository. Include:

- A concise description of the vulnerability and its potential impact.
- Minimal reproduction steps or proof of concept.
- Affected files, versions, and OS/environment details.

We will acknowledge your report as soon as practicable and coordinate a fix before public disclosure.

## Security & Privacy Model

- **Localhost sidecar binding**: `sidecar/server.mjs` binds to `127.0.0.1` and supports token authentication via `X-Sidecar-Token` / `ANTIGRAVITY_SIDECAR_UI_TOKEN`.
- **CDP injection scope**: `sidecar/nativeOverlayHost.mjs` injects a Shadow DOM overlay strictly into pages matching `hubPathPattern` in `media/sharedRules.json`, not arbitrary third-party origins or child iframes. Teams whose policies forbid local Chromium CDP debugging ports should disable the in-page overlay and run the standalone desktop pet mode instead.
- **Key monitoring**: The optional Windows key monitor only counts events to drive animations and typing statistics; it does not log or transmit plaintext keystrokes.
- **Memory & Style (opt-in)**: Disabled by default (`ownerStyle.enabled: false`). When enabled, it extracts sanitized user prompts only (skipping code blocks, URLs, tags, and secret patterns) into local `owner-style.json`.
- **API keys**: Optional Gemini API keys for manual AI distillation are stored exclusively in local `owner-style-secret.json`, ignored by `.gitignore`, and never echoed back by GET endpoints.
- **Custom AI endpoints**: Remote custom endpoints must use `https://`; plain `http://` is permitted only for loopback hosts (`127.0.0.1`, `localhost`, `::1`).
