# Set Up a Free Local Decision Model for `/slopgap` (Agent Pointer Guide)

> **For Humans:** Point your coding agent (Claude Code, Codex, Antigravity, Cursor, etc.) at this file and say:
>
> `Read docs/LOCAL_DECISION_MODEL_SETUP.md and help me pick and wire up a free local decision model for /slopgap.`
>
> **Important Default Note:** Normal online **TypeSafe Cloud JEV** (`https://api.typesafe.ai/v1/systemone`, `jev-1.14.0`, `~$0.001/turn`) remains the default and recommended baseline. There is intentionally no GUI install path for local decision models — this guide is for power users who want `$0`/token local or self-hosted inference. You can revert to TypeSafe Cloud JEV anytime with one command:
> `node ~/.claude/skills/slopgap/scripts/slopgap_poll.mjs --config set provider typesafe`

---

## 1. CRITICAL CONCEPT: What a "Decision Model" (`System One`) Is (Read Before Doing Anything!)

**Do NOT wire `/slopgap` to a regular chat LLM (`/v1/chat/completions`, `/api/generate`, Llama 3 Chat, Qwen Chat, etc.).**

A **System One / Decision Model** (like TypeSafe JEV and its open-weight local analogues) is a specialized decision neural network that sits between an LLM and a deterministic rule engine:

- **Input:** A `state` (structured JSON transcript slice or text) plus a map/list of typed `questions` (`noul` / `predicate` yes-no probabilities, `choice` multi-option classifications, and `score` ordinal rubrics).
- **Mechanism:** In a **single forward pass** (no autoregressive token generation), the model scores candidate answer tokens directly and returns calibrated probabilities (`0.00–1.00`) and confidence metrics in milliseconds.
- **Wire Contracts Supported by `/slopgap`:**
  1. **`POST /v1/systemone`** (TypeSafe System One format — native to **Ollaya**, **Ollama v0.35+**, **`sys1`**, and **vLLM v0.32+**).
  2. **`POST /v1/decisions`** (OpenAI / Gateway Decisions format — native to **LiteLLM**, **Bifrost**, **vLLM v0.32+**, and **OpenAI Decisions**; Ollaya also serves `/v1/decisions` using TypeSafe's wire shape, which `/slopgap` auto-negotiates in 1 shot when `api_format` is `auto`).

---

## 2. Verified Free Open-Weights Local Decision Models & Runtimes (Late 2026)

> **Status note:** The plumbing in `/slopgap` is verified against each project's wire schemas and local mock servers (150/150 offline tests). Live accuracy vs. cloud `jev-1.14.0` depends heavily on your chosen local weights and probability calibration.

### Option A — **Ollaya** (`https://ollaya.dev`, Apache-2.0) — **RECOMMENDED for `/slopgap`**

Ollaya is an open-source single-binary daemon built specifically for open decision models (like Ollama, but for System One models).

- **Why it fits `/slopgap` best:**
  - Wire-identical to TypeSafe's `/v1/systemone`, `/v1/decisions`, and `/v1/models` on `http://localhost:11435`.
  - Supports TypeSafe's full **1–256 questions per request** (so `/slopgap`'s 78-question `call1_authority` and 75-question `call4_scope` run in a single call without chunking) and accepts Slopgap's rich structured JSON `criteria` natively.
  - Preserves each model author's **fitted temperature calibration** (and includes `ollaya calibrate` to fit temperature calibration on your own labeled examples).
  - Pulls unmodified weights from Hugging Face (pinned by commit + SHA-256) or runs GGUF via `llama.cpp` across **CPU, NVIDIA CUDA, Apple Metal, AMD ROCm, and Windows Vulkan**.
- **Install (verified `ollaya.dev` / `github.com/ollaya-dev/ollaya` — or inspect/download signed release binaries directly without piping to a shell):**
  - **Direct Binaries / Desktop App (safest, no pipe-to-shell):** `https://ollaya.dev/download` or `https://github.com/ollaya-dev/ollaya/releases` or Docker `ghcr.io/ollaya-dev/ollaya`
  - **Windows (PowerShell, only after user `GO`):** `irm https://ollaya.dev/install.ps1 | iex`
  - **macOS / Linux (only after user `GO`):** `curl -fsSL https://ollaya.dev/install.sh | sh`
- **Top Free Models on Ollaya:**

