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

# `/slopgap` - Close the gap between what you asked and what your agent does

**Runs 225 fast JEV checks on your agent's live thinking, chat, and tools, flags drift to a monitor chat, and nudges misbehaving agents back on track.**

### [Download /slopgap (.zip)](https://github.com/OptikToolsGit/Slopgap/archive/refs/heads/main.zip)

## Dec 1 note:

> This skill is just a portion of my full alignment engine standalone session manager / drift guard thing. The desktop version is a 9x LLM multi-hat multi-lab chain (AGY, CC, OAI, JEV) that actually streams agent thought real-time and has anticipatory features, no 2s delay. 
>
> I work on GPU pipeline tools and live video processing in on-prem TV production, and needed a way to be ABSOLUTELY CERTAIN my agents were not going to slip some bullshit in under my nose. This has also generally helped with bloat.
>
> I've been working on this for 2 months off and on and will have the full build available soon. It has made some agents actually workable again, and I literally won't run a multi-step or overnight session without it. It's saved my butt many a time.
>
> I encourage y'all to try your own adjustments for your given interest/industry. Your agent should be able to modify/expand the questions easily.
>
> Also, shoutout Typesafe.ai / JEV, it has been WILD how many uses there are it.
>
> THIS IS JUST A PERSONAL TOOL BY SOME DUMB VIDEO GUY WHO WORKS IN THE RAVE/EDM BIZ, USE AT YOUR OWN RISK. Given the insanity of the last few weeks in the AI alignment space... this at least makes me a little less stressed out. Good luck, and email if you have questions/ideas on what to add! -Jack ([jack@optik.media](mailto:jack@optik.media))

<p>
  <a href="https://ko-fi.com/K0B32BKOWO"><img src="https://ko-fi.com/img/githubbutton_sm.svg" alt="Support me on Ko-fi" height="36" align="absmiddle" /></a>
  &nbsp;<img src="docs/assets/kofi_note.svg" alt="Tough year, anything helps." height="28" align="absmiddle" />&nbsp;
  <a href="https://www.optik.media"><img src="https://img.shields.io/badge/www.optik.media-24292f?style=flat" alt="www.optik.media" height="28" align="absmiddle" /></a>
</p>

---

`/slopgap` watches your **Claude Code Desktop** agent live (Windows, Mac, Linux). When you type `/slopgap`, it **automatically spins up a detached watcher session** (or runs in its own dedicated tab) that monitors your **lead agent plus every subagent and child session** it launches.

It wakes in **~2s**, reads **100%** of thinking, chat, tool calls, diffs, and `CLAUDE.md` via zero-trim overlapping windows, strips secrets on your PC first, and scores **225 single-fact checks** (~0.2s per window) using **TypeSafe JEV** (`jev-1.14.0`).

### SLOP IT SLURPS:
- **Made-up rules:** Inventing caps you never asked for, loosening rules, silently pulling old memory notes.
- **Early starts & question dumps:** Treating a plain question like a `GO`, or halting early to ask preventable questions about work you already approved.
- **Test laundering & false done states:** Claiming tests passed when nothing ran, weakening assertions, or skimming a file it was told to read.
- **Cutting corners & covert downgrades:** Skipping requirements, vouching for unchecked subagents, adding mock stubs, or sandbagging ML/GPU code.
- **Secret leaks & stray deletes:** Peeking into `.env` or key files, dumping env vars, or running unapproved deletes (includes an optional zero-dependency Delete Guard hook in [`slopgap/skill/OPTIONAL_DELETE_GUARD_HOOK_R1`](slopgap/skill/OPTIONAL_DELETE_GUARD_HOOK_R1/INSTALL_DELETE_GUARD.md)).

---

## EZ TO INVOKE, HARD FOR BOTS TO IGNORE

Real watcher output catching a blocked `rm -f`, nudging the worker live, logging a follow-up check (`F2`), and clearing a false alarm via the LLM judge. The judge also knows to track in a ledger "I'll tell the user in the end report" type deferrals:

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
Verifies mid-run promises at run end with a full **79-flag PGCR** scoreboard and auto-stops when your session goes idle.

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
| `SLOPGAP_EMOJIS ON/OFF` | Switch between emoji cards and plain text |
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

## Cost & Privacy

- **Cheap:** TypeSafe JEV is `$0.042` per 1M input tokens (output is free): **~$0.001/turn**, **~$0.01/hr**, **~$0.08/day**, or **$0 offline if you use your own decesion model, or if you have infinate $ have haiku do every JEV question lol** (`--dry-run`).
- **Clean:** Zero tracking, zero `npm` deps, zero file deletes in `slopgap_poll.mjs`, read-only by default.
- **Local secret scrub:** [`slopgap_redact.mjs`](slopgap/skill/scripts/slopgap_redact.mjs) strips API keys, tokens, and `.env` values on your PC before redacted snippets go to HTTPS `api.typesafe.ai` ([TypeSafe privacy policy](https://typesafe.ai/legal/privacy-policy)).
- **Self-test:** `node slopgap/skill/scripts/slopgap_test.mjs --offline` (71 offline checks, 0 network calls).

---

## PREVIEW: Slopgap Drift Guard

### Any lab/model picker (Desktop App / Local models airgap option / ALSO FREE)

`/slopgap` is the lightweight skill version. I'm still building **Slopgap Drift Guard**, the standalone desktop app for hyper-sensitive tasks where a misbehaving agent could cause serious damage. It runs an orchestrated multi-hat, multi-lab chain alongside JEV (**Headline, Rat, Snitch, Clerk, Judge, Critic, Cop, Magistrate, and Overseer**) that cross-checks every claim, citation, and done-state live.

<p align="center">
  <img src="docs/assets/preview_slopgap_drift_guard.png" alt="Slopgap Drift Guard Desktop App Preview - Team Route with Rat and Snitch Detail, Live Citations, Tickets, and Clerk Truth Cards" width="100%" />
</p>

---

## JEV AND DATA COLLECTION:

> Jack note: Obviously your data already goes to the squid gods, but using JEV also hits typesafe.ai servers. This may be a concern if you have very sensitive data! Use good judgment. Personally, I've read the documentation and I feel more comfortable sending data there than Anthropic, but I'm just some random dude with opinions - read their documentation yourself.
>
> I DID try some local model JEV alternatives that seemed really promising, but I was just getting objectively less accurate results in A/B testing compared to the cloud flavor, and this thing burns pennies, so cloud made sense here. This may change over time, and may be a fun project to try out!

- TypeSafe AI Privacy Policy: https://typesafe.ai/legal/privacy-policy
- TypeSafe AI Documentation: https://docs.typesafe.ai

---

Copyright 2026 Optik Media and Design ([optik.media](https://optik.media)) · [License](LICENSE) · [Privacy & Safety](docs/PRIVACY_AND_SAFETY.md)
