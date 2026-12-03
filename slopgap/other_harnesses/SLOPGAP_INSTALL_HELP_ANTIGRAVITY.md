# Install `/slopgap` for Antigravity / AGY (Windows, macOS & Linux)

Hand this file to **Antigravity (AGY)**. It installs `/slopgap` to `~/.gemini/config/skills/slopgap` (global) or `.agents/skills/slopgap` (per-repo), sets clean Antigravity defaults, and adds a small Antigravity runtime fallback so bare `/slopgap` uses native sibling-conversation spawning (`--spawn-watcher`) instead of Claude Desktop's `mcp__ccd_*` tools.

---

## Part 1: For the Human (3 Quick Steps)

1. **Get the `/slopgap` folder** (if you do not already have it unzipped):
   - Download & unzip: `https://github.com/OptikToolsGit/Slopgap/archive/refs/heads/main.zip`
2. **Tell Antigravity to install it:**
   - Open Antigravity, attach or reference this file (`SLOPGAP_INSTALL_HELP_ANTIGRAVITY.md`), and say:
     > `Read SLOPGAP_INSTALL_HELP_ANTIGRAVITY.md and install /slopgap for my Antigravity setup.`
3. **Connect your TypeSafe JEV key privately (never paste keys in chat!):**
   - Run the local setup wizard command Antigravity prints (`node ~/.gemini/config/skills/slopgap/scripts/slopgap_wizard.mjs --key`) or double-click `SLOPGAP_WIN_SETUP.cmd` (Windows) / `SLOPGAP_MAC_SETUP.command` (macOS) to paste your key locally on `127.0.0.1`.
   - Start a fresh Antigravity conversation so `/slopgap` loads.

---

## Part 2: Exact Install Runbook for Antigravity (AGY)

Follow these steps in order and strictly obey the Hard Safety Rules below.

### Hard Safety Rules (Non-Negotiable)

1. **NEVER** ask the user to paste `TYPESAFE_API_KEY` into chat (transcripts are written to disk).
2. **NEVER** print, echo, or log `TYPESAFE_API_KEY` or the contents of `~/.slopgap/credentials.json` (verify presence only).
3. **NEVER** run `npm install` (`/slopgap` has zero third-party npm dependencies; pure Node.js 18+ built-ins only).
4. **NEVER** enable `PreToolUse` hooks (`--apply-hooks` or editing `~/.gemini/config/hooks.json`) unless the user explicitly asks to turn on pre-action blocking.
5. **NEVER** delete or overwrite unrelated user files.

---

### Step 1 — Verify Node.js 18+

Run:
```bash
node -v
```

- **If `node` prints `v18.x` or newer:** Continue to Step 2.
- **If missing or older than v18:** Check standard macOS/Linux paths (`/opt/homebrew/bin/node`, `/usr/local/bin/node`, `~/.nvm/versions/node/*/bin/node`) or stop and direct the user to install Node.js 18+ LTS from `https://nodejs.org`.

---

### Step 2 — Locate the Slopgap Package

Find the folder containing `slopgap/other_harnesses/install_multi_harness.mjs` (check `.`, `..`, `../..`, `~/Downloads/Slopgap*`, `~/Desktop/Slopgap*`):
- **macOS / Linux:**
  ```bash
  for d in "." ".." "../.." "$HOME/Downloads"/Slopgap* "$HOME/Downloads"/slopgap* "$HOME/Desktop"/Slopgap* "$HOME/Desktop"/slopgap*; do
    [ -f "$d/slopgap/other_harnesses/install_multi_harness.mjs" ] && echo "FOUND: $d"
  done
  ```
- **Windows (PowerShell):**
  ```powershell
  foreach ($d in @(".", "..", "..\..", "$env:USERPROFILE\Downloads\Slopgap*", "$env:USERPROFILE\Desktop\Slopgap*")) {
    Get-Item $d -ErrorAction SilentlyContinue | ForEach-Object {
      if (Test-Path (Join-Path $_.FullName "slopgap\other_harnesses\install_multi_harness.mjs")) { "FOUND: $($_.FullName)" }
    }
  }
  ```

- **If found:** Set `SLOPGAP_SRC` to that folder and continue to Step 3.
- **If not found:** Stop and ask the user where they unzipped `https://github.com/OptikToolsGit/Slopgap/archive/refs/heads/main.zip` (or ask permission before cloning `https://github.com/OptikToolsGit/Slopgap.git`).

---

### Step 3 — Install `/slopgap` for Antigravity

Run from `SLOPGAP_SRC`:
```bash
node "$SLOPGAP_SRC/slopgap/other_harnesses/install_multi_harness.mjs" --harnesses antigravity --yes
```

- Installs globally to `~/.gemini/config/skills/slopgap`.
- *(Optional per-repo install: pass `--project /path/to/repo` to install into `.agents/skills/slopgap`.)*

---

### Step 4 — Set Clean Antigravity Defaults & Add Runtime Fallback

