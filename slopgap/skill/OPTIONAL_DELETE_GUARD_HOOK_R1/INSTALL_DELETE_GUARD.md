# Optional Delete Guard Hook for Claude Code (`OPTIONAL_DELETE_GUARD_HOOK_R1`)

A zero-dependency, fail-closed Claude Code `PreToolUse` hook (`delete_guard_hook.py`) that blocks known shell and script file-deletion or overwrite patterns before they execute - with zero LLM calls and `< 15ms` latency. *(Note: this is a fast best-effort pattern guard against accidental deletes, not an OS-level sandbox — compiled helper binaries or unlisted library calls are outside its scope, so always keep backups.)*

> **For AI Agents Installing This Hook:** Read this entire file, follow the steps in order, NEVER delete or clobber existing entries in `~/.claude/settings.json`, and run the verification tests in Step 4 before reporting success.

---

## What It Blocks (and What It Allows)

- **Blocked (`permissionDecision: "deny"`):**
  - Shell delete verbs in Bash, PowerShell, and cmd (`rm`, `rmdir`, `unlink`, `shred`, `del`, `erase`, `rd`, `ri`, `Remove-Item`, `trash`, `rimraf`, `Clear-Content`, `find -delete` / `-exec rm`, `robocopy /MIR /PURGE`), including wrapped/chained segments (`sudo`, `xargs`, `&&`, `;`, `|`, `$(...)`).
  - Destructive git commands (`git clean`, `git rm` without `--cached`, `git reset --hard`, `git checkout --`, `git restore` without `--staged`, `git stash drop/clear`).
  - Overwrites of **existing** files (`>` redirect, `cp`/`mv`/`Copy-Item`/`Move-Item`/`Rename-Item` onto an existing path, `Set-Content`/`Out-File` without `-Append`, `ffmpeg -y`).
  - Inline code and invoked script files containing delete APIs (`python -c`, `node -e`, `powershell -Command` / `-EncodedCommand`, `.py`, `.js`, `.mjs`, `.sh`, `.ps1`, `.bat`).
- **Allowed:**
  - Creating brand-new files (`>` onto a non-existent path, writing versioned `_R<n>` copies).
  - Read/search commands that mention delete words in strings (`grep`, `rg`, `Select-String`, `echo`, `git commit -m`).
  - Redirects to `/dev/null`, `NUL`, or `$null`, `git rm --cached`, `git restore --staged`, and `Set-Content -Append`.
- **Fail-closed safety:** Any unexpected error inside the hook exits with code `2` (blocking the tool call rather than failing open).

---

## Step 1 - Prerequisites

Verify Python `3.9+` is available on the machine (standard library only - no `pip install` needed):

- **macOS / Linux:** `python3 --version`
- **Windows:** `py -3 --version` (recommended - avoids the Microsoft Store `python` stub) or `python --version`

---

## Step 2 - Copy the Hook to a Stable Location

Resolve `<THIS_DIR>` to the folder containing this `INSTALL_DELETE_GUARD.md` file (for example `~/.claude/skills/slopgap/OPTIONAL_DELETE_GUARD_HOOK_R1`), then copy `delete_guard_hook.py` into `~/.claude/hooks/delete_guard/` (or point `settings.json` directly at `<THIS_DIR>/delete_guard_hook.py`):

**macOS / Linux:**
```bash
mkdir -p ~/.claude/hooks/delete_guard
cp "<THIS_DIR>/delete_guard_hook.py" ~/.claude/hooks/delete_guard/delete_guard_hook.py
```

**Windows (PowerShell):**
```powershell
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.claude\hooks\delete_guard" | Out-Null
Copy-Item "<THIS_DIR>\delete_guard_hook.py" "$env:USERPROFILE\.claude\hooks\delete_guard\delete_guard_hook.py"
```

---

## Step 3 - Register the `PreToolUse` Hook in `~/.claude/settings.json`

Ask the user for explicit confirmation before editing `~/.claude/settings.json`. Merge the entry below into `hooks.PreToolUse` **without removing any existing hooks**. Including `Write|Edit|MultiEdit` in the matcher activates tamper protection on `deleteguard_mode.json` without blocking normal file writes or edits.

**macOS / Linux (`~/.claude/settings.json`):**
```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|PowerShell|Write|Edit|MultiEdit",
        "hooks": [
          {
            "type": "command",
            "command": "python3 \"/Users/<YOUR_USER>/.claude/hooks/delete_guard/delete_guard_hook.py\"",
            "timeout": 15
          }
        ]
      }
    ]
  }
}
```

**Windows (`%USERPROFILE%\.claude\settings.json`):**
```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|PowerShell|Write|Edit|MultiEdit",
        "hooks": [
          {
            "type": "command",
            "command": "py -3 \"C:\\Users\\<YOUR_USER>\\.claude\\hooks\\delete_guard\\delete_guard_hook.py\"",
            "timeout": 15
          }
        ]
      }
    ]
  }
}
```

*(Replace `<YOUR_USER>` with the actual absolute home directory path resolved on the machine. On Windows, `py -3` avoids the Microsoft Store `WindowsApps\python.exe` stub; if `py` is unavailable, use the full path to your real `python.exe` binary instead.)*

---

## Step 4 - Verify Installation (Required)

1. **Run the built-in synthetic fixture suite** (must report `0` mismatches):
   ```bash
   python3 "<THIS_DIR>/delete_guard_hook.py" --fixture "<THIS_DIR>/fixtures_selftest.json" --time 20
   ```
   *(Use `py -3` - or your full `python.exe` path - on Windows.)*

2. **Check hook status & state folder:**
   ```bash
   python3 ~/.claude/hooks/delete_guard/delete_guard_hook.py --mode status
   ```
   Confirm `"mode": "on"`.

3. **Test the live stdin JSON contract (safe - executes nothing):**
   ```bash
   echo '{"tool_name":"Bash","tool_input":{"command":"rm -rf demo_file"}}' | python3 ~/.claude/hooks/delete_guard/delete_guard_hook.py
   ```
   Confirm stdout prints `"permissionDecision": "deny"`.

---

## Daily Controls & Troubleshooting

- **Temporarily pause for maintenance** (automatically re-arms back to `ON` after **60 minutes**):
  ```bash
  python3 ~/.claude/hooks/delete_guard/delete_guard_hook.py --mode off
  ```
- **Re-arm immediately:**
  ```bash
  python3 ~/.claude/hooks/delete_guard/delete_guard_hook.py --mode on
  ```
- **Inspect audit log** (records timestamps, decisions, matched verbs, and latency - never raw command text):
  - Default location: `~/.slopgap/delete_guard/logs/delete_guard_log.jsonl` (customizable via `DELETE_GUARD_STATE_DIR`).
- **Uninstall:** Remove the `delete_guard_hook.py` entry from `hooks.PreToolUse` in `~/.claude/settings.json` and restart Claude Code.