| Model Tag | Size / Architecture | Hardware Fit | Notes & Licensing |
|---|---|---|---|
| `winnow:e4b` | 4B decoder (GGUF) | 8+ GB GPU / Apple Silicon (runs CPU slower) | Ollaya's recommended general decision model (`0.724` typed-decision accuracy vs. TypeSafe JEV's `0.738`; ~113 ms for 5 questions on RTX 5090). |
| `pplx-decider:flash` | 4B decoder (Perplexity) | 8+ GB GPU / Apple Silicon | Top public accuracy on Bespoke Labs' 3,880-question decision benchmark in Ollaya's testing. |
| `laya` (`laya:en` / `laya:multilingual`) | ~421M encoder (Convai Innovations) | **CPU-only / laptop friendly** | Non-autoregressive encoder; ~516 ms for 5 questions on CPU. Best starting point if you have no discrete GPU. |
| `clef-flash` / `clef` | 9B / 27B (Cloudflare) | 12+ GB / 24+ GB GPU | Apache-2.0 permissive license; strong structured rubric adherence. |
| `nimble:9b` | 9B (Bespoke Labs / Qwen3.5-9B) | 12+ GB GPU | Strong accuracy, 256K context; **CC BY-NC 4.0 (non-commercial)**. |
| `kev:4b` | 4B (Jared Palmer) | 8+ GB GPU / Apple Silicon | Lightweight open decision checkpoint. |
| `jeb:27b` / `pplx-decider` | 27B decoders | 24+ GB VRAM / 32+ GB Mac | Heavyweight local accuracy when you have the VRAM. |

---

### Option B — **Ollama v0.35.0+ / v0.40+** (`https://ollama.com`, MIT) — **Easiest if you already run Ollama**

Ollama v0.35.0+ exposes a native `POST http://localhost:11434/v1/systemone` endpoint with zero extra daemon.

- **Top Free Decision Models (`ollama pull <tag>`):**

| Model Tag | Params / Approx. Size | License | Notes |
|---|---|---|---|
| `nimble` / `nimble-v3` | 9B (~5.6 GB Q4 / ~9.5 GB Q8) | **CC BY-NC 4.0 (non-commercial)** | Bespoke Labs decision model; up to 256K context. |
| `clef-flash` / `clef` | 9B / 27B | **Apache-2.0** | Cloudflare decision models (commercial-friendly). |
| `tev1` / `tev1:0.8b` | 4B (~4.5 GB) / 0.8B (~812 MB) | **MIT** | Together AI lightweight decision models for smaller hardware. |
| `pplx-decider-flash` / `pplx-decider` | 4B / 27B | Check Ollama model card | Perplexity decision models. |
| `autotrust-jev` | 9B / 35B | Check Ollama model card | JEV-oriented multi-tier decision models. |
| `d1` / `d1-omni` | 3B (~3.7 GB) / 600M (~850 MB) | **LFM Open License v1.0** | Liquid AI compact decision models (up to 32K–125K context). |
| `laya` / `kev` / `strands-decider` | 421M / 4B / 2B | Check Ollama model card | Encoder (`laya`) & compact decoders (`strands-decider` uses macOS MLX). |

- **Known Ollama Quirks (Handled Automatically by `/slopgap`):**
  1. **Hard 1–64 question cap:** `/slopgap` automatically detects Ollama's `1–64` limit and splits 78/75-question calls into merged batches while keeping paired trio variants (`__p0`/`__p1`) together. You can also pre-configure `--config set max_questions_per_call 64`.
  2. **String-only `criteria` parser:** Ollama's Go parser rejects structured `{ what, not_for }` objects inside `criteria`. `/slopgap` automatically detects this on the first call, losslessly flattens `criteria` into plain strings, and caches that per endpoint.
  3. **64 KiB text cap on some Ollama encodings:** Very long turns at `HIGH` spend tier may exceed 64 KiB. If you hit context/payload errors, lower `jev_spend_level` (`medium` or `low`) or switch to **Ollaya**.
  4. **Raw softmax (uncalibrated) probabilities:** In Ollama 0.40, several decision models return raw softmax without the author's fitted temperature scaling. Expect noisier confidence scores than TypeSafe Cloud JEV or Ollaya — test with `--audit latest` and adjust `--config set preset relaxed|balanced|strict` if false alarms occur.

---

### Option C — **`alvarobartt/sys1`**, **`vLLM` (v0.32+)**, or **Gateways (`LiteLLM`, `Bifrost`)**

