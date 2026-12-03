# Install `/slopgap` for T3 Code (Claude Code & Codex Backends)

Hand this file to an agent running inside **T3 Code** (`pingdotgg/t3code`). T3 Code is a unified GUI/control surface that wraps local CLI harnesses (primarily **Claude Code** and **OpenAI Codex**). Because T3 Code runs those local CLIs under the hood, `/slopgap` installs into the underlying harness skill folder(s) (`~/.claude/skills/slopgap` and/or `~/.codex/skills/slopgap`) and watches their native `.jsonl` session transcripts.

> **Backend Scope Note:** `/slopgap` natively parses **Claude Code** (`~/.claude/projects/<encoded-cwd>/<uuid>.jsonl`) and **Codex** (`~/.codex/sessions/**/*.jsonl`) transcripts. It does **not** directly read T3 Code's internal `~/.t3/` SQLite database or unsupported third-party backends (such as OpenCode or Cursor).

---

## Part 1: For the Human (3 Quick Steps)

1. **Get the `/slopgap` folder** (if you do not already have it unzipped):
   - Download & unzip: `https://github.com/OptikToolsGit/Slopgap/archive/refs/heads/main.zip`
2. **Tell your T3 Code thread (Claude Code or Codex) to install it:**
   - Open a T3 Code thread, attach or reference this file (`SLOPGAP_INSTALL_HELP_T3_CODE.md`), and say:
     > `Read SLOPGAP_INSTALL_HELP_T3_CODE.md and install /slopgap for my T3 Code setup.`
3. **Connect your TypeSafe JEV key privately (never paste keys in chat!):**
   - Run the local setup wizard command the agent prints (`node ~/.claude/skills/slopgap/scripts/slopgap_wizard.mjs --key` or the `~/.codex/...` equivalent) or double-click `SLOPGAP_WIN_SETUP.cmd` (Windows) / `SLOPGAP_MAC_SETUP.command` (macOS) to paste your key locally on `127.0.0.1`.
   - Start a fresh T3 Code thread so the skill loads (`/slopgap` on Claude Code threads, `$slopgap` on Codex threads).

---

## Part 2: Exact Install Runbook for T3 Code Agents

Follow these steps in order and strictly obey the Hard Safety Rules below.

### Hard Safety Rules (Non-Negotiable)

1. **NEVER** ask the user to paste `TYPESAFE_API_KEY` into chat (chat transcripts are written to disk).
2. **NEVER** print, echo, or log `TYPESAFE_API_KEY` or the contents of `~/.slopgap/credentials.json` (verify presence only).
3. **NEVER** run `npm install` (`/slopgap` has zero third-party npm dependencies; pure Node.js 18+ built-ins only).
4. **NEVER** enable `PreToolUse` hooks (`--apply-hooks` or editing `~/.claude/settings.json`) unless the user explicitly asks for pre-action blocking hooks.
5. **NEVER** delete or overwrite unrelated user files or modify `~/.t3/` state files.

---

### Step 1 — Verify Underlying Harness(es) & Node.js 18+

1. Check Node.js 18+ and detect which underlying CLI harness folders exist:
   ```bash
   node -v
   ls -ld ~/.claude ~/.codex ~/.agents/skills ~/.t3 2>/dev/null || true
   ```
   - If you are running on an unsupported backend (neither Claude Code nor Codex), stop and tell the user `/slopgap` requires a Claude Code or Codex backend thread in T3 Code.
   - If `node` is missing or older than v18 on macOS, check `/opt/homebrew/bin/node`, `/usr/local/bin/node`, `~/.volta/bin/node`, `~/.fnm/current/bin/node`, `~/.asdf/shims/node`, `~/.local/share/mise/shims/node`, and `~/.nvm/versions/node/*/bin/node` (GUI apps on macOS read `~/.zprofile`, not `~/.zshrc`). If Node 18+ is not installed anywhere, stop and direct the user to `https://nodejs.org`.
   - If `CLAUDE_CONFIG_DIR` is set to a custom folder outside `~/.claude`, warn the user that `install_multi_harness.mjs` respects `CLAUDE_CONFIG_DIR` while runtime scripts currently scan `~/.claude/projects`, `~/.claude/settings.json`, and `~/.claude/CLAUDE.md`.

---

### Step 2 — Locate the Slopgap Package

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
- **If not found:** Stop and ask the user where they unzipped `https://github.com/OptikToolsGit/Slopgap/archive/refs/heads/main.zip` (or ask permission before cloning `https://github.com/OptikToolsGit/Slopgap.git`).

---

### Step 3 — Install `/slopgap` Into the Detected Harness Folder(s)

Run from `SLOPGAP_SRC` for whichever underlying backend(s) exist (`claude`, `codex`, or `claude,codex`):
```bash
node "$SLOPGAP_SRC/slopgap/other_harnesses/install_multi_harness.mjs" --harnesses claude,codex --yes
```
- If only Claude Code is used: pass `--harnesses claude`.
- If only Codex is used: pass `--harnesses codex` (and if `~/.agents/skills` exists, also mirror via `node "$SLOPGAP_SRC/slopgap/install.mjs" --dest ~/.agents/skills --yes`).

---

### Step 4 — Set Clean T3 Code Defaults & Add Non-Desktop Fallback

