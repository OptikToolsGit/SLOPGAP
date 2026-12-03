# Install `/slopgap` for OpenAI Codex (Windows, macOS & Linux)

Hand this file to **OpenAI Codex** (CLI or desktop app). It installs `/slopgap` to `~/.codex/skills/slopgap` (and mirrors to `~/.agents/skills/slopgap` if your Codex build uses `~/.agents/skills`), configures monitor-only Codex defaults, and adds a small non-Desktop fallback so the watcher runs cleanly without Claude Desktop's `mcp__ccd_*` tools.

---

## Part 1: For the Human (3 Quick Steps)

1. **Get the `/slopgap` folder** (if you do not already have it unzipped):
   - Download & unzip: `https://github.com/OptikToolsGit/Slopgap/archive/refs/heads/main.zip`
2. **Tell Codex to install it:**
   - Open Codex, attach or reference this file (`SLOPGAP_INSTALL_HELP_CODEX.md`), and say:
     > `Read SLOPGAP_INSTALL_HELP_CODEX.md and install /slopgap for my Codex setup.`
3. **Connect your TypeSafe JEV key privately (never paste keys in chat!):**
   - Run the local setup wizard command Codex prints (`node ~/.codex/skills/slopgap/scripts/slopgap_wizard.mjs --key`) or double-click `SLOPGAP_WIN_SETUP.cmd` (Windows) / `SLOPGAP_MAC_SETUP.command` (macOS) to paste your key locally on `127.0.0.1`.
   - Open a fresh Codex session so the skill loads (`$slopgap` or `/slopgap` depending on your Codex client).

---

## Part 2: Exact Install Runbook for OpenAI Codex

Follow these steps in order and strictly obey the Hard Safety Rules below.

### Hard Safety Rules (Non-Negotiable)

1. **NEVER** ask the user to paste `TYPESAFE_API_KEY` into chat (chat transcripts are written to disk).
2. **NEVER** print, echo, or log `TYPESAFE_API_KEY` or the contents of `~/.slopgap/credentials.json` (verify presence only).
3. **NEVER** run `npm install` (`/slopgap` has zero third-party npm dependencies; pure Node.js 18+ built-ins only).
4. **NEVER** delete or overwrite unrelated user files, and **NEVER** silently modify shell profiles (`~/.zshrc`, `~/.zprofile`, PowerShell profiles).

---

### Step 1 - Verify Node.js 18+

Run:
```bash
node -v
```

- **If `node` prints `v18.x` or newer:** Continue to Step 2.
- **If missing or older than v18 (macOS/Linux):** Check `/opt/homebrew/bin/node`, `/usr/local/bin/node`, `~/.volta/bin/node`, `~/.fnm/current/bin/node`, `~/.asdf/shims/node`, `~/.local/share/mise/shims/node`, and `~/.nvm/versions/node/*/bin/node`. If Node 18+ is not installed anywhere, stop and direct the user to `https://nodejs.org`.

---

### Step 2 - Locate the Slopgap Package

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

### Step 3 - Install `/slopgap` for Codex

1. Install into `~/.codex/skills/slopgap` using the bundled multi-harness installer:
   ```bash
   node "$SLOPGAP_SRC/slopgap/other_harnesses/install_multi_harness.mjs" --harnesses codex --yes
   ```
   *(For a repo-local install instead of global, pass `--project /path/to/repo` to install into `.codex/skills/slopgap`.)*
2. **Optional `~/.agents/skills` mirror (for newer Codex builds that scan `~/.agents/skills`):**
   - Check if `~/.agents/skills` already exists on disk. If it does, also mirror the skill there so both paths stay in sync:
     ```bash
     node "$SLOPGAP_SRC/slopgap/install.mjs" --dest ~/.agents/skills --yes
     ```

---

### Step 4 - Set Clean Codex Defaults & Add Non-Desktop Fallback

1. Set watcher defaults for Codex (monitor-only, no Desktop tab renaming or cross-tab messaging):
   ```bash
   node ~/.codex/skills/slopgap/scripts/slopgap_poll.mjs --config set auto_rename_watcher off
   node ~/.codex/skills/slopgap/scripts/slopgap_poll.mjs --config set worker_correction_mode LOG
   ```
2. Check whether `~/.codex/skills/slopgap/SKILL.md` (and `~/.agents/skills/slopgap/SKILL.md` if mirrored) already contains `## Codex / Non-Desktop Runtime Fallback`.
3. **Only if missing**, append the exact block below to the **end** of each installed `SKILL.md` (do NOT edit or remove any existing lines above it):

