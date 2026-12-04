# Adversarial Review Pointer: Self-Hosted `/v1/systemone` & `/v1/decisions` Implementation

> **For Reviewers (e.g., Fable 5.2 or any independent adversarial reviewer):**
> Your job is to **try to break** `/slopgap`'s opt-in self-hosted decision-engine implementation. **Safety and security are Priority #1.** Assume bugs, SSRF bypasses, credential leaks, silent fail-open paths, or subtle decision-model calibration distortions still exist until you prove otherwise by reading the exact code.

---

## 1. Context & Architectural Constraints

1. **Decision Models Are NOT Chat LLMs:** System One (`/v1/systemone`) and Decisions (`/v1/decisions`) engines are calibrated single-forward-pass decision neural networks (`noul`/`predicate`, `choice`, `score`). If `JEV_AGENT_CHEAT_SHEET_R1.md` is present in the parent Nightwatch repository, read it in full before auditing any prompt translation or calibration math.
2. **Strict Default Invariant:** Normal online **TypeSafe Cloud JEV** (`https://api.typesafe.ai/v1/systemone`, `jev-1.14.0`, `$0.042/1M` input tokens, HTTPS-only `*.typesafe.ai` endpoint lock) **MUST remain the untouched default** across config, installer, setup wizard, CLI, PreToolUse gate, and docs.
3. **No Live GPU Verification Yet:** The author (Jack) has not yet run this plumbing against a live local `Ollaya` or `Ollama` GPU server. Verification so far used real primary-source schemas (`Ollaya`, `Ollama 0.40`, `alvarobartt/sys1`, `Bifrost`, `TypeSafe OpenAPI`) plus faithful local `127.0.0.1` mock HTTP servers (`150/150` offline tests). Pay extra attention to real-world wire quirks that mocks might still miss!

---

## 2. Exact File Map to Audit

Audit these files in full (all located in this repo root; compare against prior commit `67b1a8d` via `git diff 67b1a8d..HEAD` if git history is present):

| File | What to Inspect |
|---|---|
| `slopgap/skill/scripts/slopgap_config.mjs` | `DEFAULT_CONFIG`, `normalizeHostname`, `parseIpv4Octets`, `isBlockedMetadataOrReservedHost`, `validateSelfHostedKeyEnvName`, `isTypesafeHost`, `isExactLocalLoopbackHost`, `isLoopbackHost`, `isPrivateOrLocalHost`, `normalizeDecisionEndpoint`, `deriveModelsUrl`, `validateEndpoint`, `normalizeConfig` (fail-closed behavior), `getEffectiveSpendRateUsd` (`$0.00` math), `applyConfigChange`. |
| `slopgap/skill/scripts/slopgap_client.mjs` | `getDefaultEndpoint`, `resolveTypesafeApiKeyInternal`, `resolveSelfHostedApiKeyInternal`, `resolveBackendAuth` (constant-time `TYPESAFE_API_KEY` isolation), `scrubWithActiveKey`, `saveSelfHostedApiKeyLocally`, `clearSelfHostedApiKey` (incl. macOS Keychain), `flattenSystemOneCriteria`, `detectStringOnlyCriteriaError`, `toDecisionsRequest`, `normalizeProbabilitiesMap`, `normalizeSingleAnswer`, `fromDecisionsResponse`, `normalizeSystemOneResponse`, `detectWireFormatMismatch`, `detectQuestionLimitError`, `chunkQuestionsMap`, `isContextExceededResponse`, `checkAccountStatus` (+ `--probe`), `executeSingleDecisionCall`, `callJev`. |
| `slopgap/skill/scripts/slopgap_redact.mjs` | `collectRuntimeSecrets` (custom `self_hosted_api_key_env`, 8-char credential floor, `{ value, label }` `extraSecrets`, `SLOPGAP_HOME` cache keying). |
| `slopgap/skill/scripts/slopgap_pretool_gate.mjs` | `resolveFailDecision` (fail-safe on `refusal` / `malformed_response`), `hasApiKey(config)`, self-hosted timeout + remaining-deadline tiebreak budget, error scrubbing before logging/returning. |
| `slopgap/skill/scripts/slopgap_questions.mjs` | `evaluatePreToolAnswers` (fail-safe `else` branch on unrecognized `choice` values). |
| `slopgap/skill/scripts/slopgap_poll.mjs` | `judgeUnit` (`max_in_flight`, `scrubWithActiveKey`, `getDefaultModel(config)`), `runStatus` (`--probe`), `runConfig`, `runPrivacy` (no crash on invalid URL, accurate TypeSafe egress boolean), `runSetup` (self-hosted token flow + env-shadow warning), `runResolve`, `buildPgcrScoreboard`, `Start Banner`, `RUN_ESTIMATED_SPEND_USD`, error redaction in JSON and text outputs. |
| `slopgap/skill/scripts/slopgap_wizard.mjs` & `slopgap/install.mjs` | Wizard `/api/save-key` & `/api/test-key` forced against TypeSafe Cloud even if `config.json` is `self_hosted`; `install.mjs` key-status reporting & privacy banner. |
| `slopgap/skill/scripts/slopgap_test.mjs` | Tests `3.4.2-38` through `3.4.2-49` (hunt for weak/circular assertions or untested attack paths). |
| `docs/LOCAL_DECISION_MODEL_SETUP.md`, `slopgap/skill/SKILL.md`, `slopgap/skill/references/SETTINGS_GUIDE.md`, `slopgap/skill/references/PRIVACY.md`, `README.md` | Check for misleading security claims, unsafe instructions, or contradictions with actual code. |

