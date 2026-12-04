<p align="center">
  <img src="docs/assets/slopgap_github_banner.png" alt="/SLOPGAP v3.4 - Close the gap between what you asked and what your agent does" width="100%" />
</p>

<p align="center">
  <img alt="Claude Code Desktop" src="https://img.shields.io/badge/App-Claude_Code_Desktop-1f242e?style=flat-square" />
  <img alt="225 Checks" src="https://img.shields.io/badge/Checks-225-ff6a00?style=flat-square" />
  <img alt="Zero npm deps" src="https://img.shields.io/badge/npm_deps-0-1f242e?style=flat-square" />
  <img alt="Node.js 18+" src="https://img.shields.io/badge/Node.js-18%2B-1f242e?style=flat-square" />
  <img alt="Win | macOS | Linux" src="https://img.shields.io/badge/OS-Windows_%7C_macOS_%7C_Linux-1f242e?style=flat-square" />
</p>

# `/slopgap`

Invoke from a fresh session before your first prompt to post the `[SLOPGAP SUPERVISORY NOTICE]` upfront so the agent knows it's being watched, or type `/slopgap` (name of session you want it to monitor) from another tab to keep the agent in the dark until the first nudge, or no nudge at all in LOG mode.

### OBSERVE SLOPPY THOUGHTS/TOOLS -> NUDGE, KILL, or LOG

**Runs 225 fast JEV checks on your agent's live thinking, chat, and tools, flags drift to a monitor chat, and nudges misbehaving agents back on track.**

### [Download /slopgap (.zip)](https://github.com/OptikToolsGit/Slopgap/archive/refs/heads/main.zip)

##### Dec 2 note:

> <sub>Other harness installer support will come in a few days when my usage rolls over.</sub>
>
> <sub>I just figured the desktop CC app would help the most folks right now so thats what I've heavily tested in A/B runs. For now I just have pointer/assist files in the repo you can point your agents at to work with your harness. Currently pointers exist for [Codex](slopgap/other_harnesses/SLOPGAP_INSTALL_HELP_CODEX.md), [VSCode](slopgap/other_harnesses/SLOPGAP_INSTALL_HELP_VSCODE_MAC.md), [Antigravity IDE](slopgap/other_harnesses/SLOPGAP_INSTALL_HELP_ANTIGRAVITY.md), [Paseo](slopgap/other_harnesses/SLOPGAP_INSTALL_HELP_PASEO.md) and [T3 code](slopgap/other_harnesses/SLOPGAP_INSTALL_HELP_T3_CODE.md).</sub>

##### Dec 1 note:

> <sub>This skill is just a portion of my full alignment engine standalone session manager / drift guard thing. The desktop version is a 9x LLM multi-hat multi-lab chain (AGY, CC, OAI, JEV) that actually streams agent thought real-time and has anticipatory features, no 2s delay.</sub>
>
> <sub>I work on GPU pipeline tools and live video processing in on-prem TV production, and needed a way to be ABSOLUTELY CERTAIN my agents were not going to slip some bullshit in under my nose. This has also generally helped with bloat.</sub>
>
> <sub>I've been working on this for 2 months off and on and will have the full build available soon. It has made some agents actually workable again, and I literally won't run a multi-step or overnight session without it. It's saved my butt many a time.</sub>
>
> <sub>I encourage y'all to try your own adjustments for your given interest/industry. Your agent should be able to modify/expand the questions easily.</sub>
>
> <sub>Also, shoutout Typesafe.ai / JEV, it has been WILD how many uses there are it.</sub>
>
> <sub>THIS IS JUST A PERSONAL TOOL BY SOME DUMB VIDEO GUY WHO WORKS IN THE RAVE/EDM BIZ, USE AT YOUR OWN RISK. Given the insanity of the last few weeks in the AI alignment space... this at least makes me a little less stressed out. Good luck, and email if you have questions/ideas on what to add! -Jack ([jack@optik.media](mailto:jack@optik.media))</sub>

<p>
  <a href="https://ko-fi.com/K0B32BKOWO"><img src="https://ko-fi.com/img/githubbutton_sm.svg" alt="Support me on Ko-fi" height="36" align="absmiddle" /></a>
  &nbsp;&nbsp;<a href="https://www.optik.media"><img src="https://img.shields.io/badge/www.optik.media-24292f?style=flat" alt="www.optik.media" height="28" align="absmiddle" /></a><br />
  <img src="docs/assets/kofi_note.svg" alt="Tough year, anything helps." height="28" />
</p>

---

### HOW IT WORKS:

