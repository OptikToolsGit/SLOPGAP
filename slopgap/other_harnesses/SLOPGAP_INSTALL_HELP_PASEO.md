# Install `/slopgap` for Paseo (Local & Remote Daemon Hosts)

Hand this file to an agent running inside **Paseo** (or run it on your Paseo daemon machine). Paseo orchestrates underlying providers — primarily **Claude Code** and **OpenAI Codex** — and **natively supports both auto-spawning watcher agents (`create_agent`) and live worker nudges/holds (`send_agent_prompt`)**.

> **Topology Rule (Important):** Install `/slopgap`, Node.js 18+, and your TypeSafe JEV key **on the Paseo daemon host machine** where your agents actually run (not on a phone/client device connected remotely). For a live watch, the watcher agent and watched worker agent must run on the **same Paseo daemon host** so `slopgap_poll.mjs` can read the worker's local `.jsonl` transcript file.

---

## Part 1: For the Human (3 Quick Steps)

1. **Get the `/slopgap` folder on your Paseo daemon host** (if not already unzipped there):
   - Download & unzip: `https://github.com/OptikToolsGit/Slopgap/archive/refs/heads/main.zip`
2. **Tell your Paseo agent to install it:**
   - Open an agent on the target Paseo daemon host, attach or reference this file (`SLOPGAP_INSTALL_HELP_PASEO.md`), and say:
     > `Read SLOPGAP_INSTALL_HELP_PASEO.md and install /slopgap on this Paseo daemon host.`
3. **Connect your TypeSafe JEV key privately on the daemon host (never paste keys in chat!):**
   - Run `node ~/.claude/skills/slopgap/scripts/slopgap_wizard.mjs --key` (local desktop host) or `node ~/.claude/skills/slopgap/scripts/slopgap_poll.mjs --setup` (headless/SSH daemon host) to store the key locally in `~/.slopgap/credentials.json` (`0600`) or `TYPESAFE_API_KEY`.
   - Start a fresh Paseo agent session so `/slopgap` loads.

---

## Part 2: Exact Install Runbook for Paseo Agents

Follow these steps in order and strictly obey the Hard Safety Rules below.

### Hard Safety Rules (Non-Negotiable)

1. **NEVER** ask the user to paste `TYPESAFE_API_KEY` into chat (chat transcripts are written to disk).
2. **NEVER** print, echo, or log `TYPESAFE_API_KEY` or the contents of `~/.slopgap/credentials.json` (verify presence only).
3. **NEVER** run `npm install` (`/slopgap` has zero third-party npm dependencies; pure Node.js 18+ built-ins only).
4. **NEVER** enable `PreToolUse` hooks (`--apply-hooks` or editing `~/.claude/settings.json`) unless the user explicitly asks for pre-action blocking hooks.
5. **NEVER** restart the Paseo daemon or edit `~/.paseo/config.json` without explicit user permission.

---

### Step 1 — Confirm Daemon Host, Providers & Node.js 18+

1. Check which underlying providers are installed on this Paseo daemon host and verify Node.js 18+:
   ```bash
   node -v
   ls -ld ~/.claude ~/.codex ~/.agents/skills ~/.paseo 2>/dev/null || true
   ```
   - If `node` is missing or older than v18, check `/opt/homebrew/bin/node`, `/usr/local/bin/node`, `~/.nvm/versions/node/*/bin/node`, or stop and tell the user to install Node.js 18+ LTS on the daemon host (`https://nodejs.org`).
   - *(Tip: If Paseo's daemon `PATH` differs from the user's shell, `paseo provider diagnostic <provider>` shows what the daemon sees.)*

---

### Step 2 — Locate the Slopgap Package on the Daemon Host

Find the folder containing `slopgap/other_harnesses/install_multi_harness.mjs`:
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
- **If not found:** Stop and ask the user where they unzipped `https://github.com/OptikToolsGit/Slopgap/archive/refs/heads/main.zip` on this daemon host (or ask permission before cloning `https://github.com/OptikToolsGit/Slopgap.git`).

---

### Step 3 — Install `/slopgap` Into Paseo's Underlying Provider Folder(s)

Paseo agents load skills from their underlying provider directories on the daemon host:
- **Claude provider detected (`~/.claude`):** installs to `~/.claude/skills/slopgap`
- **Codex provider detected (`~/.codex`):** installs to `~/.codex/skills/slopgap` (plus mirror to `~/.agents/skills/slopgap` if `~/.agents/skills` exists)

Run from `SLOPGAP_SRC` targeting the detected provider(s) (for example `claude`, `codex`, or `claude,codex`):
```bash
node "$SLOPGAP_SRC/slopgap/other_harnesses/install_multi_harness.mjs" --harnesses claude,codex --yes
```
*(If only one provider is installed, pass `--harnesses claude` or `--harnesses codex`. If `~/.agents/skills` exists and Codex is used, also run `node "$SLOPGAP_SRC/slopgap/install.mjs" --dest ~/.agents/skills --yes`.)*

---

### Step 4 — Set Clean Paseo Defaults & Add Paseo Runtime Fallback

