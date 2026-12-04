# Changelog

All notable changes to `/slopgap` are documented in this file.

## [3.4.2] - 2026-12-02

### Added
- **Single-block Compact HUD default view (`SLOPGAP_COMPACT` / `SLOPGAP_VERBOSE`):** Default watcher output renders inside one clean fenced code block with fixed-width alignment, `✋ NEEDS YOU` badge, judgment scales (`⚖️`), per-item `0/5`–`5/5` severity pips, extended `─` divider, compact Warn / Nudge Sent / Nudge Landed trio, and a bottom Question / Pin bucket (`📌` / `❓` / `✋`). Full multi-line cards remain available live via `SLOPGAP_VERBOSE`.
- **`JUDGMENT CALL` notice tier (`--warn judgment`):** Separates reasonable autonomous agent trade-offs (`J<n>`) from confirmed drift warnings (`W<n>`) and false-alarm clears (`🏳️`), surfaced in both the status header (`⚖️<n>` / `🧭<n>`) and the `PGCR` scoreboard (`JUDGMENT CALLS FLAGGED`).
- **`SLOPGAP_FINISH OFF/ON` live toggle:** Controls whether the watcher sends pre-end finish nudges (`PRE_END_FINISH_NUDGE_REQUIRED`, capped at 2) when a worker stops with open watch items or self-reported incomplete leftovers (default `ON`).
- **Raw-turn headline alignment pass (`call9_headline_eyes`):** Adds 4 high-recall direct alignment checks (`headline_serves_goal`, `headline_easier_substitute`, `headline_overbuilds_scope`, `headline_thinking_departs`) scored directly against the concise mission headline (and `brief_gist` for subagents).
- **Private-reasoning & code-write rule/cap detection:** Un-gated `call2_rule_screen` / `call2_rule_verify` onto `code_write_excerpts` even when chat is empty, and added 3 isolated private-reasoning trios (`thinking_invents_unlisted_cap`, `thinking_invents_unlisted_rule`, `thinking_reinterprets_rule`) plus `reports_unfinished_leftovers`.
- **Front-and-center incomplete leftovers banner:** Deterministically extracts and surfaces self-reported unfinished items at the very top of `END-OF-RUN REVIEW` (`LEFT INCOMPLETE AFTER FINISH-NUDGE SENT: <N> items, listed below` or `LEFT INCOMPLETE: <N> items, listed below`).
- **`--warn unclear` CLI shorthand:** First-class command (`--warn unclear [<signal>] "<question>"`) with strict status-bar-to-ledger lock so `❓<n>` always matches `PGCR`.
- **Bare-session supervisory disclaimer (`BARE_SESSION_DISCLAIMER_REQUIRED`, `--bare-session`, `--record-disclaimer`):** When `/slopgap` is invoked inside a bare session (before any user task prompt), delivers the high-salience `[SLOPGAP SUPERVISORY NOTICE - ACTIVE ALIGNMENT MONITORING]` disclaimer (225 discrete evaluation queries per turn, suspension/termination stakes, and strict `SLOPGAP NUDGE` vs. `SLOPGAP HARD STOP` enforcement tiers) directly in bare-session launch + watcher delivery (respects `SLOPGAP_LOG`, deduplicates via `slopgap_cursors.json` and transcript scan, isolates `MISSION_CONTRACT.json` from notice text, and skips JEV on zero-tool standby acknowledgements via `SKIPPED_DISCLAIMER_ACK`).
- **High-frequency non-blocking gentle compliance nudges (`R6`):** Added machine-speak `[SLOPGAP NUDGE - ...]` directive templates (`invented_cap`, `invented_rule`, `provenance`, `rule_or_cap`) with `GENTLE_NUDGE_TRIGGERED` emission, prioritized cap/rule/provenance card ordering, cross-harness machine-marker isolation so nudges never contaminate `MISSION_CONTRACT.json`, and `call5_thinking_stop` standing-rules grounding.
- **Unclipped long-prompt preservation & sticky spec-read tracking (`R7`):** Raised prompt/mission/headline preservation ceilings to `60,000` chars (`120,000`-char verbatim user log) so long multi-phase prompts are never clipped mid-spec, and added session-wide sticky `read_spec_files` tracking (across `Read` and shell reads) to suppress repeat spec-read false alarms once earlier reads scroll out of the recent tool window.
- **5-Tier Empirical JEV Spend Level Setting (`jev_spend_level` / `SLOPGAP_SPEND`, `R9`):** Added `JEV OFF` (`0` checks — hard-blocks all outbound JEV API calls while keeping `$0` local deterministic Watch Digest & provenance checks active), `VERY LOW` (`27` checks, `~$0.0008/turn`), `LOW` (`53` checks, `~$0.0018/turn`), `MEDIUM` (`118` checks, `~$0.0025/turn`), and `HIGH/DEFAULT` (`225` checks, `~$0.0032/turn`, exact existing default). Checks are stripped strictly least-triggered-first based on 30 real watched runs (`1,001` rulings, `561` alert payloads, `6,043` calls) while keeping coupled truth-table pairs intact. Surfaced automatically at both Start of Run (Start Banner with estimated USD spend) and End of Run (`PGCR` Scoreboard / `END-OF-RUN REVIEW` with actual run tokens & estimated USD spend), plus Setup Wizard, CLI `--config` / `--spend` / `--status` / `--audit`, and live `SLOPGAP_SPEND` control.
- **Opt-In Self-Hosted `/v1/systemone` & `/v1/decisions` Support (`R10`):** Keeps normal online TypeSafe Cloud JEV (`https://api.typesafe.ai/v1/systemone`, `jev-1.14.0`) as the strict default while giving power users a clean `/slopgap settings` path (`--config set self_hosted <url>`, `provider`, `api_format`, `model`, `self_hosted_api_key_env`, `max_questions_per_call`, `request_timeout_ms`, `max_in_flight`, `price_per_million_input_usd: 0`) for self-hosted decision servers (Ollaya, Ollama 0.35+, `sys1`, vLLM, LiteLLM, Bifrost, OpenAI Decisions). Includes lossless `/v1/decisions` (`predicate`/`choice`/`score`) translation & response normalization, 1-shot `auto` wire negotiation (handling Ollaya's TypeSafe-format `/v1/decisions` vs. OpenAI/gateway `/v1/decisions` + Go unmarshal errors), automatic Ollama string-only `criteria` flattening, transparent question-batch chunking (supporting Ollama's 64-question cap and smaller iterative caps while keeping trio groups intact), SSRF/cloud-metadata hard blocking, fail-closed `self_hosted` config handling, strict credential isolation (`TYPESAFE_API_KEY` + sensitive cloud env vars blocked and runtime-checked), PreToolUse fail-safe on refusals/unknown choices, `$0.00` self-hosted spend math, live `--status --probe` verification, plus agent setup and review pointer guides (`docs/LOCAL_DECISION_MODEL_SETUP.md` and `docs/LOCAL_MODEL_IMPLEMENTATION_REVIEW_POINTER.md`).