---

## 3. Priority Attack Checklist (Try to Break Every One!)

### A. Safety & Security (Priority #1)
1. **SSRF & URL Parsing Bypasses:**
   - Can any URL sneak past `validateEndpoint` / `isBlockedMetadataOrReservedHost` to hit cloud IMDS (`169.254.169.254`, `169.254.170.2`, `fd00:ec2::254`, `metadata.google.internal`, `100.100.100.200`), unspecified routes (`0.0.0.0`, `[::]`), link-local IPv6 (`fe80::/10`), or public plaintext HTTP?
   - Try: IPv4-mapped IPv6 (`[::ffff:169.254.169.254]`, `[::ffff:0:0]`), IPv4-compatible IPv6 (`[::169.254.169.254]`, `[::a9fe:a9fe]`), decimal/octal/hex IPv4, trailing DNS dots (`api.typesafe.ai.`, `metadata.google.internal.`), uppercase/punycode/IDN, zone IDs, embedded userinfo, `?api_key=` / `#fragment`, HTTP redirects (`301`/`302`/`307`/`308`), and DNS rebinding considerations.
2. **Credential Isolation & Secret Exfiltration:**
   - Can `TYPESAFE_API_KEY` (from env, Windows User Env, `credentials.json`, or macOS Keychain) **EVER** be sent to a non-`*.typesafe.ai` host?
   - Can `self_hosted_api_key_env` be abused to exfiltrate other local secrets (`ANTHROPIC_*`, `AWS_*`, `GITHUB_*`, `OPENAI_API_KEY` to non-OpenAI hosts, etc.) or store raw API keys in `config.json`?
   - Can a self-hosted Bearer token leak to `api.typesafe.ai` (e.g., via `TYPESAFE_BASE_URL` or misconfigured `endpoint`)?
   - Does `slopgap_redact.mjs` scrub ALL active self-hosted keys (including non-secret-named `self_hosted_api_key_env`, `SLOPGAP_SELF_HOSTED_API_KEY`, and `credentials.json` `self_hosted_api_key`) across transcripts, `MISSION_CONTRACT.json`, `SLOPGAP_ALERT_PAYLOADS.jsonl`, `pretool_events.jsonl`, `slopgap_cursors.json`, and CLI stdout/errors?
3. **Fail-Closed Guarantee (No Silent Cloud Egress):**
   - If a user opts into `self_hosted` for privacy and their `config.json` breaks (bad URL, disabled `allow_insecure_http`, invalid env override), can Slopgap **EVER** silently fall back to `https://api.typesafe.ai`?
4. **Windows / macOS / Linux Cross-Platform Safety:**
   - Check shell/command injection surfaces in `readWindowsUserEnvKey` (PowerShell), `saveKeyToMacKeychain` (`security -i`), and `clearSelfHostedApiKey` (`security delete-generic-password`).
   - Check file permissions (`0700`/`0600`) and zero-delete invariants in `slopgap_poll.mjs`.

### B. Decision-Engine Wire Protocol & Calibration Integrity
1. **Silent Failure-to-`CLEAN` / Fail-Open Traps:**
   - Check `normalizeSingleAnswer`, `fromDecisionsResponse`, `normalizeSystemOneResponse`, `evaluateTurnAnswers`, `evaluatePreToolAnswers`, and `slopgap_pretool_gate.mjs`: can ANY refusal, partial/omitted answer, `NaN`/`Infinity`, out-of-range score, unnormalized probability distribution, unknown `choice` label, binary `answer: "no", probability: 0.96` inversion, or HTTP 200 `{ error }` response silently degrade to `CLEAN` or PreTool `allow`?
