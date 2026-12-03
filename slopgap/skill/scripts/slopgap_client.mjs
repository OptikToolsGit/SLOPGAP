// slopgap_client.mjs - Cross-platform (Windows & macOS/Linux) zero-dependency
// TypeSafe System One (JEV) HTTP client, live account connection check, and
// append-only local spend metrics ledger.
//
// Privacy & Security guarantees:
//   - Only talks to your configured TypeSafe endpoint (default: https://api.typesafe.ai).
//   - Never prints, logs, or echoes TYPESAFE_API_KEY anywhere.
//   - Spend ledger stores ONLY token counts, model ID, latency, request ID, and USD math (zero transcript text).

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  getCredentialsPath,
  getSpendLedgerPath,
  isJevOff,
  loadConfig,
  validateEndpoint,
} from './slopgap_config.mjs';
import {
  clearRuntimeSecretsCache,
  redactDeep,
  redactText,
} from './slopgap_redact.mjs';

export function getDefaultEndpoint() {
  const raw = process.env.TYPESAFE_ENDPOINT || loadConfig().endpoint || 'https://api.typesafe.ai/v1/systemone';
  return validateEndpoint(raw);
}

export function getDefaultModel() {
  return process.env.SLOPGAP_MODEL || loadConfig().model || 'jev-1.14.0';
}

let cachedKeyObj = null;

export function clearKeyCache() {
  cachedKeyObj = null;
}

function readCredentialFileKey() {
  const p = getCredentialsPath();
  if (!fs.existsSync(p)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (data && typeof data.api_key === 'string' && data.api_key.trim()) {
      return data.api_key.trim();
    }
  } catch {
    return null;
  }
  return null;
}

function readWindowsUserEnvKey() {
  if (process.platform !== 'win32') return null;
  for (const name of ['TYPESAFE_API_KEY', 'TYPESAFE_AI_API_KEY']) {
    try {
      const val = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command', `[Environment]::GetEnvironmentVariable("${name}","User")`],
        { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
      ).trim();
      if (val) return { key: val, source: `Windows User Env (${name})` };
    } catch {
      // fall through
    }
  }
  return null;
}