- **`alvarobartt/sys1`** (`https://github.com/alvarobartt/sys1`): Lightweight Rust `/v1/systemone` server for Hugging Face open decision weights (such as `openjev/openjev` or `convaiinnovations/laya`).
- **`vLLM` v0.32+ (Semantic Router):** Serves both `POST /v1/systemone` and `POST /v1/decisions` on Linux/CUDA servers for open `Decision 1.0/2.0/3.0` / `d3`, `nimble`, `clef`, and `pplx-decider` checkpoints.
- **`LiteLLM` / `Bifrost` Gateways:** Expose OpenAI-style `POST /v1/decisions` behind a local or team proxy (including reverse-proxy URL prefixes like `https://your-host.example/gateway/v1/decisions`). `/slopgap` translates `noul`/`choice`/`score` losslessly into `predicate`/`choice`/`score` and normalizes responses back.

---

## 3. Hardware Sizing Quick Guide

| Your Hardware | Recommended Runtime | Recommended Starting Model | Suggested `/slopgap` Settings |
|---|---|---|---|
| **CPU-only / Laptop (no discrete GPU)** | **Ollaya** (or Ollama) | `laya:en` / `laya` (421M encoder) or `tev1:0.8b` / `d1-omni` | `max_in_flight 1`, `request_timeout_ms 90000`, `jev_spend_level medium` (or `low`) |
| **8–12 GB GPU or 16 GB Apple Silicon** | **Ollaya** (or Ollama) | `winnow:e4b`, `pplx-decider:flash`, `clef-flash`, or `nimble` (Q4) | `max_in_flight 2`, `request_timeout_ms 60000` (Ollama: `max_questions_per_call 64`) |
| **16–24+ GB GPU or 32+ GB Apple Silicon** | **Ollaya** (or vLLM / Ollama) | `winnow:e4b`, `pplx-decider`, `clef`, `nimble-v3` (Q8), or `jeb:27b` | `max_in_flight 4`, `request_timeout_ms 60000` |

---

## 4. Exact Agent Setup Runbook (Follow In Order)

### Hard Safety Rules for Assisting Agents (Non-Negotiable)

1. **NEVER install binaries, download multi-GB model weights, or start background daemons without explicit user approval (`GO`).** Inspect hardware and existing installs first, present a short recommendation, and wait for the user's pick.
2. **NEVER ask the user to paste any API key or token into chat** (chat transcripts are written to disk).
3. **NEVER configure `self_hosted_api_key_env` to `TYPESAFE_API_KEY`, `ANTHROPIC_API_KEY`, `AWS_*`, `GITHUB_*`, `VAULT_*`, or any unrelated cloud/system secret.** `/slopgap` blocks `TYPESAFE_*` plus known sensitive cloud/provider env var names and runs a runtime constant-time value check so `TYPESAFE_API_KEY` is never sent to non-`*.typesafe.ai` hosts.
4. **NEVER enable `allow_insecure_http true` for a public internet domain** unless the user explicitly asks for it (HTTP is already allowed automatically for `localhost`, `127.0.0.1`, RFC1918 LAN IPs, Tailscale `100.64/10` / `.ts.net`, IPv6 ULA, and single-label Docker hosts; known cloud metadata IPs and hostnames like `169.254.169.254`, `168.63.129.16`, `192.0.0.192`, `fd00:ec2::254`, `fd20:ce::254`, and `metadata.google.internal` are blocked).
5. **NEVER enable `PreToolUse` blocking hooks (`--apply-hooks`)** unless the user explicitly requests them.

---

### Step 1 — Locate Installed `/slopgap` Scripts & Check Hardware / Existing Runtimes (Read-Only)

Locate `slopgap_poll.mjs` (default: `~/.claude/skills/slopgap/scripts/slopgap_poll.mjs`, or inside this repo at `slopgap/skill/scripts/slopgap_poll.mjs`) and check if `ollaya`, `ollama`, or a GPU is already present:

- **macOS / Linux:**
  ```bash
  SLOPGAP_POLL="$HOME/.claude/skills/slopgap/scripts/slopgap_poll.mjs"
  [ -f "$SLOPGAP_POLL" ] || SLOPGAP_POLL="./slopgap/skill/scripts/slopgap_poll.mjs"
  node -v
  command -v ollaya && ollaya --version || echo "ollaya: not installed"
  command -v ollama && ollama -v || echo "ollama: not installed"
  command -v nvidia-smi && nvidia-smi --query-gpu=name,memory.total --format=csv,noheader || true
  ```
