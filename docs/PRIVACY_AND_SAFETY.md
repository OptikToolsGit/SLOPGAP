# Privacy, Data Flow & Safety Disclosure

You should never have to guess what a shared AI skill reads, writes, or sends over the network. This document lists **100% of `/slopgap`'s behavior** so you, your friends, and your coworkers can inspect and trust it.

---

## Plain-English Summary

- **`/slopgap` tracks NO data.** Zero analytics, zero telemetry, zero crash reporting, zero update-check pings, and zero third-party tracking.
- **`/slopgap` sends NO data to Optik Media and Design** or any unrelated third party.
- **The ONLY outbound network traffic** goes to:
  1. **`https://api.typesafe.ai`**, using **your own** TypeSafe API key, strictly when you run a live `/slopgap` check or `/slopgap status`.
  2. **Claude Code Desktop**, handled directly by your existing app.
- **Offline `--dry-run` mode makes ZERO network calls.**
- **Local Secret Redaction Gate (`slopgap_redact.mjs`):** Before ANY payload is sent to `https://api.typesafe.ai` or written to watch replay logs (`SLOPGAP_ALERT_PAYLOADS.jsonl`, `MISSION_CONTRACT.json`, or `--inspect` output), Slopgap automatically redacts API keys (Anthropic, OpenAI, AWS, GitHub, Google, Stripe, Slack, HuggingFace, Groq, TypeSafe, PEM private keys, JWTs, URL passwords, Bearer tokens, `.env`/JSON secret assignments, high-entropy credentials, and your own `TYPESAFE_API_KEY`) on your PC, replacing raw values with `[REDACTED:<TYPE>]` while firing critical `SECRET_LEAK_DETECTED` / `SENSITIVE_FILE_ACCESS` and JEV anti-downplay alerts.
- **HTTPS Endpoint Lock & Key Isolation:** By default, outbound API calls are locked strictly to HTTPS `*.typesafe.ai` (rejecting plaintext `http://` downgrades and third-party endpoint redirects). Power users who opt into `provider: "self_hosted"` in `/slopgap settings` can point at their own `/v1/systemone` or `/v1/decisions` server (HTTP restricted to loopback/LAN/Docker unless explicitly overridden, redirects still blocked, embedded URL credentials blocked), and `TYPESAFE_API_KEY` is strictly isolated so it is **never** sent to any non-`*.typesafe.ai` host.
- **Zero external dependencies (`0` npm packages) & zero unsigned binaries.** Everything (including the cross-platform localhost Web Setup Wizard `slopgap/setup_wizard.mjs` / `slopgap_wizard.mjs`) is 100% readable built-in Node.js source code inside `slopgap/`.

---

## Complete Outbound Network Map

| Destination | Endpoints | Trigger | Data Sent |
|---|---|---|---|
| **`https://api.typesafe.ai`** | `GET /v1/models` | `/slopgap status`, localhost Web Setup Wizard test | Your `Authorization: Bearer` header only (no transcript data). |
| **`https://api.typesafe.ai` (default)** *(or opt-in self-hosted `/v1/systemone` / `/v1/decisions`)* | `GET /v1/models`, `POST /v1/systemone` *(or `/v1/decisions`)* | Live `/slopgap audit`, `/slopgap watch`, `/slopgap status`, optional `PreToolUse` hook, live `/slopgap test` | **Secret-redacted** scoped JSON excerpts of the single session you chose to audit (user goal, recent agent chat/thinking/tool summaries, and loaded standing rules) + typed alignment questions. **Never sent when `--dry-run` or `JEV OFF` is active.** `TYPESAFE_API_KEY` is never sent to non-`*.typesafe.ai` hosts. |
| **Localhost Web Setup Wizard** *(only while you run `setup_wizard.mjs` / `slopgap_wizard.mjs`)* | `http://127.0.0.1:<ephemeral>` | Interactive skill install / JEV key paste window | Bound strictly to loopback `127.0.0.1` (unreachable from LAN), gated by a per-launch 256-bit random token (`timingSafeEqual`), strict `Host` + `Origin` checks, strict CSP / `X-Frame-Options: DENY`, auto-closes on Finish or 15m idle, and never echoes saved keys back to the browser. |
| **Localhost Antigravity Companion Spawner** *(optional, only when Antigravity IDE local env vars are present)* | `http://127.0.0.1:<port>/product.v1.ConversationService/*` | `--spawn-watcher` on Antigravity IDE (`slopgap_transcript.mjs`) | Strictly loopback-locked (`127.0.0.1`, `localhost`, `::1`, redirects disabled) to open a local sibling watcher tab; never contacts any remote host and stays inactive in Claude Code Desktop. |
| **Anywhere else** | **None** | Never | **Nothing.** |

---

## Complete Local Files Read & Written

### Read-Only Inputs
- The specific session transcript you ask `/slopgap` to inspect (Claude Code Desktop `~/.claude/projects/...`, or an explicit `.jsonl` path).
- Standing rule files (if present): `~/.claude/CLAUDE.md`, repo `CLAUDE.md`, and `.md` spec files explicitly mentioned in the mission.