2. **Real-World Server Compatibility:**
   - **Ollaya (`/v1/systemone` & `/v1/decisions`):** 1-shot `auto` wire negotiation, cache poisoning prevention, `422 STATE_TRUNCATED`, `TypeSafe-Danger-Zone-Long-Context` header omission.
   - **Ollama v0.35+/0.40+ (`/v1/systemone`):** 1–64 question auto-chunking (preserving `__p0`/`__p1`/`__p2` groups), 1-shot lossless string-only `criteria` auto-flattening (`flattenSystemOneCriteria`), 64 KiB text cap handling, `/v1/models` `{ data: [{ id }] }` normalization, and `state` serialization.
   - **OpenAI / LiteLLM / Bifrost / vLLM (`/v1/decisions`):** Lossless `toDecisionsRequest` mapping (`noul` -> `predicate` with `authority_boundary`/`not_for`/`examples` preserved, `choice` -> `choices`, `score` -> `levels`), reverse-proxy path prefix preservation in `deriveModelsUrl`, `404 /models` probe fallback, and `selected`/`distribution`/`probs` dialect parsing.
3. **Retry, Timeout & Chunking Edge Cases:**
   - Check `attempt--` bounds (can wire negotiation + criteria flattening loop infinitely?), iterative cap re-splitting bounds, `max_in_flight` concurrency, and PreToolUse deadline enforcement.

### C. Default Preservation & Test Honesty
- Confirm online `TypeSafe Cloud JEV` users experience zero behavioral, spend, or prompt changes.
- Check whether tests `3.4.2-38`..`49` in `slopgap_test.mjs` actually prove what they claim, or leave meaningful blind spots.

---

## 4. What Pass-1 Adversarial Review (Neon) Already Caught & Fixed

Verify that each of these Pass-1 fixes is actually airtight (and hunt for what Pass 1 still missed!):

- Blocked sensitive env vars (`TYPESAFE_*`, `ANTHROPIC_*`, `AWS_*`, `GITHUB_TOKEN`, etc.) + raw key prefixes in `validateSelfHostedKeyEnvName`, gated `OPENAI_API_KEY` to `api.openai.com`, and added constant-time runtime equality refusal against `TYPESAFE_API_KEY`.
- Hard-blocked cloud metadata SSRF (`169.254.0.0/16`, `0.0.0.0/8`, `100.100.100.200`, `fd00:ec2::254`, `fe80::/10`, `metadata.google.internal`, etc.), decoded IPv4-mapped IPv6 (`::ffff:XXXX:YYYY`), stripped trailing DNS dots, fixed IPv6 ULA 4-hex-digit check, and blocked `?api_key=` query secrets & `#fragments`.
- Changed `normalizeConfig` to fail closed (`endpoint: ''`) instead of silently falling back to `api.typesafe.ai`, and validated `allow_insecure_http false` before saving.
- Added `self_hosted_api_key_env` + 8-char credential scrubbing in `slopgap_redact.mjs` and scrubbed error paths in `slopgap_poll.mjs` and `slopgap_pretool_gate.mjs`.
- Fixed binary `answer: "no", probability: 0.96` inversion trap, validated `choice` against allowed keys, added PreToolUse fail-safe on `refusal` / `malformed_response` / unrecognized `choice`, added score range + probability-sum + HTTP 200 `{ error }` guards.
- Added 1-shot lossless `flattenSystemOneCriteria` for Ollama's strict Go `*string` `criteria` parser, bounded iterative cap re-splitting (`<32`), Go `cannot unmarshal` detection, 3-variant `__p0`/`__p1`/`__p2` chunk grouping, macOS Keychain cleanup in `clearSelfHostedApiKey`, Windows PowerShell lookup caching, and Wizard TypeSafe-cloud key-test isolation.

---

## 5. Commands to Run During Your Review

```bash
# 1. Syntax check all scripts
node --check slopgap/skill/scripts/slopgap_config.mjs
node --check slopgap/skill/scripts/slopgap_client.mjs
node --check slopgap/skill/scripts/slopgap_poll.mjs
node --check slopgap/skill/scripts/slopgap_pretool_gate.mjs
node --check slopgap/skill/scripts/slopgap_redact.mjs
node --check slopgap/skill/scripts/slopgap_wizard.mjs
node --check slopgap/install.mjs

# 2. Full offline + local mock-server verification suite (150 checks, 0 external network calls)
node slopgap/skill/scripts/slopgap_test.mjs --offline

# 3. Local Web Setup Wizard self-check
node slopgap/skill/scripts/slopgap_wizard.mjs --self-check
```

---

## 6. Requested Review Output Format

Please return findings strictly ranked by severity:
- **`P0` (Critical Safety / Security):** SSRF, secret leak, silent cloud egress, command injection, fail-open security bypass.
- **`P1` (High Correctness / Wire Protocol):** Calibration distortion, broken real-world Ollaya/Ollama/LiteLLM/Bifrost wire handling, silent failure-to-`CLEAN`.
- **`P2` (Medium Hardening / Edge Case):** Concurrency, timeouts, error handling, edge inputs.
- **`P3` (Minor / Docs / Test Gaps):** Copy accuracy, missing negative tests.

For every finding, include:
1. Exact `file:line`
2. Concrete exploit / reproduction payload or command
3. Exact minimal fix
4. A short **Verified Clean** summary of areas you audited and found solid.
