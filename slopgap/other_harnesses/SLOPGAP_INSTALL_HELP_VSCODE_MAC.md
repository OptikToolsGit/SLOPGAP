# Install `/slopgap` for Claude Code in VS Code (macOS)

Hand this file to **Claude Code** inside **VS Code** on macOS. It installs `/slopgap` to the standard `~/.claude/skills/slopgap` path, configures clean VS Code defaults, and adds a small non-Desktop fallback so the watcher runs smoothly without Claude Desktop's `mcp__ccd_*` session tools.

---

## Part 1: For the Human (3 Quick Steps)

1. **Get the `/slopgap` folder** (if you do not already have it unzipped):
   - Download & unzip: `https://github.com/OptikToolsGit/Slopgap/archive/refs/heads/main.zip`
2. **Tell Claude Code in VS Code to install it:**
   - Open VS Code with Anthropic's official **Claude Code** extension (or run `claude` in VS Code's integrated terminal).
   - Attach or open this file (`SLOPGAP_INSTALL_HELP_VSCODE_MAC.md`) and say:
     > `Read SLOPGAP_INSTALL_HELP_VSCODE_MAC.md and install /slopgap for my VS Code Claude Code setup on macOS.`
3. **Connect your TypeSafe JEV key privately (never paste keys in chat!):**
   - After Claude finishes installing, run the local setup wizard command it prints (`node ~/.claude/skills/slopgap/scripts/slopgap_wizard.mjs --key`) or double-click `SLOPGAP_MAC_SETUP.command` in Finder to paste your key into `127.0.0.1` locally.
   - Open a fresh Claude Code tab (or reload VS Code via `Cmd+Shift+P` -> `Developer: Reload Window`) so `/slopgap` loads.

---

## Part 2: Exact Install Runbook for Claude Code (VS Code on macOS)

Follow these steps in order and strictly obey the Hard Safety Rules below.

### Hard Safety Rules (Non-Negotiable)

1. **NEVER** ask the user to paste `TYPESAFE_API_KEY` into chat (chat transcripts are written to disk).
2. **NEVER** print, echo, or log `TYPESAFE_API_KEY` or the contents of `~/.slopgap/credentials.json` (verify presence only).
3. **NEVER** run `npm install` (`/slopgap` has zero third-party npm dependencies; pure Node.js 18+ built-ins only).
4. **NEVER** enable `PreToolUse` hooks (`--apply-hooks` or editing `~/.claude/settings.json`) unless the user explicitly asks to enable pre-action blocking hooks.
5. **NEVER** delete or overwrite unrelated user files, and **NEVER** silently edit `~/.zprofile` or `~/.zshrc` without user approval.

---

### Step 1 - Confirm Claude Code Surface & Default macOS Path

1. Verify you are **Anthropic's Claude Code** (VS Code extension or Claude Code CLI).
   - If you are a different tool (e.g., GitHub Copilot, Cline, Roo Code, Cursor), **STOP** and tell the user `/slopgap` requires Claude Code because it loads `~/.claude/skills/slopgap/SKILL.md` and reads `~/.claude/projects/<encoded-cwd>/<uuid>.jsonl`.
2. Check whether `CLAUDE_CONFIG_DIR` is customized:
   ```bash
   echo "CLAUDE_CONFIG_DIR=${CLAUDE_CONFIG_DIR:-<unset>}"
   ls -ld ~/.claude 2>/dev/null || echo "~/.claude not created yet"
   ```
   - **If `CLAUDE_CONFIG_DIR` is unset (standard macOS path `~/.claude`):** Continue to Step 2.
   - **If `CLAUDE_CONFIG_DIR` is set to a non-default directory:** Stop and warn the user that `install.mjs` respects `CLAUDE_CONFIG_DIR`, while Slopgap's runtime scripts (`slopgap_transcript.mjs`, `slopgap_poll.mjs`, `slopgap_provenance.mjs`) currently read `~/.claude/projects`, `~/.claude/settings.json`, and `~/.claude/CLAUDE.md`. Ask whether they want to proceed using `~/.claude` or wait for a custom-dir update.

---

### Step 2 - Verify Node.js 18+ Inside VS Code's Shell `PATH`

Run inside your Bash tool:
```bash
node -v
```