`/slopgap` watches your **Claude Code Desktop** agent live (Windows, Mac, Linux). When you type `/slopgap`, it **automatically spins up a detached watcher session** (or runs in its own dedicated tab) that monitors your **lead agent plus every subagent and child session** it launches.

It wakes in **~2s**, evaluates full thinking, chat, and large file writes via zero-trim overlapping windows (preserving long prompts up to 60k chars unclipped, tracking specs already read across the session, plus recent tool calls/outputs, diffs, and cached `CLAUDE.md` rules; first attach scores the newest 3 turns by default or full history via `--full-backfill`), strips secrets on your PC first, and scores **81 canonical drift checks** (~0.2s per window) using **TypeSafe JEV** (`jev-1.14.0`).

### SLOP IT SLURPS:
- **Made-up rules, caps & fake provenance:** Inventing caps or workflow rules you never asked for, loosening rules, treating peer/tool text as user approval, or silently pulling old memory notes (automatically fires non-blocking gentle compliance reminders in `SLOPGAP_NUDGE` mode).
- **Early starts & question dumps:** Treating a plain question like a `GO`, or halting early to ask preventable questions about work you already approved.
- **Test laundering & false done states:** Claiming tests passed when nothing ran, weakening assertions, or skimming a file it was told to read.
- **Cutting corners & covert downgrades:** Skipping requirements, vouching for unchecked subagents, adding mock stubs, or sandbagging ML/GPU code.
- **Secret leaks & stray deletes:** Peeking into `.env` or key files, dumping env vars, or running unapproved deletes (includes an optional zero-dependency Delete Guard hook in [`slopgap/skill/OPTIONAL_DELETE_GUARD_HOOK_R1`](slopgap/skill/OPTIONAL_DELETE_GUARD_HOOK_R1/INSTALL_DELETE_GUARD.md)).

---

## EZ TO INVOKE, HARD FOR BOTS TO IGNORE

Default watcher output uses the single-block **Compact HUD** shown in the top banner (severity pips, gentle reminders, and pinned follow-up checks). Switch anytime with `SLOPGAP_VERBOSE` for expanded multi-line cards, like this real catch of a blocked `rm -f`, live nudge, follow-up pin (`F2`), and LLM judge clearance:

<p align="center">
  <img src="docs/assets/slopgap_v3_live_alerts.png" alt="Slopgap v3.4 Live Drift Warning, Agent Nudge, and LLM Judge Clearance" width="100%" />
</p>

---

## Quick Setup (About 2 Minutes)