- **Windows (PowerShell):**
  ```powershell
  $SLOPGAP_POLL = "$env:USERPROFILE\.claude\skills\slopgap\scripts\slopgap_poll.mjs"
  if (!(Test-Path $SLOPGAP_POLL)) { $SLOPGAP_POLL = ".\slopgap\skill\scripts\slopgap_poll.mjs" }
  node -v
  if (Get-Command ollaya -ErrorAction SilentlyContinue) { ollaya --version } else { "ollaya: not installed" }
  if (Get-Command ollama -ErrorAction SilentlyContinue) { ollama -v } else { "ollama: not installed" }
  if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) { nvidia-smi --query-gpu=name,memory.total --format=csv,noheader }
  ```

### Step 2 — Recommend Runtime + Model & Get User's `GO`

Based on Step 1's hardware/runtime check, present **2 concise choices** from Section 2 (e.g., **Ollaya + `winnow:e4b`** if GPU/Apple Silicon, **Ollaya + `laya:en`** if CPU-only, or **Ollama + `clef-flash` / `nimble`** if Ollama v0.35+ is already running) and ask the user which one to set up (plus whether they want you to install the runtime/pull the weights or if they already have an endpoint URL running).

### Step 3 — Start the Local Decision Server (After User `GO`)

- **Ollaya example:**
  ```bash
  ollaya pull winnow:e4b        # or: ollaya pull laya:en  (for CPU-only)
  ollaya serve                  # listens on http://localhost:11435 (/v1/systemone & /v1/decisions)
  ```
- **Ollama v0.35+ example:**
  ```bash
  ollama pull clef-flash        # or: ollama pull nimble  (CC BY-NC 4.0) / ollama pull tev1
  # Ollama daemon listens on http://localhost:11434 (/v1/systemone)
  ```

### Step 4 — Wire `/slopgap` to the Self-Hosted Endpoint

Run these exact `--config` commands (replace URL and model with the user's chosen runtime/model):

- **For Ollaya (`http://localhost:11435`):**
  ```bash
  node "$SLOPGAP_POLL" --config set self_hosted http://localhost:11435/v1/systemone
  node "$SLOPGAP_POLL" --config set model winnow:e4b
  node "$SLOPGAP_POLL" --config set max_in_flight 2
  ```
- **For Ollama v0.35+ (`http://localhost:11434`):**
  ```bash
  node "$SLOPGAP_POLL" --config set self_hosted http://localhost:11434/v1/systemone
  node "$SLOPGAP_POLL" --config set model clef-flash
  node "$SLOPGAP_POLL" --config set max_questions_per_call 64
  node "$SLOPGAP_POLL" --config set max_in_flight 2
  ```
- **For OpenAI-style `/v1/decisions` Gateway (LiteLLM / Bifrost / vLLM):**
  ```bash
  node "$SLOPGAP_POLL" --config set self_hosted http://localhost:4000/v1/decisions
  node "$SLOPGAP_POLL" --config set model <your-decision-model>
  # Optional: only if the gateway requires a Bearer token (use an env var NAME, never a raw key!):
  # node "$SLOPGAP_POLL" --config set self_hosted_api_key_env LITELLM_API_KEY
  ```

*(For CPU-only hardware, also set `--config set max_in_flight 1`, `--config set request_timeout_ms 90000`, and consider `--config set jev_spend_level medium` or `low` so turns score in seconds rather than minutes.)*

### Step 5 — Verify Live Round-Trip, Privacy & Calibration

Run all three verification commands:

```bash
node "$SLOPGAP_POLL" --status --probe
node "$SLOPGAP_POLL" --privacy
node "$SLOPGAP_POLL" --audit latest
```

Confirm:
1. `--status --probe` prints `CONNECTED`, the detected wire format (`systemone` or `decisions`), latency, and `Probe: OK`.
2. `--privacy` confirms `provider: "self_hosted"`, `self_hosted_local_only: true` (for local servers), and `live_checks_send_session_excerpts_to_typesafe: false`.
3. `--audit latest` completes with zero `JEV_UNAVAILABLE` errors and reports `$0.0000 USD (self-hosted)` spend.

### Step 6 — Calibration Sanity Check & Revert Path

- Remind the user that open local models may score slightly noisier or softer than hosted `jev-1.14.0`. If they see too many borderline flags on clean work:
  - Switch preset: `node "$SLOPGAP_POLL" --config set preset relaxed` (or tune thresholds in `/slopgap settings`).
  - On Ollaya, power users can refit temperature scaling with `ollaya calibrate`.
- Remind the user they can switch back to normal online **TypeSafe Cloud JEV** anytime in one command:
  ```bash
  node "$SLOPGAP_POLL" --config set provider typesafe
  ```