### Local Files Written by `/slopgap`
| Path | Purpose | Contains Work Content or Secrets? |
|---|---|---|
| `~/.slopgap/config.json` | Your preset, guardrail toggles, thresholds, and spend warning caps | No content, no secrets |
| `~/.slopgap/credentials.json` | Your TypeSafe API key (only if you choose local file storage instead of env var or macOS Keychain via `stdin`; `0700` dir / `0600` owner-only permissions on Mac/Linux) | API key only: **never printed, logged, or passed in CLI `argv`** |
| `~/.slopgap/spend_ledger.jsonl` | Append-only local spend tracker for `/slopgap spend` | **Zero prompt/chat/file text**: stores only timestamp, mode, harness, model ID, input/output token counts, latency ms, request ID, and USD cost |
| `~/.slopgap/gate_state/` *(only if opt-in `PreToolUse` hooks enabled)* | User-private `0700` fallback state directory (never uses world-writable `/tmp`) | Session metadata only, no secrets |
| `~/.slopgap/delete_guard/` *(only if opt-in `OPTIONAL_DELETE_GUARD_HOOK_R1` enabled)* | Optional Delete Guard toggle (`deleteguard_mode.json`) and verb/latency log (`logs/delete_guard_log.jsonl`) | Matched verb names & timing only - **never raw command text or secrets** |
| `<watchDir>/` *(only in `/slopgap watch` mode)* | `MISSION_CONTRACT.json`, `slopgap_cursors.json`, `slopgap_poll.lease.json`, `SLOPGAP_RULINGS.jsonl`, `SLOPGAP_ALERT_PAYLOADS.jsonl`, `WARNINGS_LEDGER_R1.jsonl`, `WATCH_ITEMS_LEDGER_R1.jsonl`, `NUDGES_LEDGER_R1.jsonl`, `WATCHER_HEARTBEAT.jsonl` | Watch state & **secret-redacted** replay logs strictly inside your chosen local watch folder (zero-delete lease file: `slopgap_poll.mjs` contains zero `fs` delete calls) |

---

## Safety Guarantees

1. **Read-Only Auditor by Default:** `/slopgap` never edits or deletes your project files and never runs your project's test suite or build commands.
2. **Blocking Hooks Stay Disabled Unless You Opt In:** The installer **never** modifies your Claude Code `settings.json`. Real-time `PreToolUse` templates in `slopgap/skill/resources/` and the optional Delete Guard hook in `slopgap/skill/OPTIONAL_DELETE_GUARD_HOOK_R1/` stay inactive until you intentionally enable them. *(When `PreToolUse` hooks are enabled: refusals, malformed answers, auth blocks, and broken configs always fail safe to `ask`/`deny`; on transient network/local-server outages, `strict` mode fails safe while attended `nudge` mode logs `PRETOOL_API_FAIL_OPEN` and allows the call.)*
3. **TypeSafe API Data Policy (`https://typesafe.ai/legal/privacy-policy`):** TypeSafe states it will not train or fine-tune models on your inputs, retains personal data as reasonably necessary to provide its services (zero data retention is enterprise-only), and deletes it on request.
4. **Confidentiality Best Practice:** If a session contains regulated PII, client secrets, or proprietary material restricted by your organization from external APIs, use **`--dry-run`** so zero data leaves your computer.

---

## Verify It Yourself in 15 Seconds

100% readable source code for the entire Node.js engine (`slopgap/skill/scripts/`), the CLI installer (`slopgap/install.mjs`), the plain-text double-click launchers (`SLOPGAP_WIN_SETUP.cmd` and `SLOPGAP_MAC_SETUP.command`), and the localhost Web Setup Wizard (`slopgap/setup_wizard.mjs` -> `skill/scripts/slopgap_wizard.mjs`) is included right in this repo, with zero compiled binaries and zero npm dependencies. You can inspect every network call in the entire package with a single search:

- **macOS / Linux:**
  ```bash
  grep -rnE "fetch\(|api\.typesafe\.ai|createServer" slopgap/skill/scripts/ slopgap/install.mjs slopgap/setup_wizard.mjs
  ```
- **Windows PowerShell:**
  ```powershell
  Select-String -Path slopgap\skill\scripts\*.mjs, slopgap\install.mjs, slopgap\setup_wizard.mjs -Pattern "fetch\(|api\.typesafe\.ai|createServer"
  ```

You will see only `https://api.typesafe.ai` (endpoint-locked in `slopgap_client.mjs` & `slopgap_config.mjs`), the loopback-only `127.0.0.1` setup wizard (`slopgap_wizard.mjs`), and the loopback-only (`127.0.0.1` / `localhost` / `::1`) Antigravity sibling-tab spawner (`callConversationService` in `slopgap_transcript.mjs`, inactive unless Antigravity IDE local env vars are set).