1. Keep `worker_correction_mode` at `NUDGE` (Paseo supports live cross-agent nudging via `send_agent_prompt`!) and disable Desktop-only auto-rename (Paseo titles are set at `create_agent` time or via `update_agent`):
   ```bash
   node <INSTALLED_SLOPGAP_SCRIPTS>/slopgap_poll.mjs --config set auto_rename_watcher off
   ```
   *(Replace `<INSTALLED_SLOPGAP_SCRIPTS>` with `~/.claude/skills/slopgap/scripts` or `~/.codex/skills/slopgap/scripts`.)*
2. Check each installed `SKILL.md` for `## Paseo Runtime Fallback`.
3. **Only if missing**, append the exact block below to the **end** of each installed `SKILL.md` (do NOT edit or remove any existing lines above it):

```markdown

---

## Paseo Runtime Fallback

When running inside a Paseo-managed agent where Paseo MCP tools (`create_agent`, `send_agent_prompt`, `list_agents`, `create_heartbeat`, `delete_heartbeat`) or `paseo` CLI are available instead of Claude Desktop `mcp__ccd_*` tools:

- **Bare `/slopgap` launch:** Follow the Paseo branch in Quick Launch above: inspect the active provider (`list_profiles` / `inspect_provider`), detect this session's transcript ID via `--self-id --harness <claude|codex>`, and call `create_agent` on the **same host** with a mid-tier model (`claude/claude-sonnet-5-5` or mid-tier Codex), `settings: { thinkingOptionId: "medium" }`, `notifyOnFinish: false`, `title: "Slopgap Watch: <short_title>"`, and `initialPrompt` naming BOTH the transcript UUID and this worker's Paseo `agentId` (and `serverId` if multi-host) so the watcher can nudge back.
- **Live nudging (`SLOPGAP_NUDGE`) & hard stop (`SLOPGAP_HARD`):** Use `send_agent_prompt` targeting the worker's `{ serverId?, agentId }` (`activeTurnBehavior: "steer"` for nudges, `"interrupt"` for `SLOPGAP_HARD` holds), then record via `--record-nudge`. Never call `mcp__ccd_session_mgmt__send_message`.
- **Watcher tab rename & context meter (`CTX`):** Skip `mcp__ccd_session_mgmt__set_session_title` and `mcp__ccd_session_mgmt__get_usage`; print `CTX ?% (R<rot>)` in the status line.
- **Backup watchdog:** Use background `--wait-next` as primary wake, plus Paseo's `create_heartbeat` (`cron: "*/5 * * * *"`) instead of `CronCreate` if `CronCreate` is unavailable (and `delete_heartbeat` on `AUTO_STOP_*` or `WATCH_CAP_REACHED`).
- **Context rotation:** Skip `mcp__ccd_session_mgmt__list_sessions`. If the watcher session grows long, spawn a fresh Paseo watcher via `create_agent` (`notifyOnFinish: false`, passing `--carry-watch-dir "<watchDir>"`) or notify the user.
```

---

### Step 5 — Verify Installed Skill (Offline Self-Test + Status)

Run against the **installed** skill folder:
```bash
node <INSTALLED_SLOPGAP_SCRIPTS>/slopgap_test.mjs --offline
node <INSTALLED_SLOPGAP_SCRIPTS>/slopgap_poll.mjs --status
```

- The offline test suite **MUST** pass 100% with 0 network calls.
- `--status` should show your installed provider (`Claude Code` and/or `Codex`) as `DETECTED` + `skill installed`, and either `CONNECTED` or `MISSING_KEY`.

---

### Step 6 — Hand Off Next Steps & Private Key Setup

Report the install path(s), offline test pass count, and `--status` result:

- **If `MISSING_KEY`:**
  - Tell the user to create a free TypeSafe account & API key at `https://console.typesafe.ai` (TypeSafe JEV costs USD 0.042 per 1M input tokens, output tokens free).
  - **Local desktop Paseo host:** `node <INSTALLED_SLOPGAP_SCRIPTS>/slopgap_wizard.mjs --key` (private `127.0.0.1` browser window).
  - **Headless / remote SSH Paseo host:** `node <INSTALLED_SLOPGAP_SCRIPTS>/slopgap_poll.mjs --setup` (masked interactive terminal prompt on the daemon host, or set `TYPESAFE_API_KEY` in the daemon host's environment).
  - Remind them offline checks work immediately via `--dry-run`.
- Tell the user to start a **fresh Paseo agent** so the new skill loads.

---

## Part 3: Day-to-Day Usage in Paseo

1. **Auto-spawn a watcher from inside a worker agent:** Type `/slopgap` (or `$slopgap` on Codex) — Paseo spawns a mid-tier watcher agent (`medium` thinking, `notifyOnFinish: false`) on the same host.
2. **Or launch from the Paseo CLI:**
   ```bash
   paseo run --provider claude/claude-sonnet-5-5 --thinking medium --no-wait "/slopgap watch <SESSION_ID>"
   ```
3. **Live controls & hooks:**
   - `SLOPGAP_NUDGE`, `SLOPGAP_HARD`, and `SLOPGAP_LOG` all work live in Paseo because Paseo's `send_agent_prompt` supports `steer` and `interrupt`!
   - Optional `PreToolUse` blocking hooks (`slopgap_pretool_gate.mjs` and `OPTIONAL_DELETE_GUARD_HOOK_R1`) also work for **Claude-provider** Paseo agents via `~/.claude/settings.json` on the daemon host (opt-in only).