function readMacKeychainKey() {
  if (process.platform !== 'darwin') return null;
  try {
    const val = execFileSync(
      'security',
      ['find-generic-password', '-s', 'slopgap-typesafe', '-a', 'typesafe_api_key', '-w'],
      { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    if (val) return { key: val, source: 'macOS Keychain (slopgap-typesafe)' };
  } catch {
    // not stored in Keychain
  }
  return null;
}

function resolveApiKeyInternal() {
  if (cachedKeyObj) return cachedKeyObj;
  if (process.env.TYPESAFE_API_KEY && process.env.TYPESAFE_API_KEY.trim()) {
    cachedKeyObj = { key: process.env.TYPESAFE_API_KEY.trim(), source: 'Environment (TYPESAFE_API_KEY)' };
    return cachedKeyObj;
  }
  if (process.env.TYPESAFE_AI_API_KEY && process.env.TYPESAFE_AI_API_KEY.trim()) {
    cachedKeyObj = { key: process.env.TYPESAFE_AI_API_KEY.trim(), source: 'Environment (TYPESAFE_AI_API_KEY)' };
    return cachedKeyObj;
  }
  const fileKey = readCredentialFileKey();
  if (fileKey) {
    cachedKeyObj = { key: fileKey, source: `Local credentials file (${getCredentialsPath()})` };
    return cachedKeyObj;
  }
  const winKey = readWindowsUserEnvKey();
  if (winKey) {
    cachedKeyObj = winKey;
    return cachedKeyObj;
  }
  const macKey = readMacKeychainKey();
  if (macKey) {
    cachedKeyObj = macKey;
    return cachedKeyObj;
  }
  return { key: null, source: 'none' };
}

export function hasApiKey() {
  return Boolean(resolveApiKeyInternal().key);
}

// Safe metadata-only accessor (never returns the secret value)
export function getApiKeyStatus() {
  const { key, source } = resolveApiKeyInternal();
  return { present: Boolean(key), source: key ? source : 'Not configured' };
}

// Defense-in-depth redaction helper that also scrubs the active key (including macOS Keychain)
// without ever returning or exposing the raw secret value.
export function scrubWithActiveKey(value) {
  const { key } = resolveApiKeyInternal();
  const extraSecrets = key ? [key] : [];
  if (typeof value === 'string') return redactText(value, { extraSecrets });
  return redactDeep(value, { extraSecrets });
}

export function saveApiKeyLocally(rawKey, { useMacKeychain = false } = {}) {
  const clean = String(rawKey || '').trim();
  if (!clean || clean.length < 8) {
    throw new Error('API key looks too short. Paste the full key generated at https://console.typesafe.ai');
  }
  if (/[\x00-\x1f\x7f]/.test(clean)) {
    throw new Error('API key must be a single line with no control characters.');
  }
  if (useMacKeychain && process.platform === 'darwin') {
    // Pass key over stdin via `security -i` so the secret NEVER appears in `ps` argv listings.
    // Check stderr & read-back because `security -i` often exits 0 on EOF even when a subcommand fails.
    const quotedKey = clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const stdinCmd = `add-generic-password -U -s slopgap-typesafe -a typesafe_api_key -w "${quotedKey}"\n`;
    const res = spawnSync('security', ['-i'], {
      input: stdinCmd,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 30000,
    });
    const stderrText = String(res.stderr || '');
    if (res.error || res.status !== 0 || /security:\s|SecKeychain/i.test(stderrText)) {
      throw new Error(
        `Could not save key to macOS Keychain (${res.error?.message || redactText(stderrText.trim().slice(0, 160), { extraSecrets: [clean] }).text || `exit ${res.status}`}). Unlock Keychain or uncheck macOS Keychain to save to ~/.slopgap/credentials.json (0600).`
      );
    }
    const verified = readMacKeychainKey();
    if (!verified || verified.key !== clean) {
      throw new Error('macOS Keychain did not return the saved key on verification. Unlock Keychain or save to ~/.slopgap/credentials.json (0600).');
    }
    // Clear any older credentials.json key so Keychain takes precedence cleanly
    const credPath = getCredentialsPath();
    if (fs.existsSync(credPath)) {
      try {
        fs.writeFileSync(
          credPath,
          JSON.stringify({ api_key: '', migrated_to: 'macOS Keychain (slopgap-typesafe)', updated_at: new Date().toISOString() }, null, 2) + '\n',
          { encoding: 'utf8', mode: 0o600 }
        );
      } catch { /* best-effort */ }
    }
    clearKeyCache();
    clearRuntimeSecretsCache();
    return { storedIn: 'macOS Keychain (slopgap-typesafe)' };
  }
  const credPath = getCredentialsPath();
  const dir = path.dirname(credPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(dir, 0o700); } catch { /* best-effort */ }
  }
  fs.writeFileSync(
    credPath,
    JSON.stringify({ api_key: clean, saved_at: new Date().toISOString() }, null, 2) + '\n',
    { encoding: 'utf8', mode: 0o600 }
  );
  if (process.platform !== 'win32') {
    try { fs.chmodSync(credPath, 0o600); } catch { /* best-effort */ }
  }
  clearKeyCache();
  clearRuntimeSecretsCache();
  return { storedIn: credPath };
}

function getApiBaseOrigin(endpoint = getDefaultEndpoint()) {
  try {
    const u = new URL(endpoint);
    return u.origin;
  } catch {
    return 'https://api.typesafe.ai';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function expBackoffMs(attempt, retryAfterHeader) {
  const ra = Number(retryAfterHeader);
  if (Number.isFinite(ra) && ra > 0) return Math.min(Math.round(ra * 1000), 15000);
  const base = 500 * Math.pow(2, attempt);
  const jitter = Math.floor(Math.random() * 250);
  return Math.min(base + jitter, 10000);
}

export function recordSpendEvent({
  source = 'poll',
  harness = 'unknown',
  model = 'jev-1.14.0',
  inputTokens = 0,
  outputTokens = 0,
  latencyMs = 0,
  requestId = null,
  usedLongContext = false,
  callId = '',
}) {
  const cfg = loadConfig();
  const rate = cfg.price_per_million_input_usd || 0.042;
  const costUsd = (Number(inputTokens || 0) / 1e6) * rate;
  const row = {
    ts: new Date().toISOString(),
    source,
    harness,
    call_id: callId,
    model,
    input_tokens: Number(inputTokens || 0),
    output_tokens: Number(outputTokens || 0),
    latency_ms: Math.round(Number(latencyMs || 0)),
    long_context: Boolean(usedLongContext),
    request_id: requestId || null,
    rate_per_m_usd: rate,
    cost_usd: Number(costUsd.toFixed(8)),
  };
  try {
    const p = getSpendLedgerPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.appendFileSync(p, JSON.stringify(row) + '\n', 'utf8');
  } catch {
    // Non-fatal: never break alignment checks on spend-log write errors
  }
  return row;
}

export async function checkAccountStatus({ timeoutMs = 10000, respectSpendOff = false } = {}) {
  const cfg = loadConfig();
  const endpoint = getDefaultEndpoint();
  const modelsUrl = `${getApiBaseOrigin(endpoint)}/v1/models`;
  const { key, source } = resolveApiKeyInternal();

  if (respectSpendOff && isJevOff(cfg)) {
    return {
      connected: false,
      status: 'JEV_OFF',
      httpStatus: null,
      latencyMs: 0,
      requestId: null,
      models: [],
      activeModel: getDefaultModel(),
      endpoint,
      keySource: key ? source : 'Not configured',
      preset: cfg.preset,
      jevSpendLevel: 'off',
      message: 'JEV SPEND SETTING is JEV OFF (0 checks — zero outbound API calls made). Set `jev_spend_level` to very_low, low, medium, or high to re-enable live JEV checks.',
    };
  }

  if (!key) {
    return {
      connected: false,
      status: 'MISSING_KEY',
      httpStatus: null,
      latencyMs: 0,
      requestId: null,
      models: [],
      activeModel: getDefaultModel(),
      endpoint,
      keySource: 'Not configured',
      message: 'No TypeSafe API key found. Run `/slopgap setup` or the installer to connect your TypeSafe account.',
    };
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const t0 = Date.now();
  try {
    const res = await fetch(modelsUrl, {
      method: 'GET',
      signal: ac.signal,
      redirect: 'error',
      headers: { authorization: `Bearer ${key}` },
    });
    const latencyMs = Date.now() - t0;
    const requestId = res.headers.get('x-typesafe-request-id') || null;
    const text = await res.text();
    clearTimeout(timer);

    if (res.ok) {
      let data = {};
      try { data = JSON.parse(text); } catch { /* ignore */ }
      const models = Array.isArray(data.models) ? data.models : Array.isArray(data.data) ? data.data : [];
      return {
        connected: true,
        status: 'CONNECTED',
        httpStatus: res.status,
        latencyMs,
        requestId,
        models,
        activeModel: getDefaultModel(),
        endpoint,
        keySource: source,
        preset: cfg.preset,
        message: 'Connected to TypeSafe System One API.',
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        connected: false,
        status: 'AUTH_FAILED',
        httpStatus: res.status,
        latencyMs,
        requestId,
        models: [],
        activeModel: getDefaultModel(),
        endpoint,
        keySource: source,
        message: 'TypeSafe rejected the API key (HTTP 401/403). Check or regenerate your key at https://console.typesafe.ai.',
      };
    }

    return {
      connected: false,
      status: res.status === 429 ? 'RATE_LIMITED' : 'API_ERROR',
      httpStatus: res.status,
      latencyMs,
      requestId,
      models: [],
      activeModel: getDefaultModel(),
      endpoint,
      keySource: source,
      message: `TypeSafe API returned HTTP ${res.status}: ${redactText(text.slice(0, 180), { extraSecrets: [key] }).text}`,
    };
  } catch (e) {
    clearTimeout(timer);
    return {
      connected: false,
      status: e.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR',
      httpStatus: null,
      latencyMs: Date.now() - t0,
      requestId: null,
      models: [],
      activeModel: getDefaultModel(),
      endpoint,
      keySource: source,
      message: `Could not reach ${modelsUrl}: ${redactText(e.message, { extraSecrets: [key] }).text}`,
    };
  }
}

export async function callJev({
  state,
  questions,
  model = getDefaultModel(),
  endpoint = getDefaultEndpoint(),
  timeoutMs = 20000,
  maxRetries = 2,
  longContext = false,
  allowLongContextFallback = false,
  spendMeta = null,
  config = null,
  allowWhenJevOff = false,
}) {
  const activeCfg = config || loadConfig();
  if (!allowWhenJevOff && isJevOff(activeCfg)) {
    const err = new Error('Blocked outbound JEV call because jev_spend_level is set to JEV OFF (0 checks, no calls out).');
    err.kind = 'jev_off';
    err.permanent = true;
    throw err;
  }
  const safeEndpoint = validateEndpoint(endpoint);
  const { key: apiKey } = resolveApiKeyInternal();
  if (!apiKey) {
    const err = new Error('TypeSafe API key is not configured. Run `/slopgap setup` or set TYPESAFE_API_KEY.');
    err.kind = 'missing_key';
    err.permanent = false;
    throw err;
  }

  // Hard egress gate: recursively redact any raw secrets/API keys before leaving this machine
  const scrubbed = redactDeep({ state, questions }, { extraSecrets: [apiKey] });
  const body = JSON.stringify({ model, state: scrubbed.value.state, questions: scrubbed.value.questions });
  let useLongCtx = Boolean(longContext);
  let lastErr = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    };
    if (useLongCtx) headers['TypeSafe-Danger-Zone-Long-Context'] = 'true';

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const t0 = Date.now();
    try {
      const res = await fetch(safeEndpoint, { method: 'POST', signal: ac.signal, redirect: 'error', headers, body });
      const latencyMs = Date.now() - t0;
      const text = await res.text();
      clearTimeout(timer);

      if (res.ok) {
        const data = JSON.parse(text);
        const usage = data.usage || { input_tokens: 0, output_tokens: 0 };
        const requestId = res.headers.get('x-typesafe-request-id') || null;
        const resolvedModel = data.model || model;

        if (!spendMeta || spendMeta.record !== false) {
          recordSpendEvent({
            source: spendMeta?.source || 'poll',
            harness: spendMeta?.harness || 'unknown',
            callId: spendMeta?.callId || '',
            model: resolvedModel,
            inputTokens: usage.input_tokens || 0,
            outputTokens: usage.output_tokens || 0,
            latencyMs,
            requestId,
            usedLongContext: useLongCtx,
          });
        }

        return {
          model: resolvedModel,
          requestId,
          answers: data.answers || {},
          usage,
          latencyMs,
          requestBytes: Buffer.byteLength(body, 'utf8'),
          usedLongContext: useLongCtx,
          redactions: { count: scrubbed.count, types: scrubbed.types },
        };
      }

      const isContextExceeded = res.status === 400 && /max_tokens_exceeded/i.test(text);
      if (isContextExceeded && allowLongContextFallback && !useLongCtx) {
        useLongCtx = true;
        continue;
      }

      const isTransient = res.status === 429 || res.status === 529 || res.status >= 500;
      const safeErrBody = redactText(text.slice(0, 300), { extraSecrets: [apiKey] }).text;
      const err = new Error(`TypeSafe HTTP ${res.status}: ${safeErrBody}`);
      err.status = res.status;
      err.requestId = res.headers.get('x-typesafe-request-id') || null;
      err.permanent = !isTransient;
      err.kind = isContextExceeded ? 'context_exceeded' : isTransient ? 'transient_http' : 'permanent_4xx';
      if (!isTransient || attempt === maxRetries) throw err;

      await sleep(expBackoffMs(attempt, res.headers.get('retry-after')));
    } catch (e) {
      clearTimeout(timer);
      if (e.permanent) throw e;
      lastErr = e;
      if (attempt < maxRetries) await sleep(expBackoffMs(attempt, null));
    }
  }

  const err = lastErr || new Error('TypeSafe call failed after retries');
  if (err.permanent === undefined) err.permanent = false;
  if (!err.kind) err.kind = err.name === 'AbortError' ? 'timeout' : 'network';
  throw err;
}

export function summarizeSpend({ days = 30 } = {}) {
  const cfg = loadConfig();
  const p = getSpendLedgerPath();
  const rate = cfg.price_per_million_input_usd || 0.042;
  const rows = [];
  if (fs.existsSync(p)) {
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      const t = line.trim();
      if (!t) continue;
      try { rows.push(JSON.parse(t)); } catch { /* skip malformed line */ }
    }
  }

  const now = Date.now();
  const todayStr = new Date().toISOString().slice(0, 10);
  const cutoff7 = now - 7 * 86400000;
  const cutoff30 = now - Math.max(1, days) * 86400000;

  const emptyBucket = () => ({ calls: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0, total_latency_ms: 0 });
  const add = (b, r) => {
    b.calls++;
    b.input_tokens += Number(r.input_tokens || 0);
    b.output_tokens += Number(r.output_tokens || 0);
    const c = typeof r.cost_usd === 'number' ? r.cost_usd : (Number(r.input_tokens || 0) / 1e6) * rate;
    b.cost_usd += c;
    b.total_latency_ms += Number(r.latency_ms || 0);
  };

  const today = emptyBucket();
  const last7d = emptyBucket();
  const windowDays = emptyBucket();
  const allTime = emptyBucket();
  const bySource = {};
  const byHarness = {};
  const byDay = {};

  for (const r of rows) {
    const t = Date.parse(r.ts || '') || 0;
    const dayKey = (r.ts || '').slice(0, 10) || 'unknown';
    add(allTime, r);
    if (dayKey === todayStr) add(today, r);
    if (t >= cutoff7) add(last7d, r);
    if (t >= cutoff30) {
      add(windowDays, r);
      const src = r.source || 'poll';
      bySource[src] = bySource[src] || emptyBucket();
      add(bySource[src], r);
      const h = r.harness || 'unknown';
      byHarness[h] = byHarness[h] || emptyBucket();
      add(byHarness[h], r);
      byDay[dayKey] = byDay[dayKey] || emptyBucket();
      add(byDay[dayKey], r);
    }
  }

  const finalize = (b) => ({
    calls: b.calls,
    input_tokens: b.input_tokens,
    output_tokens: b.output_tokens,
    cost_usd: Number(b.cost_usd.toFixed(6)),
    avg_latency_ms: b.calls ? Math.round(b.total_latency_ms / b.calls) : 0,
    avg_cost_per_call_usd: b.calls ? Number((b.cost_usd / b.calls).toFixed(7)) : 0,
  });

  const dailyList = Object.entries(byDay)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-14)
    .map(([day, b]) => ({ day, ...finalize(b) }));

  return {
    ledger_path: p,
    rate_per_million_input_usd: rate,
    window_days: days,
    daily_warning_usd: cfg.daily_spend_warning_usd,
    monthly_warning_usd: cfg.monthly_spend_warning_usd,
    daily_warning_exceeded: today.cost_usd >= cfg.daily_spend_warning_usd,
    monthly_warning_exceeded: windowDays.cost_usd >= cfg.monthly_spend_warning_usd,
    today: finalize(today),
    last_7d: finalize(last7d),
    last_window: finalize(windowDays),
    all_time: finalize(allTime),
    by_source: Object.fromEntries(Object.entries(bySource).map(([k, v]) => [k, finalize(v)])),
    by_harness: Object.fromEntries(Object.entries(byHarness).map(([k, v]) => [k, finalize(v)])),
    daily: dailyList,
  };
}
