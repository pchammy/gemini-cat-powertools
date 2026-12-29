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
- **Key monitoring**: Key polling is restricted to allowlisted foreground IDE processes (Antigravity / VS Code / Cursor) to drive animations and local frequency counts only; plaintext typed characters are never buffered, displayed, logged, or transmitted.
- **Memory & Style (opt-in)**: Disabled by default (`ownerStyle.enabled: false`). When enabled, it extracts sanitized user prompts only (skipping code blocks, URLs, tags, and secret patterns) into local `owner-style.json`.
- **API keys & AI distillation**: Both `aiDistillEnabled` and `autoDistillEnabled` default to `false`. Supports `aiProtocol` (`auto` / `gemini` / `openai`) for Gemini, OpenAI-compatible `/v1/chat/completions`, and local Ollama `/api/chat`. Enabling `aiDistillEnabled` alone only triggers on manual confirmation; background auto-distillation (every 15 new messages, sending up to 40 redacted snippets with cooldown and daily cap) runs only when `autoDistillEnabled` is explicitly enabled. Optional API keys (Gemini / OpenAI-compatible) are stored exclusively in local `owner-style-secret.json`, ignored by `.gitignore`, and never echoed back by GET endpoints.
- **Custom AI endpoints**: Remote custom endpoints must use `https://` on an allowlisted provider host (`ALLOWED_AI_PROVIDER_HOSTS`, `.googleapis.com`, or `.openai.azure.com`) and require an API key. Loopback endpoints (`127.0.0.1`, `localhost`, `::1`) are **rejected by default** and permitted (including plain `http://` and keyless local Ollama calls, excluding the sidecar's own port) only when `GCP_ALLOW_LOOPBACK_TEST_ENDPOINT=1` is explicitly set in the server environment.