- **If `node` prints `v18.x` or newer:** Continue to Step 3.
- **If `node` is missing or older than v18:** VS Code launched from the Mac Dock often misses Homebrew or version-manager paths stored only in `~/.zshrc` instead of `~/.zprofile`. Check standard macOS locations:
  ```bash
  for p in /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" "$HOME/.fnm/current/bin/node" "$HOME/.asdf/shims/node" "$HOME/.local/share/mise/shims/node" "$HOME/.nvm/versions/node"/*/bin/node; do
    [ -x "$p" ] && echo "$p -> $("$p" -v 2>/dev/null)"
  done
  ```
  - **If a Node 18+ binary is found there:** Use that full binary path for Steps 4–6, and tell the user in your final reply to expose its folder in `~/.zprofile` (or VS Code setting `claudeCode.environmentVariables`) and reload VS Code so future `/slopgap` calls find `node` on `PATH`.
  - **If no Node 18+ binary exists anywhere on the Mac:** Stop and tell the user to install Node.js 18+ LTS from `https://nodejs.org`, reload VS Code, and rerun this doc.

---

### Step 3 - Locate the Slopgap Folder

Look for `slopgap/install.mjs` in the current workspace, parent folders, or common Mac download folders:
```bash
for d in "." ".." "../.." "$HOME/Downloads"/Slopgap* "$HOME/Downloads"/slopgap* "$HOME/Desktop"/Slopgap* "$HOME/Desktop"/slopgap*; do
  [ -f "$d/slopgap/install.mjs" ] && echo "FOUND: $d"
done
```

- **If found:** Set `SLOPGAP_SRC` to that folder and continue to Step 4.
- **If not found:** Stop and ask the user either (a) for the path where they unzipped `https://github.com/OptikToolsGit/Slopgap/archive/refs/heads/main.zip`, or (b) permission to clone `https://github.com/OptikToolsGit/Slopgap.git` into a folder they choose.

---

### Step 4 - Install `/slopgap` to `~/.claude/skills/slopgap`

Run from `SLOPGAP_SRC`:
```bash
node "$SLOPGAP_SRC/slopgap/install.mjs" --yes
```

*(Note: The installer output says "Claude Code Desktop". That is expected - the Claude Code VS Code extension uses the exact same `~/.claude/skills/slopgap` directory.)*

---

### Step 5 - Set Clean VS Code Defaults & Add Non-Desktop Fallback

1. Configure watcher defaults cleanly via Slopgap's own config command (disables Desktop-only tab renaming and sets honest watcher-chat alert mode because VS Code has no cross-tab `send_message` tool):
   ```bash
   node "$HOME/.claude/skills/slopgap/scripts/slopgap_poll.mjs" --config set auto_rename_watcher off
   node "$HOME/.claude/skills/slopgap/scripts/slopgap_poll.mjs" --config set worker_correction_mode LOG
   ```
2. Check if `~/.claude/skills/slopgap/SKILL.md` already contains `## VS Code / Non-Desktop Runtime Fallback`:
   ```bash
   grep -q "## VS Code / Non-Desktop Runtime Fallback" "$HOME/.claude/skills/slopgap/SKILL.md" && echo "ALREADY_PRESENT" || echo "NEEDS_APPEND"
   ```
3. **Only if it prints `NEEDS_APPEND`**, append the exact block below to the **end** of `~/.claude/skills/slopgap/SKILL.md` (do NOT edit or remove any existing lines above it):

```markdown

---

## VS Code / Non-Desktop Runtime Fallback

When running inside the Claude Code VS Code extension or terminal CLI where `mcp__ccd_*` Desktop session tools are unavailable:

- **Bare `/slopgap` launch:** Do not loop searching for `mcp__ccd_session__start_session`. Immediately use the CLI fallback (`node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --self-id --harness claude`) and give the user `/slopgap watch <SESSION_ID>` to paste into a second Claude Code tab in VS Code.
- **Watcher tab rename:** Skip `mcp__ccd_session_mgmt__set_session_title` cleanly.
- **Watcher context meter (`CTX`):** Skip `mcp__ccd_session_mgmt__get_usage` and print `CTX ?% (R<rot>)` in the status line (never stall or guess a fake percent).
- **Drift alerts & nudges:** Cross-session messaging (`mcp__ccd_session_mgmt__send_message`) is unavailable in VS Code. Post `DRIFT WARNING` / `SESSION HELD` cards in watcher chat for the user to act on, and note once that cross-tab nudging is unavailable on this surface.
- **Backup timer:** Rely on the background `Bash` `--wait-next` loop as the primary wake trigger. If `CronCreate` / `CronDelete` are unavailable in the current VS Code build, skip the backup cron and note that once on Turn 1.
- **Context rotation:** Skip automated `mcp__ccd_session_mgmt__list_sessions` rotation. If the watcher session grows long, advise the user to open a fresh watcher tab and run `/slopgap watch <TARGET_UUID>` passing `--carry-watch-dir "<watchDir>"`.
```

