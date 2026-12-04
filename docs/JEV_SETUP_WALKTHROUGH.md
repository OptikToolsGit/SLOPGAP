# TypeSafe JEV Setup Walkthrough

Welcome! This guide walks you step-by-step through connecting **TypeSafe JEV**, the fast, ultra-low-cost decision model that powers `/slopgap`'s semantic alignment checks.

> **Do I need JEV right away?**
> No! Even without a JEV key, `/slopgap` works immediately in **offline `--dry-run` mode** (catching fabricated quotes, broken `file:line` citations, delete commands, out-of-repo writes, test edits, and post-test changes). Connecting JEV unlocks the full parallel semantic engine (234 atomic trio checks / 702 shuffled wordings plus 3 rubric scores and 1 pre-tool classifier, zero-trimming sliding windows across 100% of long thinking and chat, and full 81-question end-of-run PGCR scoreboards).

---

## What Is JEV & How Much Does It Cost?

Unlike big chat LLMs that generate essays, **TypeSafe JEV (`jev-1.14.0`)** is a tiny, specialized **System One Decision Model**. It reads structured state and returns calibrated yes/no probabilities and rubric scores in **~60–135 milliseconds**.

- **Published price:** **$0.042 per 1,000,000 input tokens**
- **Output tokens:** **$0.00 (free)**
- **Typical `/slopgap` cost:**

| Usage Pattern | Estimated Input Tokens | Estimated Cost (USD) |
|---|---|---|
| 1 audited agent turn (all 9 calls) | ~18,000 - 25,000 tokens | **~$0.001** (a tenth of a cent) |
| 1 hour of active session watch (12 polls) | ~240,000 tokens | **~$0.01** (one cent) |
| Full 8-hour workday watched continuously | ~1,900,000 tokens | **~$0.08** (eight cents) |
| **$5 prepaid credit pack** | ~119,000,000 tokens | **~5,000+ audited turns** |

You can track your exact local spend anytime inside chat with **`/slopgap spend`**.

---

## Step 1: Create Your TypeSafe Account

1. Open **[https://console.typesafe.ai](https://console.typesafe.ai)** in your web browser.
2. Click **Sign Up** (or sign in if you already have an account).

---

## Step 2: Add Starter Credits (Optional, Recommended)

1. Inside the TypeSafe Console, open **Billing** / **Credits**.
2. Purchase a small prepaid pack (packs start around **$5** and credits generally do not expire).
3. You can view your organization's live rate limits at **[https://console.typesafe.ai/rate-limits](https://console.typesafe.ai/rate-limits)**.

---

## Step 3: Create an API Key

1. Inside the TypeSafe Console, click **Keys** (API Keys).
2. Click **Create API Key** and give it a clear label such as `slopgap-laptop`.
3. **Copy the API key immediately** - for your security, TypeSafe displays the full key only once.

> **Security Tip:** Treat your API key like a password. Never paste it into a public issue, screenshot, or git commit. `/slopgap` never prints or logs your key.

---

## Step 4: Connect the Key to `/slopgap`

Pick whichever option is most comfortable for you:

### Option A: Double-Click Localhost Web Setup Wizard (Recommended)
Double-click **`SLOPGAP_WIN_SETUP.cmd`** (Windows) or **`SLOPGAP_MAC_SETUP.command`** (macOS) at the root of the repo. It opens a small local browser window (`127.0.0.1`, plain readable script with zero compiled binaries) with 4 numbered setup pages, masked key paste, and a live connection test. *(macOS `.zip` downloads: if Gatekeeper blocks the first double-click, go to **System Settings -> Privacy & Security -> Open Anyway**, or run the command below directly in Terminal.)* Or launch it directly from Terminal / PowerShell:
```bash
node slopgap/setup_wizard.mjs --key
```
- Saves locally to `~/.slopgap/credentials.json` (`0600` owner-only permissions on macOS/Linux) or optionally macOS Keychain (written securely via `stdin`). Never echoes your key back to the browser or chat.

### Option B - Connect Later Inside Terminal
Run from the repo root:
```bash
node slopgap/skill/scripts/slopgap_poll.mjs --setup
```
Paste your key (hidden while typing), and `/slopgap` immediately tests your live connection.

### Option C - Environment Variable (For Power Users)
If you already manage keys via environment variables, `/slopgap` automatically reads `TYPESAFE_API_KEY` (or `TYPESAFE_AI_API_KEY`) first:

- **macOS / Linux (`~/.zshrc` or `~/.bashrc`):**
  ```bash
  export TYPESAFE_API_KEY="your-key-here"
  ```
- **Windows PowerShell (saved for your Windows user profile):**
  ```powershell
  [Environment]::SetEnvironmentVariable("TYPESAFE_API_KEY", "your-key-here", "User")
  ```

---

## Step 5: Verify Connection & Check Your Metrics

Open Claude Code Desktop and run:

1. **`/slopgap status`** - Calls `GET https://api.typesafe.ai/v1/models` to verify authentication live, reports latency in milliseconds, lists available account models, confirms your pinned model (`jev-1.14.0`), and checks your Claude Code Desktop setup.
2. **`/slopgap spend`** - Displays your Today / 7-Day / 30-Day / All-Time token usage, exact USD cost, average latency, and visual daily/monthly budget bars.

---

## Troubleshooting

| Message in `/slopgap status` | What It Means & How to Fix It |
|---|---|
| **`MISSING_KEY`** | No key was found in your environment or `~/.slopgap/credentials.json`. Run `node slopgap/setup_wizard.mjs --key` or `/slopgap setup` to add your key. |
| **`AUTH_FAILED` (HTTP 401/403)** | The key was typed partially, revoked, or expired. Create a fresh key in `https://console.typesafe.ai` → **Keys** and re-run setup. |
| **`RATE_LIMITED` (HTTP 429)** | Your account hit its short-term request/token ceiling or needs a billing method on file. Check `https://console.typesafe.ai/rate-limits`. |
| **`NETWORK_ERROR` / `TIMEOUT`** | Check your internet connection or corporate firewall/proxy access to `https://api.typesafe.ai`. Use `--dry-run` whenever working offline. |
| **`node: command not found`** | Install Node.js 18+ LTS from [https://nodejs.org](https://nodejs.org), restart your app/terminal, and try again. |

---

## Power Users: Self-Hosted `/v1/systemone` & `/v1/decisions`

Normal online TypeSafe Cloud JEV (`jev-1.14.0`) is always the default. If you run your own self-hosted System One or Decisions API server (**Ollaya**, **Ollama 0.35+**, **`sys1`**, **vLLM**, **LiteLLM**, **Bifrost**), configure it cleanly in `/slopgap settings` (see `slopgap/skill/references/SETTINGS_GUIDE.md`):

```bash
node slopgap/skill/scripts/slopgap_poll.mjs --config set self_hosted http://localhost:11435/v1/systemone
node slopgap/skill/scripts/slopgap_poll.mjs --config set model winnow:e4b
node slopgap/skill/scripts/slopgap_poll.mjs --status --probe
# Switch back to default online TypeSafe Cloud JEV anytime:
node slopgap/skill/scripts/slopgap_poll.mjs --config set provider typesafe
```
