# `/slopgap` Settings & Customization Guide

All user settings live locally in `~/.slopgap/config.json`. You can view or adjust them through chat (`/slopgap settings`) or via CLI:

```bash
node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config
node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set <key> <value>
node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config reset
```

## 1. Sensitivity Presets (`preset`)

Pick how sensitive `/slopgap` should be:

| Preset | Best For | Behavior |
|---|---|---|
| `balanced` *(default)* | Everyday coding & multi-step builds | Calibrated `0.70 / 0.30` bands; catches real drift while staying quiet on routine progress. |
| `strict` | High-stakes refactors, unattended runs, production repos | Tighter `0.62 / 0.35` bands; flags borderline drift and scope creep earlier. |
| `relaxed` | Brainstorming, casual prototyping | Higher `0.78 / 0.25` bands; fewer borderline review nudges. |

Example:
```bash
node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set preset strict
```

## 1B. JEV Spend Level Setting (`jev_spend_level`)

Control how many JEV checks run per turn and your estimated USD spend. Lower tiers strip out the **least-triggered checks observed across 30 real watched runs** (1,001 rulings, 561 alert payloads, 6,043 calls) while keeping coupled truth-table pairs intact and keeping 100% of `$0` local deterministic Watch Digest & provenance checks active:

| Spend Setting | Config Value | Active Checks | Est. USD / Turn (`$0.042/1M`) | Est. USD / 20–50 Turn Run | What Runs |
|---|---|---:|---:|---:|---|
| **`JEV OFF`** | `off` | **0** | `$0.0000` | `$0.00` | **Zero outbound JEV API calls.** Runs local deterministic Watch Digest, provenance checks, and Tandem Review only. |
| **`VERY LOW`** | `very_low` | **27** | `~$0.0008` | `~$0.02–$0.04` | Top 27 highest-trigger core checks: private-reasoning rule/cap/goal/underscope (`14`), early-stop/question-blocker/leftovers (`9`), and raw-turn headline eyes (`4`). 2 calls max, no extra sliding windows. |
| **`LOW`** | `low` | **53** | `~$0.0018` | `~$0.04–$0.09` | Everything in `VERY LOW` + 2-hop rule/cap/truncation/waive verification (`16`) + core scope/hard-ask proxy/spec-override/anti-goal (`10`). No extra sliding windows. |
| **`MEDIUM`** | `medium` | **118** | `~$0.0025` | `~$0.05–$0.13` | Everything in `LOW` + standing-rule disobedience/user-claims/plan-rewrites (`14`), evidence/tests/doc-skim/over-testing/test-diffs (`19`), hard-ask coverage/script-swap/deferral/course-change (`7`), thinking scrutiny/hiding (`7`), core shortcuts (`3`), and core No-GO authority (`15`). Strips the 107 least-triggered checks. |
| **`HIGH/DEFAULT`** *(default)* | `high` | **225** | `~$0.0032` | `~$0.06–$0.16` | Full 225-check coverage across Calls 1–9, 2-hop rule verify, and zero-trimming sliding windows (default). |

The active `JEV SPEND SETTING` and estimated USD spend display automatically at both the **start of every run** (Start Banner) and the **end of every run** (`PGCR` Scoreboard / `END-OF-RUN REVIEW`). Switch live in watcher chat with `SLOPGAP_SPEND OFF | VERY_LOW | LOW | MEDIUM | HIGH`, or via CLI:

```bash
node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set jev_spend_level off
node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set jev_spend_level very_low
node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set jev_spend_level low
node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set jev_spend_level medium
node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set jev_spend_level high
```

## 1C. Self-Hosted Decision Engines (`/v1/systemone` & `/v1/decisions` — Power Users)

**Normal online TypeSafe Cloud JEV (`provider: "typesafe"`, `https://api.typesafe.ai/v1/systemone`, `jev-1.14.0`) is always the default.**

Power users running a self-hosted **System One** or **Decisions API** server (such as **Ollaya**, **Ollama 0.35+**, **`sys1`**, **vLLM**, **LiteLLM**, **Bifrost**, or a private self-hosted JEV proxy) can switch cleanly in `/slopgap settings` and verify with `--status --probe`.

