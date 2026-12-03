# Skeleton Files for Codex, Antigravity, and Other Harnesses

These files are an unverified starting skeleton for anyone who wants to adapt `/slopgap` to Codex, Antigravity, Paseo, or other coding harnesses.

- `SLOPGAP_INSTALL_HELP_VSCODE_MAC.md` - Step-by-step agent install & 2-tab guide for **Claude Code in VS Code on macOS**.
- `SLOPGAP_INSTALL_HELP_CODEX.md` - Step-by-step agent install & 2-tab guide for **OpenAI Codex** (Windows, macOS & Linux).
- `SLOPGAP_INSTALL_HELP_ANTIGRAVITY.md` - Step-by-step agent install & sibling-watcher guide for **Antigravity (AGY)**.
- `SLOPGAP_INSTALL_HELP_PASEO.md` - Step-by-step agent install, auto-spawn & live-nudge guide for **Paseo** daemon hosts.
- `SLOPGAP_INSTALL_HELP_T3_CODE.md` - Step-by-step agent install & 2-thread guide for **T3 Code** (Claude Code & Codex backends).
- `resources/antigravity_hooks.template.json` - Example `PreToolUse` hook config for Antigravity.
- `resources/codex_config.notes.md` - Notes for wiring `/slopgap` into Codex.
- `install_multi_harness.mjs` - Multi-harness CLI installer reference (installs `../skill/` into Antigravity, Claude Code, and/or Codex).
- Shared skill instructions live in `../skill/SKILL.md`.

The main `/slopgap` skill in `slopgap/` is set up for **Claude Code Desktop**.