1. Configure Antigravity-clean watcher defaults (disables Desktop-only tab renaming and sets honest alert-only chat mode, since sibling conversations do not share Claude Desktop's `mcp__ccd_session_mgmt__send_message`):
   ```bash
   node ~/.gemini/config/skills/slopgap/scripts/slopgap_poll.mjs --config set auto_rename_watcher off
   node ~/.gemini/config/skills/slopgap/scripts/slopgap_poll.mjs --config set worker_correction_mode LOG
   ```
2. Check whether `~/.gemini/config/skills/slopgap/SKILL.md` already contains `## Antigravity / AGY Runtime Fallback`.
3. **Only if missing**, append the exact block below to the **end** of `~/.gemini/config/skills/slopgap/SKILL.md` (do NOT edit or remove any existing lines above it):

```markdown

---

## Antigravity / AGY Runtime Fallback

When running inside Antigravity (`AGY`) where Claude Desktop `mcp__ccd_*` tools and `CronCreate` are unavailable:

- **Bare `/slopgap` launch:** NEVER spawn a subagent (`invoke_subagent`). Run `node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --spawn-watcher` to create a real top-level sibling conversation pinned to `watcher_agy_model` (default `flash`). If a terminal sandbox blocks localhost HTTP, rerun outside sandbox or give the user the printed `MANUAL_FALLBACK: /slopgap watch <targetId>` command for a new conversation.
- **Watcher tab rename & context meter (`CTX`):** Skip `mcp__ccd_session_mgmt__set_session_title` and `mcp__ccd_session_mgmt__get_usage`; print `CTX ?% (R<rot>)` in the status bar.
- **Drift alerts:** Post `DRIFT WARNING` / `SESSION HELD` cards in the watcher conversation (cross-conversation `mcp__ccd_session_mgmt__send_message` is Desktop-only). For automatic pre-action blocking in Antigravity, the user can opt into `~/.gemini/config/hooks.json` (`PreToolUse`).
- **Event wakeups & backup timer:** Launch `--wait-next` as a background shell command (`run_command` with short `WaitMsBeforeAsync`) and use Antigravity's native `schedule` tool (`CronExpression: "*/5 * * * *"`) instead of `CronCreate`, cancelling via `manage_task` on `AUTO_STOP_*` or `WATCH_CAP_REACHED`.
- **Context rotation:** Skip automated `mcp__ccd_session_mgmt__list_sessions` rotation. If the watcher conversation grows long, ask the user to open a new watcher conversation with `/slopgap watch <TARGET_UUID>` passing `--carry-watch-dir "<watchDir>"`.
```

---

### Step 5 — Verify Installed Skill (Offline Self-Test + Status)

Run both commands against the **installed** `~/.gemini/config/skills/slopgap` folder:
```bash
node ~/.gemini/config/skills/slopgap/scripts/slopgap_test.mjs --offline
node ~/.gemini/config/skills/slopgap/scripts/slopgap_poll.mjs --status
```

- The offline test suite **MUST** pass 100% with 0 network calls.
- `--status` should show `Antigravity DETECTED` and `skill installed`, plus either `CONNECTED` or `MISSING_KEY` (expected before Step 6).

---

### Step 6 — Hand Off Next Steps & Private Key Setup

Report the install path (`~/.gemini/config/skills/slopgap`), offline test pass count, and `--status` result:

- **If `MISSING_KEY`:**
  - Tell the user to create a free TypeSafe account & API key at `https://console.typesafe.ai` (visual guide in `docs/STEP2_JEV_GUIDE.pdf`; TypeSafe JEV costs USD 0.042 per 1M input tokens, output tokens free).
  - Hand them the private localhost wizard command (never paste keys into chat):
    ```bash
    node ~/.gemini/config/skills/slopgap/scripts/slopgap_wizard.mjs --key
    ```
    *(Interactive terminal fallback: `node ~/.gemini/config/skills/slopgap/scripts/slopgap_poll.mjs --setup`.)*
  - Remind them offline audits work immediately via `/slopgap audit agy:latest --dry-run`.
- Tell the user to start a **fresh Antigravity conversation** so `/slopgap` loads.

---

## Part 3: Day-to-Day Usage in Antigravity

1. **Quick-launch a sibling watcher:** Type bare `/slopgap` inside any active Antigravity conversation — it calls `slopgap_poll.mjs --spawn-watcher` to spin up an independent top-level `flash` watcher conversation (not a subagent).
2. **Watch explicitly or cross-harness:** Open a separate Antigravity conversation and type `/slopgap watch agy:latest`, `/slopgap watch <conversation-id>`, `/slopgap watch claude:latest`, or `/slopgap watch codex:latest`.
3. **Optional native `PreToolUse` blocking (opt-in only):**
   - Antigravity natively supports `slopgap_pretool_gate.mjs` (`allow` / `force_ask` / `deny`) in `~/.gemini/config/hooks.json` (template in `slopgap/other_harnesses/resources/antigravity_hooks.template.json`).
   - Only enable when explicitly requested via `/slopgap mode nudge --apply-hooks` (ask before risky mutations) or `/slopgap mode strict --apply-hooks` (deny automatically).
4. **What works vs. Claude Desktop differences:**
   - **Works:** Native transcript reading (`~/.gemini/antigravity*/brain/<id>/.system_generated/logs/transcript.jsonl`), automatic `GEMINI.md` / `AGENTS.md` rule loading, native sibling-conversation auto-spawn (`--spawn-watcher`), child conversation tracking, native `PreToolUse` hooks, full 225-check `JEV` live drift watching, and end-of-run `PGCR` scoreboards.
   - **Desktop-only (not in AGY):** Cross-tab `mcp__ccd_session_mgmt__send_message` worker nudging, `get_usage` self-context polling, and automated 40% standby-tab rotation.