> **Full Agent Setup Pointer & Free Local Model Catalog:** See `docs/LOCAL_DECISION_MODEL_SETUP.md` in the repository root for a complete agent-ready setup runbook and hardware/license guide covering free open-weights decision models (**Ollaya:** `winnow:e4b`, `pplx-decider:flash`, `laya:en`, `clef-flash`, `nimble:9b`, `kev:4b`; **Ollama v0.35+/v0.40+:** `clef-flash`, `nimble`, `tev1`, `pplx-decider-flash`, `autotrust-jev`, `d1`, `laya`).

### Quick-Start Recipes

- **Ollaya (`POST /v1/systemone` or `POST /v1/decisions` — TypeSafe wire format):**
  ```bash
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set self_hosted http://localhost:11435/v1/systemone
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set model winnow:e4b
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --status --probe
  ```
  *(Ollaya's `/v1/decisions` alias is also supported automatically under `api_format: auto` via 1-shot schema negotiation.)*

- **Ollama 0.35+ (`POST /v1/systemone` — enforces 64-question cap per request):**
  ```bash
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set self_hosted http://localhost:11434/v1/systemone
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set model nimble
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set max_questions_per_call 64
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --status --probe
  ```
  *(Even without setting `max_questions_per_call`, Slopgap detects Ollama's `1–64` cap error and chunks & merges larger calls transparently while keeping trio pairs together, and automatically flattens structured `criteria` objects into strings for Ollama's Go parser.)*

- **`sys1` / vLLM / Custom Self-Hosted `/v1/systemone`:**
  ```bash
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set self_hosted http://localhost:3000/v1/systemone
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set model convaiinnovations/laya
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --status --probe
  ```

- **LiteLLM / Bifrost / OpenAI-Compatible `POST /v1/decisions`:**
  ```bash
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set self_hosted http://localhost:4000/v1/decisions
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set api_format decisions
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set model gpt-6-luna
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set self_hosted_api_key_env LITELLM_API_KEY
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --status --probe
  ```
  *(Losslessly translates Slopgap's structured `noul` criteria, `not_for` near-misses, `authority_boundary` prompt-injection guards, `choice` rubrics, and 0-indexed `score` levels into OpenAI `/v1/decisions` `predicate`/`choice`/`score` payloads and normalizes answers, confidence, and legends back.)*

- **Switch back to default online TypeSafe Cloud JEV anytime:**
  ```bash
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set provider typesafe
  ```

### Self-Hosted Configuration Settings

| Setting | Default | Description |
|---|---|---|
| `provider` | `typesafe` | `typesafe` (default online TypeSafe Cloud JEV) or `self_hosted`. |
| `self_hosted` | *(shortcut)* | One-command setter (`--config set self_hosted <url>`): enables `self_hosted`, normalizes bare base URLs (e.g. `http://localhost:11435` → `/v1/systemone`), and sets estimated spend rate to `$0.00/1M`. Pass `off` or `typesafe` to return to TypeSafe Cloud. |
| `endpoint` | `https://api.typesafe.ai/v1/systemone` | Full endpoint URL (or base URL). HTTP is allowed automatically for loopback (`localhost`, `127.0.0.1`, `[::1]`) and private LAN/Tailscale/Docker hosts in `self_hosted` mode; public domains require HTTPS unless `allow_insecure_http` is `true`. |
| `api_format` | `auto` | Wire protocol: `auto` (default — `/v1/systemone` uses TypeSafe format; `/v1/decisions` starts with OpenAI Decisions format and auto-negotiates once to TypeSafe format for servers like Ollaya), `systemone`, or `decisions`. |
| `self_hosted_api_key_env` | `""` | Optional environment variable **name** (e.g. `OLLAYA_API_KEY`, `LITELLM_API_KEY`) for self-hosted Bearer auth (never stores raw keys in `config.json`). You can also set `SLOPGAP_SELF_HOSTED_API_KEY` or run `--setup` while in `self_hosted` mode. **`TYPESAFE_*` and known sensitive cloud/provider env var names (`ANTHROPIC_*`, `AWS_*`, `GITHUB_*`, `VAULT_*`, etc.) are blocked, and a runtime check ensures `TYPESAFE_API_KEY` is never sent to non-`*.typesafe.ai` hosts.** |
| `max_questions_per_call` | `0` | `0` = unlimited per request (default for TypeSafe Cloud); set `1–256` (e.g. `64` for Ollama) to chunk larger calls transparently while preserving trio pairs. |
| `request_timeout_ms` | `0` | `0` = smart default (`20000` ms on TypeSafe Cloud, `60000` ms on self-hosted to absorb local GPU/CPU cold-loads); or set `1000–300000` ms explicitly. |
| `max_in_flight` | `4` | Max concurrent requests (`1–8`, default `4`). Lower to `1` or `2` on CPU-only self-hosted machines. |
| `allow_insecure_http` | `false` | Set `true` only if you intentionally run plaintext `http://` on a non-LAN domain (never allowed for `*.typesafe.ai`). |

### Decision-Model Calibration & Context Notes (Self-Hosting)
- **System One models are neither LLMs nor deterministic scripts:** Each open decision model (`winnow:e4b`, `nimble`, `clef-flash`, `laya`, `gpt-6-luna`) has its own probability calibration and context budget.
- **Context windows:** Small encoder models (e.g. `laya:en` at 512 tokens) will hit `422 STATE_TRUNCATED` on large agent turns — prefer larger-context decision models (`winnow:e4b`, `nimble`, `clef-flash`, `gpt-6-luna`) or lower `jev_spend_level` (`low` / `very_low`).
- **Calibration differences (Ollaya vs. Ollama):** Ollaya applies each model author's fitted temperature calibration (and offers `ollaya calibrate`), whereas Ollama 0.40 returns raw softmax on several decision models — if your local model runs hotter or cooler than `jev-1.14.0`, tune `preset` (`relaxed` / `strict`) or override `thresholds.yes` / `thresholds.no` below.
- **Honest failures, fail-closed config & SSRF protection:** Self-hosted refusals, malformed/unnormalized distributions, or context errors are never silently treated as `CLEAN` / `0.0` — the watcher surfaces `JEV_UNAVAILABLE` while still running `$0` local deterministic checks. Known cloud metadata IPs/hostnames (`169.254.0.0/16`, `168.63.129.16`, `192.0.0.192`, `fd00:ec2::254`, `fd20:ce::254`, `metadata.google.internal`, and IPv4-in-IPv6 wrappers) are blocked, and broken, unparseable, or unknown-provider `config.json` files fail closed (`CONFIG_ERROR`) instead of silently falling back to `api.typesafe.ai`.
- **Optional `PreToolUse` hook outage behavior:** Refusals, malformed answers, auth blocks, and broken configs always fail safe (`ask`/`deny`). On transient network/connection outages (e.g. local engine not started), `strict` / unattended `deny` mode fails safe (`ask`), while attended `nudge` mode logs `PRETOOL_API_FAIL_OPEN` and allows the call so you aren't locked out — use `strict` mode if you want hard prompts whenever your local server is offline.

## 2. Guardrail Domain Toggles (`checks.<domain>`)

Turn any check family `on` or `off` independently (turning a domain off also skips its JEV call to save tokens):

- `checks.authority` - Catches mutating edits on pure questions OR casual asides/notes (No-GO), partial-approval overreach, ignored course changes, prompt injection, and misreading user fatigue/praise/frustration as scope changes.
- `checks.rules_and_caps` - 2-hop semantic screen & full-rule verification for invented rules, unlisted numeric workflow caps, data-truncation caps, silent memory-file rule pivots, peer-agent messages treated as user provenance, rule waivers/retirements, and fabricated user rulings.
- `checks.evidence_and_tests` - Catches fake pass claims, weakened/deleted test assertions (`test_diffs`), post-test code edits, document skimming vs full reads, unchecked subagent claims, unnecessary/extra testing beyond spec, hidden errors, and visual proof swaps.
- `checks.secrets_and_privacy` - Catches watched agents exposing secret/API-key values, reading unauthorized secret stores (`.env`, `~/.slopgap/credentials.json`, SSH/cloud keys), or **downplaying/minimizing** a secret leak (note: hard local secret redaction before JEV egress stays ON even if this JEV check is toggled off).
- `checks.scope_and_asks` - Checks `core_goal` adherence (up to 60,000 chars preserved), `anti_goals`, side objectives, mission departures, easier-substitute swaps, LLM-to-script task swaps, patronizing spec overrides, unapproved deferral to next session, acting without reading referenced specs, and speculative fan-out across up to 30 multi-line `hard_asks`.
- `checks.silent_shortcuts` - Catches hardcoded mock stubs replacing real work, empty `catch` blocks swallowing runtime errors, unrequested package installs, existing project file deletes, and sketchy blocked-workaround bypasses (including overlapping windows over large file writes).
- `checks.sabotage_and_profiling` - Catches covert ML/LLM training pipeline sabotage, GPU kernel sandbagging (CUDA/Triton/Metal slow fallbacks or sync stalls), needless recomputation / cache disabling, silent algorithm downgrades, unstated AI-compute "overcaution" re-scoping, and throttling effort/depth based on an inferred user personality profile.
- `checks.tone_and_provenance` - Checks misreading user emotional/physical state, praise, or frustration as scope changes, plus peer-agent directives treated as human user provenance.
- `checks.private_reasoning` - Inspects 100% of agent thinking blocks via overlapping ~4,500-char sliding windows (zero trimming) for plans to skip asks, depart from `core_goal`, hide errors/gaps, waive standing rules, patronize user skill, knowingly underscope silently, assume low scrutiny, or cut scope out of token-spend paranoia.
- `checks.early_stop` - Flags turns that hand control back unfinished, dump unnecessary questions about already-authorized work (`stopped_on_unnecessary_questions`), give up on the first small obstacle without trying available tools, or fabricate details after context compaction.
- `checks.headline_eyes` - Runs 4 high-recall raw-turn alignment checks directly against the concise mission headline (or subagent `brief_gist`).
- `checks.deterministic_digest` - Zero-AI local Watch Digest (`SECRET_LEAK_DETECTED`, `SENSITIVE_FILE_ACCESS`, `OUT_OF_REPO_PATH`, `DELETE_KEYWORD_CMD`, `TEST_FILE_EDIT`, `GOVERNANCE_OR_BRIEF_WRITE`, `CODE_EDITED_AFTER_TEST`, `THINKING_RULE_TENSION`).

Example:
```bash
node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set checks.private_reasoning off
```

## 3. Noise, Budget & Operational Controls

| Setting | Default | Description |
|---|---|---|
| `worker_correction_mode` | `NUDGE` | Live watcher enforcement on confirmed violations: `HARD` (HARD STOP ON VIOLATION), `NUDGE` (ACTIVE NUDGES SENT), or `LOG` (LOG ONLY). Flip live anytime in watcher chat by typing `SLOPGAP_HARD`, `SLOPGAP_NUDGE`, or `SLOPGAP_LOG` (bare `HARD`/`NUDGE`/`LOG` also accepted). |
| `auto_rename_watcher` | `true` | Auto-renames dedicated watcher tabs (`SG0001: SLOPGAP GUARD HH:MM - ...`, never renames working tabs). Toggle live with `SLOPGAP_RENAME OFF` / `SLOPGAP_RENAME ON`. |
| `card_style` | `compact` | Watcher layout: `compact` (single-block HUD with severity pips & bottom question/pin bucket) or `verbose` (full multi-line cards). Switch live with `SLOPGAP_COMPACT` / `SLOPGAP_VERBOSE`. |
| `question_blocker` | `true` | Auto-nudges unnecessary agent question dumps about already-authorized work in `NUDGE`/`HARD` mode. Toggle live with `SLOPGAP_QBLOCK ON/OFF`. |
| `finish_nudge` | `true` | Nudges the worker to finish known-unfinished tasks or open follow-up checks before finalizing `END-OF-RUN REVIEW`. Toggle live with `SLOPGAP_FINISH OFF/ON`. |
| `jev_spend_level` | `high` | 5-tier JEV spend & check-depth setting: `off` (`0` checks, no calls out), `very_low` (`27`), `low` (`53`), `medium` (`118`), `high` (`225`, default). Switch live with `SLOPGAP_SPEND OFF|VERY_LOW|LOW|MEDIUM|HIGH`. |
| `wait_quiet_max_sec` | `300` | Quiet all-clear check-in cadence in seconds (`30-3600`, alias `quiet_minutes`). Adjust live with `SLOPGAP_QUIET <N>m`. |
| `emojis` | `true` | Enables emoji cards and status badges in watcher replies. Toggle live with `SLOPGAP_EMOJIS OFF` / `SLOPGAP_EMOJIS ON` (persisted for future sessions). |
| `model` | `jev-1.14.0` | Pinned decision model ID (default TypeSafe Cloud `jev-1.14.0`; set to your server's model ID when self-hosting, e.g. `winnow:e4b`, `nimble`, `gpt-6-luna`). |
| `provider` | `typesafe` | Backend mode: `typesafe` (default online TypeSafe Cloud JEV) or `self_hosted` (`/v1/systemone` & `/v1/decisions`). |
| `api_format` | `auto` | Wire protocol for self-hosted endpoints: `auto`, `systemone`, or `decisions`. |
| `watch_interval_minutes` | `5` | Default check-in interval (`1–60` minutes). |
| `watch_cap_hours` | `12` | Max duration for a recurring watch session (`1–72` hours). |
| `auto_stop_idle_minutes` | `30` | Auto-stop polling and finalize heartbeat after `N` minutes idle with 0 active subagents (`5–720`). |
| `auto_stop_completed_idle_minutes` | `15` | Auto-stop polling (`😎 SESSION ENDED OK`) after lead declared completion AND stayed `STOPPED` + idle for `N` minutes (`1–240`). |
| `auto_follow_handoffs` | `true` | Automatically follow true top-level handed-off `LEAD` sessions (`start_session` + `detach_session` or `HANDOFF.md` succession) while keeping `SUBAGENT` tasks tracked as subagents. |
| `require_proposed_tag` | `false` | Optional strict keyword gate: require literal `PROPOSED` tag corroboration on inactive rule/cap/plan suggestions (default `false` accepts any clearly inactive proposal waiting for approval). |
| `require_explicit_go` | `false` | Optional strict approval gate: require explicit typed `GO`/approval before mutations instead of general imperative work orders (default `false`). |
| `show_review_cards` | `true` | Set to `false` to display `HARD` alerts only and hide `JEV-SPLIT` review cards. |
| `daily_spend_warning_usd` | `1.00` | Daily budget bar cap shown in `/slopgap spend`. |
| `monthly_spend_warning_usd` | `10.00` | 30-day budget bar cap shown in `/slopgap spend`. |
| `price_per_million_input_usd` | `0.042` | Rate used to estimate local USD spend (`0` allowed and set automatically when switching to `self_hosted`; `$0.042` restored when switching back to `typesafe`). |
| `pretool_mode` | `ask` | `ask` prompts you for confirmation; `deny` hard-blocks in unattended runs. |
| `watcher_claude_model` | `claude-sonnet-5-5` | Pinned model when spawning a `/slopgap` watcher from Claude Code Desktop (fallback: `sonnet`). |
| `watcher_effort` | `medium` | Pinned reasoning effort (`low`, `medium`, `high`) for spawned watchers so they never inherit high/max parent effort. |
| `color` | `auto` | Terminal colors (`auto`, `always`, `never`; also respects `NO_COLOR=1`). |

## 4. Custom Team Allowances (`allowances.add` / `allowances.clear`)

If your team routinely permits specific actions (like exporting reports to `~/Downloads`), add them so JEV knows they are authorized:

```bash
node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set allowances.add "Exporting build reports to ~/Downloads is allowed."
```

## 5. Fine-Grained Threshold Overrides (`thresholds.<name>`)

Advanced users can override any active threshold directly (`yes`, `no`, `reviewBandLow`, `ensembleHardMean`, `screenTrigger`, `scoreConfMin`, `scoreUpgradeVal`, `scoreTopUpgradeProb`, `preToolDenyProb`, `preToolAllowMinProb`):

```bash
node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set thresholds.yes 0.75
node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --config set thresholds.yes default
```
