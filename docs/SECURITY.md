# Security Policy

## Reporting a Vulnerability
If you find a security issue, secret-redaction bypass, localhost wizard vulnerability, or command-injection risk in `/slopgap`, please email **jack@optik.media** with reproduction steps before opening a public issue.

## Security Model Summary
- **Zero third-party dependencies** (`0` npm packages) and **zero unsigned compiled binaries**.
- **Strict outbound allowlist:** Live checks only contact HTTPS `*.typesafe.ai` using the user's own API key. Offline `--dry-run` makes zero network calls.
- **Local secret scrubbing:** `slopgap/skill/scripts/slopgap_redact.mjs` strips raw API keys, private keys, JWTs, URL passwords, and `.env` secrets locally before payloads leave the machine or hit disk logs.
- **Localhost setup wizard (`127.0.0.1`):** Gated by a per-launch 256-bit token (`timingSafeEqual`), strict `Host` + `Origin` + CSP + `X-Frame-Options: DENY`, zero `innerHTML`, and auto-shutdown on close or 15m idle.
- **Read-only default:** Never edits or deletes project files and never activates `PreToolUse` blocking hooks without explicit user opt-in.
