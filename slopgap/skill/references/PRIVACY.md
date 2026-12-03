# `/slopgap` Privacy & Safety Disclosure

`/slopgap` is built for sharing safely with friends, teammates, and coworkers:

1. **Zero Data Tracking & Zero Telemetry:** `/slopgap` contains **no analytics, no crash reporting, no usage pings, no ads, and no hidden network calls**. Nothing is ever sent to Optik Media and Design or any third-party server.
2. **Only Outbound Connections:**
   - **`https://api.typesafe.ai`** (`GET /v1/models` for `/slopgap status` and `POST /v1/systemone` for alignment checks) - using **your own** TypeSafe API key.
   - **Your existing AI coding model** (Antigravity, Claude Code, or Codex) - handled directly by the coding tool you are already using.
3. **100% Offline Mode Available:** Pass `--dry-run` to `--audit` or `--watch` to run deterministic provenance checks, Watch Digest, and compliance linting with **zero network calls**.
4. **Zero Third-Party Dependencies:** Every script uses only Node.js built-in modules (`fs`, `path`, `os`, `crypto`, `child_process`, `readline`, `url`, and built-in `fetch`). There is no `node_modules` folder and no `npm install`.
5. **Read-Only by Default:** `/slopgap` reads transcripts and writes only to its own local config/spend folder (`~/.slopgap/`) and your chosen watch log directory. It never edits or deletes project files and never enables `PreToolUse` blocking hooks unless you explicitly opt in.
6. **API Key, Secret Redaction & Spend Log Hygiene:**
   - **Automatic Secret Redaction (Hard Gate):** `slopgap_redact.mjs` automatically redacts API keys (OpenAI, Anthropic, AWS, GitHub, Google, Stripe, Slack, TypeSafe, PEM private keys, JWTs, URL passwords, Bearer tokens, `.env`/JSON secret assignments, and your own `TYPESAFE_API_KEY`) locally BEFORE any payload is sent to `https://api.typesafe.ai` or written to watch replay logs (`SLOPGAP_ALERT_PAYLOADS.jsonl`, `MISSION_CONTRACT.json`, or `--inspect`), and immediately raises critical `SECRET_LEAK_DETECTED` / `SENSITIVE_FILE_ACCESS` / anti-downplay alerts if a watched agent accesses or leaks secrets.
   - **HTTPS Endpoint Lock:** Outbound API calls are restricted strictly to HTTPS `*.typesafe.ai` (no plaintext HTTP or third-party redirects).
   - Your TypeSafe key is stored only on your machine (`~/.slopgap/credentials.json` with `0700` dir / `0600` owner-only permissions on macOS/Linux, macOS Keychain via `stdin`, or your own `TYPESAFE_API_KEY` environment variable) and is never printed to terminal logs, chat, or browser responses.
   - `~/.slopgap/spend_ledger.jsonl` records only timestamps, token counts, latency, model ID, request ID, and estimated USD cost - **zero prompt, chat, or source code text**.
7. **TypeSafe API Data Handling (`https://typesafe.ai/legal/privacy-policy`):** Live checks DO send scoped session excerpts to `https://api.typesafe.ai`; TypeSafe states it will not train models on your inputs, retains personal data as reasonably necessary to provide its services (zero data retention is enterprise-only), and deletes it on request. Use `--dry-run` for 100% offline checks on confidential material.