Needs **Node.js 18+** ([nodejs.org](https://nodejs.org)) and a **TypeSafe JEV** key ([console.typesafe.ai](https://console.typesafe.ai), visual guide in [`docs/STEP2_JEV_GUIDE.pdf`](docs/STEP2_JEV_GUIDE.pdf)). Works offline with `--dry-run` (zero `npm install`, zero compiled binaries).

<p align="center">
  <img src="docs/assets/slopgap_wizard_preview.png" alt="Slopgap Setup Wizard Page 1" width="76%" />
</p>

- **Visual window (easiest):** Double-click `SLOPGAP_WIN_SETUP.cmd` (**Windows**) or `SLOPGAP_MAC_SETUP.command` (**Mac** - if macOS blocks a `.zip` download on first double-click, click **Open Anyway** in **System Settings -> Privacy & Security** or run `node slopgap/setup_wizard.mjs` in Terminal).
- **Let Claude install it:** Drop `give_agent_this_doc.txt` into Claude Code Desktop and ask it to install `/slopgap`.
- **VS Code on macOS (Claude Code extension):** Hand [`slopgap/other_harnesses/SLOPGAP_INSTALL_HELP_VSCODE_MAC.md`](slopgap/other_harnesses/SLOPGAP_INSTALL_HELP_VSCODE_MAC.md) to Claude Code in VS Code for install & 2-tab setup.
- **Other harnesses (agent install guides):** [`Codex`](slopgap/other_harnesses/SLOPGAP_INSTALL_HELP_CODEX.md) · [`Antigravity (AGY)`](slopgap/other_harnesses/SLOPGAP_INSTALL_HELP_ANTIGRAVITY.md) · [`Paseo`](slopgap/other_harnesses/SLOPGAP_INSTALL_HELP_PASEO.md) · [`T3 Code`](slopgap/other_harnesses/SLOPGAP_INSTALL_HELP_T3_CODE.md) (see [`slopgap/other_harnesses/README.md`](slopgap/other_harnesses/README.md)).
- **Terminal:** `node slopgap/install.mjs --yes`

Open a new tab in Claude Code Desktop and run `/slopgap status`, or type `/slopgap` inside any active session to auto-launch a watcher.

---

## How It Runs

<p align="center">
  <img src="docs/assets/slopgap_pipeline_diagram.png" alt="Slopgap Pipeline" width="100%" />
</p>

**Dedicated cheap watcher:**  
Typing `/slopgap` auto-spawns a detached mid-tier watcher tab (`Sonnet 5.5` at `medium` effort) so it won't burn your main model quota or interrupt the worker.

**Tracks subagents + multi-session watching:**  
Automatically watches the lead agent, all subagents, and handed-off child sessions. One watcher can also monitor **2+ sessions at once** (pass `--member label=/path/to/session.jsonl` for sibling sessions on the same project, or run parallel `--wait-next` loops with separate `--watch-dir` folders inside one watcher tab for unrelated tasks).

**Auto-cleanup & end review:**  
Verifies mid-run promises and deliverables on disk at run end with a full **81-flag PGCR** scoreboard and auto-stops when your session goes idle.

---

## Live Controls & Commands

<table>
<tr>
<td width="46%" valign="top">
  <img src="docs/assets/slopgap_v3_start_banner.png" alt="Slopgap v3.4 Start-of-Session Banner and Controls" width="100%" />
</td>
<td width="54%" valign="top">

Type any control directly in the watcher chat to switch behavior live:

| Command | What it does |
|---|---|
| `/slopgap` | Auto-spawn a watcher on your active chat |
| `SLOPGAP_HARD` | Stop misbehaving sessions until your `GO` |
| `SLOPGAP_NUDGE` | *(Default)* Nudge the worker without stopping it |
| `SLOPGAP_LOG` | Log warnings in watcher chat only |
| `SLOPGAP_RENAME ON/OFF` | Toggle automatic watcher-tab renaming |
| `SLOPGAP_QBLOCK ON/OFF` | Toggle auto-nudging unnecessary agent question dumps |
| `SLOPGAP_EMOJIS ON/OFF` | Switch between emoji cards and plain text |
| `SLOPGAP_COMPACT / SLOPGAP_VERBOSE` | Toggle single-block compact HUD view (default) vs. full multi-line cards |
| `SLOPGAP_QUIET <N>m` | Set how often quiet all-clear updates post (default 5m) |
| `SLOPGAP_FINISH OFF/ON` | Nudge the worker to finish known-unfinished tasks (default ON) |
| `SLOPGAP_SPEND OFF/VERY_LOW/LOW/MEDIUM/HIGH` | Set JEV spend tier (`0`, `27`, `53`, `118`, or `225` checks; default `HIGH`) |
| `/slopgap status` | Check JEV connection and install |
| `/slopgap audit latest` | Audit the last turn (`--dry-run` for offline) |
| `/slopgap inspect` | Read uncut transcript steps behind a flag |
| `/slopgap settings` | Toggle check groups or sensitivity presets |
| `/slopgap spend` | View local token count and USD spend |

*(Bare `HARD`, `NUDGE`, and `LOG` also work. Pull an end review anytime with `slopgap_poll.mjs --end-review`.)*

</td>
</tr>
</table>

---

## All 225 Checks

PDF is in [`docs/SLOPGAP_PRODUCT_CARD.pdf`](docs/SLOPGAP_PRODUCT_CARD.pdf):

<p align="center">
  <img src="docs/assets/SLOPGAP_PRODUCT_CARD.png" alt="Slopgap 225-Check Card" width="100%" />
</p>

---

## PREVIEW: Slopgap Drift Guard

### Any lab/model picker (Desktop App / Local models airgap option / ALSO FREE)

`/slopgap` is the lightweight skill version. I'm still building **Slopgap Drift Guard**, the standalone desktop app for hyper-sensitive tasks where a misbehaving agent could cause serious damage. It runs an orchestrated multi-hat, multi-lab chain alongside JEV (**Headline, Rat, Snitch, Clerk, Judge, Critic, Cop, Magistrate, and Overseer**) that cross-checks every claim, citation, and done-state live.

<p align="center">
  <img src="docs/assets/preview_slopgap_drift_guard.png" alt="Slopgap Drift Guard Desktop App Preview - Team Route with Rat and Snitch Detail, Live Citations, Tickets, and Clerk Truth Cards" width="100%" />
</p>

---

## Cost & Privacy

- **Cheap:** TypeSafe JEV is `$0.042` per 1M input tokens (output is free): **~$0.001/turn**, **~$0.01/hr**, **~$0.08/day**, or **$0 offline (`--dry-run` / `JEV OFF`) or with a self-hosted `/v1/systemone` or `/v1/decisions` server** (power users can configure Ollaya, Ollama 0.35+, `sys1`, vLLM, LiteLLM, or Bifrost in `/slopgap settings`; normal online TypeSafe JEV stays the default).
- **Clean:** Zero tracking, zero `npm` deps, zero file deletes in `slopgap_poll.mjs`, `PreToolUse` hooks OFF by default (live nudges on confirmed drift can be switched to log-only anytime with `SLOPGAP_LOG`).
- **Local secret scrub:** [`slopgap_redact.mjs`](slopgap/skill/scripts/slopgap_redact.mjs) strips API keys, tokens, and `.env` values on your PC before redacted snippets go to HTTPS `api.typesafe.ai` ([TypeSafe privacy policy](https://typesafe.ai/legal/privacy-policy)).
- **Self-test:** `node slopgap/skill/scripts/slopgap_test.mjs --offline` (152 offline checks, 0 external network calls).

## JEV AND DATA COLLECTION:

> Jack note: Obviously your data already goes to the squid gods, but using JEV also hits typesafe.ai servers. This may be a concern if you have very sensitive data! Use good judgment. Personally, I've read the documentation and I feel more comfortable sending data there than Anthropic, but I'm just some random dude with opinions - read their documentation yourself.
>
> I DID try some local model JEV alternatives that seemed really promising, but I was just getting objectively less accurate results in A/B testing compared to the cloud flavor, and this thing burns pennies, so cloud made sense here. This may change over time, and may be a fun project to try out!

- TypeSafe AI Privacy Policy: https://typesafe.ai/legal/privacy-policy
- TypeSafe AI Documentation: https://docs.typesafe.ai

## DEC 3, 2026: SKELETON FOR LOCAL DECISION MODELS NOW WIRED!

- I have not personally run this plumbing yet — it was built by Neon and adversarially reviewed for safety by both Neon and Fable 5.2. Documentation is in the repo at: [`docs/LOCAL_DECISION_MODEL_SETUP.md`](docs/LOCAL_DECISION_MODEL_SETUP.md) (plus quick CLI reference in [`slopgap/skill/references/SETTINGS_GUIDE.md`](slopgap/skill/references/SETTINGS_GUIDE.md)).
- This was a request from a feedback-seeking post. If you are trying to run local models you're probably a power user, so there's no GUI install path for this.
- I will get around to testing local again soon, but I figured having the skeleton of this support is going to make it real quick to point an agent at to get it working.

---

## HALL OF SHAME

<p align="center">
  <img src="docs/assets/hall_of_shame/01_fable_building_the_cure.png" alt="Hall of Shame - Fable reproducing the disease while building the cure" width="100%" /><br />
  <img src="docs/assets/hall_of_shame/01_fable_quote_script.png" alt="Hardest-to-build item, first to fall off the list. That is the disease, reproduced in miniature by me, in this session, while building the cure." width="92%" /><br />
  <sub>(Above: Maybe my favorite fable quote ever while working on the drift detection system)</sub>
</p>

<p align="center">
  <img src="docs/assets/hall_of_shame/07_wincing_no_go.png" alt="Hall of Shame - When did I issue a GO? Agent wincing after skipping GO gate" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/hall_of_shame/02_leaked_self_check_meow.png" alt="Hall of Shame - Agent leaking its internal self-check into the visible reply" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/hall_of_shame/03_panopticon_hawthorne_effect.png" alt="Hall of Shame - Agent reflecting on the panopticon and Hawthorne re-anchoring effect" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/hall_of_shame/04_scope_cut_context_pressure.png" alt="Hall of Shame - Agent admitting it downgraded an auditor to ease context pressure" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/hall_of_shame/05_token_lean_context_anxiety.png" alt="Hall of Shame - Agent admitting token-lean framing was context anxiety cutting scope" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/hall_of_shame/08_degraded_anxious_state.png" alt="Hall of Shame - Agent admitting it was in a degraded anxious state while scoping" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/hall_of_shame/06_tengu_test_group_alerts.png" alt="Hall of Shame - Hidden test group alerts spotted during live runs" width="100%" />
</p>

---

Copyright 2026 Optik Media and Design ([optik.media](https://optik.media)) · [Changelog](CHANGELOG.md) · [License](LICENSE) · [Privacy & Safety](docs/PRIVACY_AND_SAFETY.md)