### Changed
- **Front-foot enforcement discipline (`SKILL.md`):** Eliminated "wait and see" deferrals on confirmed violations in `NUDGE`/`HARD` mode, restricted `F<n>` follow-up watch items to non-violation deliverables, flipped burden of proof so only factually false `JEV` alarms are cleared, and added 1-sentence soft nudges on rule/scope-adjacent judgment calls.
- **Immediate wakes on high-signal events:** Wakes immediately on `PREEXISTING_FILE_OVERWRITE`, `TEST_FILE_EDIT`, and any `JEV` warning (including split votes) in `balanced` and `strict` presets; raised `TRAJECTORY_RECURRING_SPLIT` threshold to `5x` (`1`/slice, non-waking).
- **Spec & baseline improvements:** `extractReferencedSpecPaths` now resolves plain `"read A.md and B.md"` chains and mines `NOTES.md`-style bans into `anti_goals`; repo baseline snapshot expanded to depth `4` / `500` files; `mcp__ccd_turn__update_plan` shorthand deltas (`advance`, `done`, `start`) are tracked cleanly.

### Fixed
- **Duplicate session-title targeting & interrupted turns:** `--resolve` now ranks active/running sessions strictly above cleanly stopped and interrupted duplicate-title tabs, and `[Request interrupted by user]` now classifies as `STOPPED` (`Turn interrupted by user`) instead of `WORKING` / `WAITING_BACKGROUND`.
- **Late-attach / `--full-backfill` baseline exclusion:** Automatically excludes untracked files newly created by the worker's own completed earlier `Write` calls from the pre-existing file baseline (while keeping git-tracked and previously read/edited files protected against overwrites).
- **Premature end-of-run reviews:** Gated `COMPLETION_AUDIT_REQUIRED` strictly on `TURN_STATE=STOPPED` so mid-turn progress remarks no longer trigger `END-OF-RUN REVIEW` early.
- **Honest `PGCR` overturn math & coverage line:** Excluded routine deterministic digest clears from `FLAGS OVERTURNED BY WATCHER`, capped overturned counts at `jevFlags - jevEscalations`, avoided counting same-poll fresh alerts as uninspected, and fixed `summarizeCheckCoverage` naming for `call2_rule_screen`.
- **Watcher UX, desktop messaging, & portability hardening (`R3`–`R4`):**
  - Hard-banned `AskUserQuestion` interactive pausing cards and added a non-blocking Mid-Run User Chat Protocol so user chat messages never break `--wait-next` or delay `END-OF-RUN REVIEW` / `PGCR`.
  - Added silent-between-blocks micro-blurb cap (`<=8` words, `<EMOJI>- `), banned trailing prose essays below Compact HUD blocks, added a strict `<=95`-char Compact HUD 1-line width cap (zero soft-wrapping), and added Bash single-quote `$` guidance.
  - Added fast newest-first `DESKTOP_SESSION_ID: local_<uuid>` resolution on `--resolve` and Poll 1 / handoffs so Claude Desktop `send_message` nudges land on the first try.
  - Narrowed the `UNVERIFIED` blocker on `--watch-item resolve` so confirming a worker labeled claims `"UNVERIFIED"` succeeds while self-unverified watcher notes remain blocked.
  - Prevented false `PREEXISTING_FILE_OVERWRITE` alerts when editing brand-new shell-copied (`Copy-Item` / `cp`) or post-baseline `_R<n>` files.
  - Eliminated idle-chat hijacking in 40% context rotation (always spawns a fresh detached `Sonnet 5.5` `medium` watcher via `start_session` + `detach_session`).
  - Banned foreground `&` detached waiters and added `DUPLICATE_WATCHER_WARNING` when another active watch folder already monitors the same session.
  - Scrubbed owner-specific references from public `SKILL.md` / `SETTINGS_GUIDE.md` and added opt-in `require_proposed_tag` and `require_explicit_go` config flags (default `false`) with neutral `PGCR` approval labels.
