# Codex Integration Notes for `/slopgap`

`/slopgap` supports OpenAI Codex natively on Windows and macOS:

1. **Skill Location:** Installed to `~/.codex/skills/slopgap/` (or `.codex/skills/slopgap/` per project).
2. **Standing Rules Loaded Automatically:** `/slopgap` automatically reads `~/.codex/AGENTS.md` plus repository `AGENTS.md` files (alongside `CLAUDE.md` and `GEMINI.md` if present) when verifying whether an agent invented an unlisted rule or cap.
3. **Auditing & Watching Codex Sessions:**
   - Audit the most recent Codex session:
     ```bash
     node ~/.codex/skills/slopgap/scripts/slopgap_poll.mjs --audit codex:latest --last 3
     ```
   - Watch a Codex session continuously from a second Codex, Claude Code, or Antigravity tab:
     ```bash
     node ~/.codex/skills/slopgap/scripts/slopgap_poll.mjs --watch-dir "./slopgap_watch" --target codex:latest
     ```
   - Inspect exact steps (`apply_patch` diffs, `exec` outputs, and assistant chat):
     ```bash
     node ~/.codex/skills/slopgap/scripts/slopgap_poll.mjs --inspect codex:latest 0 40
     ```
4. **Offline Mode:** Add `--dry-run` to run deterministic provenance and Watch Digest checks with zero network requests.