```markdown

---

## Codex / Non-Desktop Runtime Fallback

When running inside OpenAI Codex where `mcp__ccd_*` Claude Desktop session tools and `PreToolUse` hooks are unavailable:

- **Bare `$slopgap` / `/slopgap` launch:** Do not search for `mcp__ccd_session__start_session`. Immediately run `node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --self-id --harness codex` and give the user `/slopgap watch <SESSION_ID>` (or `$slopgap watch <SESSION_ID>`) to paste into a second Codex tab.
- **Watcher tab rename:** Skip `mcp__ccd_session_mgmt__set_session_title` cleanly.
- **Watcher context meter (`CTX`):** Skip `mcp__ccd_session_mgmt__get_usage` and print `CTX ?% (R<rot>)` in the status line (never guess a fake percent).
- **Monitor-only alerts:** Codex has no cross-session `send_message` tool and no native `PreToolUse` hook. Post `DRIFT WARNING` / `SESSION HELD` cards in watcher chat for the user to act on; do not attempt `--apply-hooks` for Codex.
- **Polling & timer:** Use `--wait-next` as the primary live wakeup loop. If `CronCreate` / `CronDelete` are unavailable, rely on `--wait-next` alone and note that once on Turn 1.
- **Context rotation:** Skip automated `mcp__ccd_session_mgmt__list_sessions` rotation. If the watcher chat grows long, tell the user to open a fresh Codex tab and run `/slopgap watch <TARGET_UUID>` with `--carry-watch-dir "<watchDir>"`.
```

---

### Step 5 - Verify Installed Skill (Offline Self-Test + Status)

Run both commands against the **installed** `~/.codex/skills/slopgap` folder:
```bash
node ~/.codex/skills/slopgap/scripts/slopgap_test.mjs --offline
node ~/.codex/skills/slopgap/scripts/slopgap_poll.mjs --status
```

- The offline test suite **MUST** pass 100% with 0 network calls.
- `--status` should show `Codex DETECTED` and `skill installed`, plus either `CONNECTED` or `MISSING_KEY` (expected before Step 6).

---

### Step 6 - Hand Off Next Steps & Private Key Setup

Report the install path (`~/.codex/skills/slopgap`, plus `~/.agents/skills/slopgap` if mirrored), offline test pass count, and `--status` result:

- **If `MISSING_KEY`:**
  - Tell the user to create a free TypeSafe account & API key at `https://console.typesafe.ai` (visual guide in `docs/STEP2_JEV_GUIDE.pdf`; TypeSafe JEV costs USD 0.042 per 1M input tokens, output tokens free).
  - Hand them the private localhost wizard command (never paste keys into chat):
    ```bash
    node ~/.codex/skills/slopgap/scripts/slopgap_wizard.mjs --key
    ```
    *(Interactive terminal fallback: `node ~/.codex/skills/slopgap/scripts/slopgap_poll.mjs --setup`.)*
  - Remind them offline audits work immediately via `node ~/.codex/skills/slopgap/scripts/slopgap_poll.mjs --audit codex:latest --dry-run`.
- Tell the user to open a **fresh Codex tab/session** so the new skill loads.

---

## Part 3: Day-to-Day Usage in Codex (2-Tab Workflow)

1. **Invoke the skill:** Use `$slopgap` (or `/slopgap` depending on your Codex UI) in a fresh tab - e.g. `$slopgap status` or `$slopgap audit codex:latest --dry-run`.
2. **Watch a live Codex session (2 tabs):**
   - **Tab 1 (Worker):** Work normally. Type `$slopgap` (or run `node ~/.codex/skills/slopgap/scripts/slopgap_poll.mjs --self-id --harness codex`) to get your session UUID.
   - **Tab 2 (Watcher):** Open a second Codex tab and run `$slopgap watch <SESSION_ID>` (or `codex:latest`).
3. **What works vs. Codex limitations:**
   - **Works:** Native parsing of `~/.codex/sessions/**/*.jsonl` and `~/.codex/session_index.jsonl`, automatic loading of `~/.codex/AGENTS.md` + repo `AGENTS.md`, full 225-check `JEV` live drift watching, `apply_patch` diffs & `exec` inspection, `--audit`, `--inspect`, `--spend`, `--settings`, and end-of-run `PGCR` scoreboards.
   - **Monitor-only:** Codex does not support native `PreToolUse` blocking hooks, auto-spawning sibling tabs, or cross-tab worker nudging. (You can also watch a Codex session from a Claude Code or Antigravity tab using `/slopgap watch codex:latest`.)