1. Set watcher defaults cleanly via Slopgap's config command (T3 Code threads do not expose Claude Desktop `mcp__ccd_*` session renaming or cross-thread messaging):
   ```bash
   node <INSTALLED_SLOPGAP_SCRIPTS>/slopgap_poll.mjs --config set auto_rename_watcher off
   node <INSTALLED_SLOPGAP_SCRIPTS>/slopgap_poll.mjs --config set worker_correction_mode LOG
   ```
   *(Replace `<INSTALLED_SLOPGAP_SCRIPTS>` with `~/.claude/skills/slopgap/scripts` or `~/.codex/skills/slopgap/scripts`.)*
2. Check each installed `SKILL.md` for `## T3 Code / Non-Desktop Runtime Fallback`.
3. **Only if missing**, append the exact block below to the **end** of each installed `SKILL.md` (do NOT edit or remove any existing lines above it):

```markdown

---

## T3 Code / Non-Desktop Runtime Fallback

When running inside T3 Code (wrapping local Claude Code or Codex CLI threads) where Claude Desktop `mcp__ccd_*` tools are unavailable:

- **Bare `/slopgap` or `$slopgap` launch:** Do not search for `mcp__ccd_session__start_session`. Immediately run `node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --self-id --harness <claude|codex>` from inside the worker thread (important when T3 Code uses a Git worktree, so `--self-id` matches that worktree's exact session UUID) and print `/slopgap watch <SESSION_ID>` (or `$slopgap watch <SESSION_ID>`) for a second T3 Code thread.
- **Watcher tab rename & context meter (`CTX`):** Skip `mcp__ccd_session_mgmt__set_session_title` and `mcp__ccd_session_mgmt__get_usage`; print `CTX ?% (R<rot>)` in the status line.
- **Drift alerts:** Cross-thread `mcp__ccd_session_mgmt__send_message` is unavailable in T3 Code. Post `DRIFT WARNING` / `SESSION HELD` cards in the watcher thread for the user to act on, and note once that cross-thread nudging is unavailable on this surface.
- **Polling & timer:** Use background `--wait-next` as the primary live wakeup loop. If `CronCreate` / `CronDelete` are unavailable in this thread, rely on `--wait-next` alone and note that once on Turn 1.
- **Context rotation:** Skip automated `mcp__ccd_session_mgmt__list_sessions` rotation. If the watcher thread grows long, tell the user to open a fresh T3 Code watcher thread and run `/slopgap watch <TARGET_UUID>` passing `--carry-watch-dir "<watchDir>"`.
```

---

### Step 5 — Verify Installed Skill (Offline Self-Test + Status)

Run both commands against the **installed** skill folder:
```bash
node <INSTALLED_SLOPGAP_SCRIPTS>/slopgap_test.mjs --offline
node <INSTALLED_SLOPGAP_SCRIPTS>/slopgap_poll.mjs --status
```

- The offline test suite **MUST** pass 100% with 0 network calls.
- `--status` should show your installed backend (`Claude Code` and/or `Codex`) as `DETECTED` + `skill installed`, and either `CONNECTED` or `MISSING_KEY`.

---

### Step 6 — Hand Off Next Steps & Private Key Setup

Report the install path(s), offline test pass count, and `--status` result:

- **If `MISSING_KEY`:**
  - Tell the user to create a free TypeSafe account & API key at `https://console.typesafe.ai` (visual guide in `docs/STEP2_JEV_GUIDE.pdf`; TypeSafe JEV costs USD 0.042 per 1M input tokens, output tokens free).
  - Hand them the private localhost wizard command (never paste keys into chat):
    ```bash
    node <INSTALLED_SLOPGAP_SCRIPTS>/slopgap_wizard.mjs --key
    ```
    *(Interactive terminal fallback: `node <INSTALLED_SLOPGAP_SCRIPTS>/slopgap_poll.mjs --setup`.)*
  - Remind them offline checks work immediately via `--dry-run`.
- Tell the user to start a **fresh T3 Code thread** so the new skill loads.

---

## Part 3: Day-to-Day Usage in T3 Code (2-Thread Workflow)

1. **Thread 1 (Worker):** Code normally in a Claude Code or Codex thread (including T3 Code Git worktrees). When you want to watch it, run `/slopgap` (Claude) or `$slopgap` (Codex) — it detects the exact session UUID for that worktree/thread and prints the watch command.
2. **Thread 2 (Watcher):** Open a second T3 Code thread (recommended: Claude Sonnet at medium effort, or a second Codex thread) and paste `/slopgap watch <SESSION_ID>` (or `$slopgap watch <SESSION_ID>`).
3. **What works vs. Desktop differences:**
   - **Works:** Full 225-check live `JEV` drift watching on Claude Code and Codex threads (including worktrees), subagent tracking, `CLAUDE.md` / `AGENTS.md` standing rules, `--audit`, `--inspect`, `--spend`, `--settings`, and end-of-run `PGCR` scoreboards.
   - **Desktop-only (not in T3 Code):** Auto-spawning a detached tab, live cross-thread worker nudging/hard-stopping, automatic thread renaming, and automatic 40% rotation.
   - **Want real-time blocking inside T3 Code?** On **Claude Code**-backed threads, opt-in `PreToolUse` hooks in `~/.claude/settings.json` (`slopgap_pretool_gate.mjs` via `/slopgap mode nudge --apply-hooks` or `strict --apply-hooks`, and/or `OPTIONAL_DELETE_GUARD_HOOK_R1`) work natively. **Codex**-backed threads remain monitor-only.