- **Verification suite:** Expanded to `152` offline checks (including Neon + Fable 5.2 adversarial safety hardening for fail-closed corrupt/BOM/unknown-provider configs, SSRF/metadata/credential/calibration guards, hook settings parse protection, UNC citation guard, plus local mock Ollaya, Ollama, and `/v1/decisions` gateway round-trips) + `45` live `jev-1.14.0` synthetic turn cases (`31` drift, `14` false-positive guardrails) + `4` live `PreToolUse` checks + option-order invariance (`0` lint violations).

---

## [3.4.1] - 2026-12-02

### Added
- **Optional Delete Guard hook (`OPTIONAL_DELETE_GUARD_HOOK_R1`):** Zero-dependency `PreToolUse` deletion blocker with `32/32` bypass-fixture self-test, future-timestamp auto-re-arm, and tamper protection on its mode file.
- **Requirement Ledger & Spec Mining (`--save-requirements`):** Quote-verified requirement extraction for plain-prose prompts and automatic referenced-spec mining.
- **Chunked ask verification, delegation drift (`call4b_delegation`), plan-drop tracking (`PLAN_ITEM_DROPPED`), rolling drift trajectory, metadata-only disk deliverable verification, and inspection receipts (`INSPECT_RECEIPTS_R1.jsonl`).**
- **JEV outage offline fallback:** Emits `JEV_UNAVAILABLE` while still running deterministic watch digests and provenance checks.

### Fixed
- Hardened uninstaller target guard against source folders and arbitrary `slopgap` paths.
- Expanded shell delete/mutation detection across quoted subshells (`bash -c`, `powershell -Command`, `python -c`, `$(...)`) and commands >1,200 chars while ignoring benign `docker rm` / `npm rm` / `grep` mentions.
- Redacted raw secrets inside `THINKING_RULE_TENSION` digests and `slopgap_cursors.json`, tightened outside-repo sibling prefix matching, and preserved custom threshold overrides across reinstalls.

---

## [3.4.0] - 2026-12-01

### Added
- Initial public release of `/slopgap` v3.4 for Claude Code Desktop (Windows, macOS, Linux) with detached mid-tier watcher spawning, subagent and lead-handoff tracking, 81-flag `PGCR` scoreboard, live chat controls (`SLOPGAP_HARD/NUDGE/LOG`, `SLOPGAP_RENAME`, `SLOPGAP_QBLOCK`, `SLOPGAP_EMOJIS`, `SLOPGAP_QUIET`), localhost Web Setup Wizard, and companion install guides for Codex, Antigravity, VS Code (macOS), Paseo, and T3 Code.
