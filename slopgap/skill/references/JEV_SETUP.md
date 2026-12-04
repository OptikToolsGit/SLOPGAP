# TypeSafe JEV Setup Walkthrough (For Non-Coders)

`/slopgap` uses **TypeSafe JEV** (`jev-1.14.0`), a fast decision model built to answer focused yes/no and rubric questions in ~60-135 ms. It is tiny and inexpensive: **$0.042 per 1 million input tokens**, and **output tokens are free** (~$0.001 per audited agent turn across all 225 checks; a $5 prepaid pack lasts thousands of turns).

Follow these 5 simple steps:

## Step 1: Create Your TypeSafe Account
1. Open **[https://console.typesafe.ai](https://console.typesafe.ai)** in your browser.
2. Sign up or log in to the TypeSafe Developer Console.

## Step 2: Add Prepaid Credits (Optional Starter Pack)
1. In the console sidebar, open **Billing** (or **Credits**).
2. Add a small prepaid credit pack (packs start around **$5** and credits generally do not expire).
3. You can check your account's rate limits anytime at [https://console.typesafe.ai/rate-limits](https://console.typesafe.ai/rate-limits).

## Step 3: Create an API Key
1. In the console sidebar, open **Keys** (API Keys).
2. Click **Create API Key** and name it something memorable like `slopgap-local`.
3. **Copy the key immediately** - TypeSafe only shows the full secret once.
   - Never paste your API key into a public chat, screenshot, or git repository.

## Step 4: Connect Your Key to `/slopgap`

Choose whichever method feels easiest:

- **Option A: Double-Click Localhost Web Setup Wizard (Recommended):**
  - Double-click `SLOPGAP_WIN_SETUP.cmd` (Windows) or `SLOPGAP_MAC_SETUP.command` (macOS) at the root of the repo, or open `docs/STEP2_JEV_GUIDE.pdf`.
  - Or launch the compact localhost Web Setup Wizard directly (`127.0.0.1`, token-protected, 4 numbered pages, masked paste, live test):
    ```bash
    node "<SLOPGAP_SCRIPTS>/slopgap_wizard.mjs" --key
    ```
    *(Or from the downloaded repo root: `node slopgap/setup_wizard.mjs --key`.)*
- **Option B - Guided Terminal Setup:**
  Run:
  ```bash
  node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --setup
  ```
- **Option C - Environment Variable (Power Users):**
  - **Mac / Linux (`~/.zshrc` or `~/.bashrc`):**
    ```bash
    export TYPESAFE_API_KEY="your-key-here"
    ```
  - **Windows (PowerShell - saves for your user account):**
    ```powershell
    [Environment]::SetEnvironmentVariable("TYPESAFE_API_KEY", "your-key-here", "User")
    ```

## Step 5: Verify Your Connection & Watch Spend
- Type **`/slopgap status`** (or run `node "<SLOPGAP_SCRIPTS>/slopgap_poll.mjs" --status`). You should see **`CONNECTED`** and your latency in milliseconds!
- Type **`/slopgap spend`** anytime to view your exact local token counts, USD spend, and daily budget bar.
- Want to test without calling the API at all? Add `--dry-run` to any `/slopgap audit` command for 100% offline deterministic checks.
- **Power users (Self-Hosted `/v1/systemone` & `/v1/decisions`):** Normal online TypeSafe JEV is always the default, but you can point `/slopgap` at a self-hosted decision server (Ollaya, Ollama 0.35+, `sys1`, vLLM, LiteLLM, Bifrost) anytime in `/slopgap settings` (`--config set self_hosted http://localhost:11435/v1/systemone`). See [SETTINGS_GUIDE.md](./SETTINGS_GUIDE.md).