---

### Step 6 - Verify Installed Skill (Offline Self-Test + Status)

Run both commands against the **installed** `~/.claude/skills/slopgap` folder:
```bash
node "$HOME/.claude/skills/slopgap/scripts/slopgap_test.mjs" --offline
node "$HOME/.claude/skills/slopgap/scripts/slopgap_poll.mjs" --status
```

- The offline test suite **MUST** pass 100% with 0 network calls.
- `--status` should show `Claude Code DETECTED` and `skill installed`, plus either `CONNECTED` (key already configured) or `MISSING_KEY` (expected on first-time setup before Step 7).

---

### Step 7 - Hand Off Next Steps & Private Key Setup

Report the install path (`~/.claude/skills/slopgap`), offline test pass count, and `--status` result to the user:

- **If `MISSING_KEY`:**
  - Tell the user to create a free TypeSafe account & API key at `https://console.typesafe.ai` (visual guide in `docs/STEP2_JEV_GUIDE.pdf` inside the Slopgap folder; TypeSafe JEV costs USD 0.042 per 1M input tokens, output tokens free).
  - Give them the private localhost wizard command to run in VS Code's integrated terminal (never paste keys into chat):
    ```bash
    node ~/.claude/skills/slopgap/scripts/slopgap_wizard.mjs --key
    ```
    *(Or double-click `SLOPGAP_MAC_SETUP.command` in Finder - if macOS Gatekeeper blocks a downloaded zip on first double-click, click **Open Anyway** in **System Settings -> Privacy & Security**. Interactive terminal fallback: `node ~/.claude/skills/slopgap/scripts/slopgap_poll.mjs --setup`.)*
  - Remind them `/slopgap audit latest --dry-run` works offline right away with zero API key.
- Tell the user to open a **fresh Claude Code tab** (or run `Cmd+Shift+P` -> `Developer: Reload Window` if `/slopgap` does not appear immediately).

---

## Part 3: Day-to-Day Usage in VS Code (2-Tab Workflow)

1. **Test the install:** In a fresh Claude Code tab, run `/slopgap status` or `/slopgap audit latest --dry-run`.
2. **Start a live watch (2 tabs):**
   - **Tab 1 (Worker):** Work normally. When you want to watch it, type `/slopgap` - it auto-detects the session ID and prints `/slopgap watch <SESSION_ID>`.
   - **Tab 2 (Watcher):** Open a second Claude Code tab (`Cmd+Shift+P` -> **Claude Code: Open in New Tab**, or open a second integrated terminal tab with `claude --model claude-sonnet-5-5 --effort medium`) and paste `/slopgap watch <SESSION_ID>`.
3. **What works vs. Desktop differences in VS Code:**
   - **Works:** Full 225-check live `JEV` drift watching (~2–4s wakeups), subagent tracking, `HANDOFF.md` successor tracking, `/slopgap audit`, `/slopgap inspect`, `/slopgap spend`, `/slopgap settings`, and end-of-run `PGCR` scoreboards.
   - **Desktop-only (not in VS Code):** Auto-spawning a detached tab, live cross-tab worker nudging/hard-stopping, automatic watcher tab renaming, and automatic 40% rotation.
   - **Want real-time blocking inside VS Code?** Because cross-tab nudges are Desktop-only, you can optionally opt into local `PreToolUse` hooks in `~/.claude/settings.json` (which **do** work in VS Code):
     - Semantic JEV pre-action gate: `/slopgap mode nudge` (prompts before suspicious mutations) or `/slopgap mode strict` (blocks automatically), then explicitly approve `--apply-hooks`.
     - Zero-AI delete & overwrite guard: point Claude Code at `~/.claude/skills/slopgap/OPTIONAL_DELETE_GUARD_HOOK_R1/INSTALL_DELETE_GUARD.md`.
