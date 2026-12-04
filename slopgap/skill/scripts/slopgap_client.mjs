// slopgap_client.mjs - Cross-platform (Windows & macOS/Linux) zero-dependency
// Decision Model HTTP client supporting TypeSafe Cloud JEV (/v1/systemone, default)
// and opt-in self-hosted /v1/systemone and /v1/decisions servers (Ollaya, Ollama, sys1,
// vLLM, LiteLLM, Bifrost, OpenAI Decisions), plus live connection checks and local spend metrics.
//
// Privacy & Security guarantees:
//   - Default mode talks ONLY over HTTPS to https://api.typesafe.ai (*.typesafe.ai).
//   - Strict credential isolation: TYPESAFE_API_KEY is NEVER sent to non-typesafe.ai hosts.
//   - Never prints, logs, or echoes API keys anywhere; scrubs active keys before any egress.
//   - Spend ledger stores ONLY token counts, model ID, latency, request ID, provider, and USD math (zero transcript text).

import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_TYPESAFE_ENDPOINT,
  DEFAULT_TYPESAFE_MODEL,
  deriveModelsUrl,
  getCredentialsPath,
  getEffectiveSpendRateUsd,
  getSpendLedgerPath,
  isExactLocalLoopbackHost,
  isJevOff,
  isSelfHostedProvider,
  isTypesafeHost,
  loadConfig,
  normalizeApiFormat,
  normalizeProvider,
  validateEndpoint,
  validateSelfHostedKeyEnvName,
} from './slopgap_config.mjs';
import {
  clearRuntimeSecretsCache,
  redactDeep,
  redactText,
} from './slopgap_redact.mjs';

const negotiatedFormatCache = new Map();
const negotiatedQuestionCapCache = new Map();
const stringOnlyCriteriaCache = new Map();

export function clearRuntimeProtocolCaches() {
  negotiatedFormatCache.clear();
  negotiatedQuestionCapCache.clear();
  stringOnlyCriteriaCache.clear();
}

export function getDefaultEndpoint(config = null) {
  const cfg = config || loadConfig();
  const selfHosted = isSelfHostedProvider(cfg);
  const envEndpoint = selfHosted
    ? (process.env.SLOPGAP_ENDPOINT || '')
    : (process.env.SLOPGAP_ENDPOINT
      || process.env.TYPESAFE_ENDPOINT
      || (process.env.SLOPGAP_ALLOW_LOCAL_ENDPOINT === '1' ? process.env.TYPESAFE_BASE_URL : '')
      || '');
  const raw = envEndpoint || (selfHosted ? (cfg.endpoint || '') : (cfg.endpoint || DEFAULT_TYPESAFE_ENDPOINT));
  return validateEndpoint(raw, cfg);
}

export function getDefaultModel(config = null) {
  const cfg = config || loadConfig();
  return process.env.SLOPGAP_MODEL || cfg.model || DEFAULT_TYPESAFE_MODEL;
}

let cachedTypesafeKeyObj = null;
let cachedSelfHostedKeyObj = null;
const windowsUserEnvCache = new Map();

export function clearKeyCache() {
  cachedTypesafeKeyObj = null;
  cachedSelfHostedKeyObj = null;
  windowsUserEnvCache.clear();
}

function timingSafeEqualStrings(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function readCredentialFileData() {
  const p = getCredentialsPath();
  if (!fs.existsSync(p)) return {};
  try {
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    return (data && typeof data === 'object') ? data : {};
  } catch {
    return {};
  }
}

function readCredentialFileKey(field = 'api_key') {
  const data = readCredentialFileData();
  if (typeof data[field] === 'string' && data[field].trim()) {
    return data[field].trim();
  }
  return null;
}

function readWindowsUserEnvKey(names = ['TYPESAFE_API_KEY', 'TYPESAFE_AI_API_KEY']) {
  if (process.platform !== 'win32') return null;
  for (const name of names) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    const cacheKey = `${name}|${process.env.SLOPGAP_HOME || ''}`;
    if (windowsUserEnvCache.has(cacheKey)) {
      const cached = windowsUserEnvCache.get(cacheKey);
      if (cached) return cached;
      continue;
    }
    try {
      const val = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command', `[Environment]::GetEnvironmentVariable("${name}","User")`],
        { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
      ).trim();
      const entry = val ? { key: val, source: `Windows User Env (${name})` } : null;
      windowsUserEnvCache.set(cacheKey, entry);
      if (entry) return entry;
    } catch {
      windowsUserEnvCache.set(cacheKey, null);
    }
  }
  return null;
}

function readMacKeychainKey({ service = 'slopgap-typesafe', account = 'typesafe_api_key' } = {}) {
  if (process.platform !== 'darwin') return null;
  try {
    const val = execFileSync(
      'security',
      ['find-generic-password', '-s', service, '-a', account, '-w'],
      { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    if (val) return { key: val, source: `macOS Keychain (${service})` };
  } catch {
    // not stored in Keychain
  }
  return null;
}

function resolveTypesafeApiKeyInternal({ allowPowerShell = true } = {}) {
  if (process.env.TYPESAFE_API_KEY && process.env.TYPESAFE_API_KEY.trim()) {
    return { key: process.env.TYPESAFE_API_KEY.trim(), source: 'Environment (TYPESAFE_API_KEY)' };
  }
  if (process.env.TYPESAFE_AI_API_KEY && process.env.TYPESAFE_AI_API_KEY.trim()) {
    return { key: process.env.TYPESAFE_AI_API_KEY.trim(), source: 'Environment (TYPESAFE_AI_API_KEY)' };
  }
  const credPath = getCredentialsPath();
  if (cachedTypesafeKeyObj && cachedTypesafeKeyObj.credPath === credPath) {
    return cachedTypesafeKeyObj.result;
  }
  const fileKey = readCredentialFileKey('api_key');
  if (fileKey) {
    const result = { key: fileKey, source: `Local credentials file (${credPath})` };
    cachedTypesafeKeyObj = { credPath, result };
    return result;
  }
  if (allowPowerShell) {
    const winKey = readWindowsUserEnvKey(['TYPESAFE_API_KEY', 'TYPESAFE_AI_API_KEY']);
    if (winKey) {
      cachedTypesafeKeyObj = { credPath, result: winKey };
      return winKey;
    }
  }
  const macKey = readMacKeychainKey({ service: 'slopgap-typesafe', account: 'typesafe_api_key' });
  if (macKey) {
    cachedTypesafeKeyObj = { credPath, result: macKey };
    return macKey;
  }
  const empty = { key: null, source: 'none' };
  if (allowPowerShell) cachedTypesafeKeyObj = { credPath, result: empty };
  return empty;
}

function resolveSelfHostedApiKeyInternal(cfg = null, { targetHost = '', allowPowerShell = true } = {}) {
  const activeCfg = cfg || loadConfig();
  const customEnvName = String(activeCfg?.self_hosted_api_key_env || '').trim();
  if (customEnvName) {
    const envCheck = validateSelfHostedKeyEnvName(customEnvName, { targetHost });
    if (envCheck.ok && envCheck.name) {
      const envVal = String(process.env[envCheck.name] || '').trim();
      if (envVal) return { key: envVal, source: `Environment (${envCheck.name})` };
      if (allowPowerShell) {
        const winCustom = readWindowsUserEnvKey([envCheck.name]);
        if (winCustom) return winCustom;
      }
    } else if (!envCheck.ok) {
      return { key: null, source: `Blocked (${envCheck.reason})`, blockedReason: envCheck.reason };
    }
  }
  if (process.env.SLOPGAP_SELF_HOSTED_API_KEY && process.env.SLOPGAP_SELF_HOSTED_API_KEY.trim()) {
    return { key: process.env.SLOPGAP_SELF_HOSTED_API_KEY.trim(), source: 'Environment (SLOPGAP_SELF_HOSTED_API_KEY)' };
  }
  const credPath = getCredentialsPath();
  if (cachedSelfHostedKeyObj && cachedSelfHostedKeyObj.credPath === credPath) {
    return cachedSelfHostedKeyObj.result;
  }
  const fileKey = readCredentialFileKey('self_hosted_api_key');
  if (fileKey) {
    const result = { key: fileKey, source: `Local credentials file (${credPath} [self_hosted])` };
    cachedSelfHostedKeyObj = { credPath, result };
    return result;
  }
  const macKey = readMacKeychainKey({ service: 'slopgap-self-hosted', account: 'self_hosted_api_key' });
  if (macKey) {
    cachedSelfHostedKeyObj = { credPath, result: macKey };
    return macKey;
  }
  const empty = { key: null, source: 'Self-hosted (no auth header)' };
  cachedSelfHostedKeyObj = { credPath, result: empty };
  return empty;
}

// Strictly isolates TypeSafe Cloud credentials from self-hosted/custom endpoints.
// TYPESAFE_API_KEY is NEVER returned for any non-typesafe.ai host (except exact local loopback with legacy SLOPGAP_ALLOW_LOCAL_ENDPOINT=1).
function resolveBackendAuth(cfg = null, endpoint = null) {
  const activeCfg = cfg || loadConfig();
  const selfHosted = isSelfHostedProvider(activeCfg);
  let targetHost = '';
  try {
    targetHost = new URL(endpoint || activeCfg.endpoint || (selfHosted ? '' : DEFAULT_TYPESAFE_ENDPOINT)).hostname.toLowerCase();
  } catch {
    targetHost = '';
  }

  if (selfHosted) {
    if (targetHost && isTypesafeHost(targetHost)) {
      return {
        provider: 'self_hosted',
        required: false,
        key: null,
        configured: false,
        present: false,
        blockedReason: 'Refused to send self-hosted credentials to *.typesafe.ai. Switch back via "--config set provider typesafe".',
        source: 'Blocked (self-hosted key refused for *.typesafe.ai host)',
      };
    }
    const sh = resolveSelfHostedApiKeyInternal(activeCfg, { targetHost });
    if (sh.blockedReason) {
      return {
        provider: 'self_hosted',
        required: false,
        key: null,
        configured: false,
        present: false,
        blockedReason: sh.blockedReason,
        source: sh.source,
      };
    }
    // Defense-in-depth runtime value check: never transmit TYPESAFE_API_KEY to a non-typesafe.ai host even if copied into another variable.
    if (sh.key) {
      const tsInMem = resolveTypesafeApiKeyInternal({ allowPowerShell: false });
      if (tsInMem.key && timingSafeEqualStrings(sh.key, tsInMem.key)) {
        const msg = 'Blocked credential leak: resolved self-hosted key matches TYPESAFE_API_KEY. TYPESAFE_API_KEY is strictly isolated and never sent to non-typesafe.ai hosts.';
        return {
          provider: 'self_hosted',
          required: false,
          key: null,
          configured: false,
          present: false,
          blockedReason: msg,
          source: 'Blocked (matches TYPESAFE_API_KEY)',
        };
      }
    }
    return {
      provider: 'self_hosted',
      required: false,
      key: sh.key,
      configured: Boolean(sh.key),
      present: true, // Auth is optional for self-hosted engines (e.g. local Ollaya/Ollama/sys1)
      source: sh.key ? sh.source : 'Self-hosted (no auth header required)',
    };
  }

  const targetIsTypesafe = isTypesafeHost(targetHost);
  const allowLegacyLoopback = process.env.SLOPGAP_ALLOW_LOCAL_ENDPOINT === '1' && isExactLocalLoopbackHost(targetHost);
  if (!targetIsTypesafe && !allowLegacyLoopback) {
    return {
      provider: 'typesafe',
      required: true,
      key: null,
      configured: false,
      present: false,
      source: 'Blocked (refused to send TypeSafe key to non-typesafe.ai host)',
    };
  }

  const ts = resolveTypesafeApiKeyInternal();
  return {
    provider: 'typesafe',
    required: true,
    key: ts.key,
    configured: Boolean(ts.key),
    present: Boolean(ts.key),
    source: ts.key ? ts.source : 'Not configured',
  };
}

export function hasApiKey(config = null) {
  const activeCfg = config || loadConfig();
  if (isSelfHostedProvider(activeCfg)) return true;
  return Boolean(resolveTypesafeApiKeyInternal().key);
}

// Safe metadata-only accessor (never returns any secret value)
export function getApiKeyStatus(options = null) {
  const opts = (options && typeof options === 'object' && ('provider' in options || 'endpoint' in options))
    ? { config: options }
    : (options || {});
  const cfg = opts.config || loadConfig();
  const forceTypesafe = opts.forProvider === 'typesafe';
  if (forceTypesafe) {
    const ts = resolveTypesafeApiKeyInternal();
    return {
      provider: 'typesafe',
      required: true,
      configured: Boolean(ts.key),
      present: Boolean(ts.key),
      source: ts.key ? ts.source : 'Not configured',
    };
  }
  const auth = resolveBackendAuth(cfg, opts.endpoint || cfg.endpoint);
  return {
    provider: auth.provider,
    required: auth.required,
    configured: auth.configured,
    present: auth.present,
    source: auth.source,
  };
}

// Defense-in-depth redaction helper that scrubs active keys (both TypeSafe & self-hosted)
// without ever returning or exposing any raw secret value (and without spawning PowerShell on every log line).
export function scrubWithActiveKey(value, config = null) {
  const extraSecrets = [];
  const ts = resolveTypesafeApiKeyInternal({ allowPowerShell: false });
  if (ts.key) extraSecrets.push({ value: ts.key, label: 'TYPESAFE_KEY' });
  const sh = resolveSelfHostedApiKeyInternal(config, { allowPowerShell: false });
  if (sh.key) extraSecrets.push({ value: sh.key, label: 'SELF_HOSTED_KEY' });
  if (typeof value === 'string') return redactText(value, { extraSecrets });
  return redactDeep(value, { extraSecrets });
}

function writeCredentialField(field, cleanValue, extraMeta = {}) {
  const credPath = getCredentialsPath();
  const dir = path.dirname(credPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(dir, 0o700); } catch { /* best-effort */ }
  }
  const existing = readCredentialFileData();
  const next = {
    ...existing,
    [field]: cleanValue,
    ...extraMeta,
  };
  fs.writeFileSync(credPath, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(credPath, 0o600); } catch { /* best-effort */ }
  }
  return credPath;
}

function saveKeyToMacKeychain(clean, { service, account, credField }) {
  // Pass key over stdin via `security -i` so the secret NEVER appears in `ps` argv listings.
  // Check stderr & read-back because `security -i` often exits 0 on EOF even when a subcommand fails.
  const quotedKey = clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const stdinCmd = `add-generic-password -U -s ${service} -a ${account} -w "${quotedKey}"\n`;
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
  const verified = readMacKeychainKey({ service, account });
  if (!verified || verified.key !== clean) {
    throw new Error('macOS Keychain did not return the saved key on verification. Unlock Keychain or save to ~/.slopgap/credentials.json (0600).');
  }
  const credPath = getCredentialsPath();
  if (fs.existsSync(credPath)) {
    try {
      writeCredentialField(credField, '', { migrated_to: `macOS Keychain (${service})`, updated_at: new Date().toISOString() });
    } catch { /* best-effort */ }
  }
  clearKeyCache();
  clearRuntimeSecretsCache();
  return { storedIn: `macOS Keychain (${service})` };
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
    return saveKeyToMacKeychain(clean, {
      service: 'slopgap-typesafe',
      account: 'typesafe_api_key',
      credField: 'api_key',
    });
  }
  const credPath = writeCredentialField('api_key', clean, { saved_at: new Date().toISOString() });
  clearKeyCache();
  clearRuntimeSecretsCache();
  return { storedIn: credPath };
}

export function saveSelfHostedApiKeyLocally(rawKey, { useMacKeychain = false } = {}) {
  const clean = String(rawKey || '').trim();
  if (!clean || clean.length < 8) {
    throw new Error('Self-hosted API key looks too short (minimum 8 characters). To remove a saved key, use clearSelfHostedApiKey().');
  }
  if (/[\x00-\x1f\x7f]/.test(clean)) {
    throw new Error('API key must be a single line with no control characters.');
  }
  if (useMacKeychain && process.platform === 'darwin') {
    return saveKeyToMacKeychain(clean, {
      service: 'slopgap-self-hosted',
      account: 'self_hosted_api_key',
      credField: 'self_hosted_api_key',
    });
  }
  const credPath = writeCredentialField('self_hosted_api_key', clean, { self_hosted_saved_at: new Date().toISOString() });
  clearKeyCache();
  clearRuntimeSecretsCache();
  return { storedIn: `${credPath} (self_hosted_api_key)` };
}

export function clearSelfHostedApiKey() {
  const credPath = getCredentialsPath();
  if (fs.existsSync(credPath)) {
    writeCredentialField('self_hosted_api_key', '', { self_hosted_updated_at: new Date().toISOString() });
  }
  if (process.platform === 'darwin') {
    try {
      spawnSync('security', ['delete-generic-password', '-s', 'slopgap-self-hosted', '-a', 'self_hosted_api_key'], {
        stdio: 'ignore',
        timeout: 5000,
      });
    } catch { /* best-effort if absent */ }
  }
  clearKeyCache();
  clearRuntimeSecretsCache();
  return { cleared: true };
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

// =========================================================================
// Wire Protocol Helpers: /v1/systemone (TypeSafe) & /v1/decisions (OpenAI/Gateway)
// =========================================================================

export function inferWireFormat(endpoint, apiFormat = 'auto', provider = 'typesafe') {
  const prov = normalizeProvider(provider);
  if (prov === 'typesafe') return 'systemone';
  const fmt = normalizeApiFormat(apiFormat);
  if (fmt === 'systemone' || fmt === 'decisions') return fmt;
  const cached = negotiatedFormatCache.get(String(endpoint || ''));
  if (cached === 'systemone' || cached === 'decisions') return cached;
  try {
    const u = new URL(String(endpoint || ''));
    if (/\/decisions\/?$/i.test(u.pathname)) return 'decisions';
  } catch { /* default to systemone */ }
  return 'systemone';
}

function renderStructuredValue(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) {
    const rendered = val.map((item) => renderStructuredValue(item)).filter(Boolean);
    return rendered.join('; ');
  }
  if (typeof val === 'object') {
    const parts = [];
    const seen = new Set();
    const pushField = (key, label = null) => {
      if (!(key in val) || val[key] === null || val[key] === undefined) return;
      seen.add(key);
      const txt = renderStructuredValue(val[key]);
      if (!txt) return;
      parts.push(label ? `${label}: ${txt}` : txt);
    };
    // Preserve high-salience System One fields in clean reading order
    pushField('question', null);
    pushField('what', null);
    pushField('required_ask', 'Required ask');
    pushField('focus', 'Focus');
    pushField('authority_boundary', 'Authority boundary');
    pushField('examples', 'Examples');
    pushField('not_for', 'Not for');
    for (const [k, v] of Object.entries(val)) {
      if (seen.has(k) || v === null || v === undefined) continue;
      const txt = renderStructuredValue(v);
      if (txt) parts.push(`${k}: ${txt}`);
    }
    return parts.join('\n');
  }
  return String(val);
}

// Losslessly flattens rich JSON criteria objects ({ what, examples, not_for }) to strings
// for self-hosted /v1/systemone servers whose parser expects string-only criteria values
// (e.g. Ollama's Go `decision/systemone.go` unmarshaling `*string` for noul/choice/score criteria).
// NEVER used for TypeSafe Cloud JEV or Ollaya (which accept native structured JSON).
export function flattenSystemOneCriteria(questions) {
  const out = {};
  for (const [qId, q] of Object.entries(questions || {})) {
    if (!q || typeof q !== 'object') {
      out[qId] = q;
      continue;
    }
    const copy = { ...q };
    const t = String(q.type || 'noul').toLowerCase();
    if (t === 'noul' && q.criteria && typeof q.criteria === 'object' && !Array.isArray(q.criteria)) {
      const flat = {};
      if ('true' in q.criteria && q.criteria.true !== null && q.criteria.true !== undefined) {
        flat.true = renderStructuredValue(q.criteria.true);
      }
      if ('false' in q.criteria && q.criteria.false !== null && q.criteria.false !== undefined) {
        flat.false = renderStructuredValue(q.criteria.false);
      }
      copy.criteria = flat;
    } else if (t === 'choice' && q.criteria && typeof q.criteria === 'object' && !Array.isArray(q.criteria)) {
      const flat = {};
      for (const [k, v] of Object.entries(q.criteria)) {
        flat[k] = v === null || v === undefined ? null : renderStructuredValue(v);
      }
      copy.criteria = flat;
    } else if (t === 'score' && Array.isArray(q.criteria)) {
      copy.criteria = q.criteria.map((c) => renderStructuredValue(c));
    }
    out[qId] = copy;
  }
  return out;
}

// Detects servers (like Ollama's decision/systemone.go) that reject structured JSON objects inside `criteria`.
export function detectStringOnlyCriteriaError(status, responseText) {
  if (status !== 400 && status !== 422) return false;
  const txt = String(responseText || '');
  return /noul criteria must be an object of true\/false descriptions/i.test(txt)
    || /noul descriptions must be strings/i.test(txt)
    || /choice criteria must map option keys to descriptions/i.test(txt)
    || /score criteria must be an array of descriptions/i.test(txt)
    || /score descriptions must be strings/i.test(txt)
    || /cannot unmarshal object into Go.*(?:criteria|string)/i.test(txt);
}

// Translates SlopGap's canonical TypeSafe System One request ({ model, state, questions })
// into the OpenAI / LiteLLM / Bifrost POST /v1/decisions wire schema ({ model, input, questions: [...] }),
// preserving every structured instruction, authority_boundary, criteria.true/false, not_for, and example losslessly.
export function toDecisionsRequest({ model, state, questions }) {
  const input = typeof state === 'string' ? state : JSON.stringify(state);
  const questionList = [];

  for (const [name, q] of Object.entries(questions || {})) {
    if (!q || typeof q !== 'object') continue;
    const rawType = String(q.type || 'noul').toLowerCase();
    const baseInstr = renderStructuredValue(q.instructions);

    if (rawType === 'noul' || rawType === 'predicate') {
      const blocks = [];
      if (baseInstr) blocks.push(baseInstr);
      if (q.criteria && typeof q.criteria === 'object') {
        const trueTxt = renderStructuredValue(q.criteria.true);
        const falseTxt = renderStructuredValue(q.criteria.false);
        if (trueTxt) blocks.push(`True when: ${trueTxt}`);
        if (falseTxt) blocks.push(`False when: ${falseTxt}`);
      }
      questionList.push({
        type: 'predicate',
        name,
        instructions: blocks.join('\n') || name,
      });
    } else if (rawType === 'choice') {
      let choices = [];
      if (Array.isArray(q.criteria)) {
        choices = q.criteria.map((c) => {
          if (c && typeof c === 'object' && 'value' in c) {
            const desc = renderStructuredValue(c.description);
            return desc ? { value: c.value, description: desc } : { value: c.value };
          }
          return { value: String(c) };
        });
      } else if (q.criteria && typeof q.criteria === 'object') {
        choices = Object.entries(q.criteria).map(([optKey, optDesc]) => {
          const desc = renderStructuredValue(optDesc);
          return desc ? { value: optKey, description: desc } : { value: optKey };
        });
      }
      questionList.push({
        type: 'choice',
        name,
        instructions: baseInstr || name,
        choices,
      });
    } else if (rawType === 'score') {
      const criteriaArr = Array.isArray(q.criteria) ? q.criteria : [];
      const levels = criteriaArr.map((lvlDesc, idx) => {
        const desc = renderStructuredValue(lvlDesc);
        return desc ? { label: String(idx), description: desc } : { label: String(idx) };
      });
      questionList.push({
        type: 'score',
        name,
        instructions: baseInstr || name,
        levels,
      });
    } else {
      questionList.push({
        type: rawType,
        name,
        instructions: baseInstr || name,
      });
    }
  }

  return { model, input, questions: questionList };
}

function clampProbability(raw, label) {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    const err = new Error(`Malformed decision probability for "${label}": expected finite number, got ${String(raw)}`);
    err.kind = 'malformed_response';
    err.permanent = false;
    throw err;
  }
  if (raw < -0.005 || raw > 1.005) {
    const err = new Error(`Out-of-range decision probability for "${label}": ${raw}`);
    err.kind = 'malformed_response';
    err.permanent = false;
    throw err;
  }
  return Math.max(0, Math.min(1, raw));
}

function computeNormalizedConfidence(probMap) {
  const vals = Object.values(probMap || {}).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (vals.length < 2) return 0;
  const pMax = Math.max(...vals);
  const k = vals.length;
  return Math.max(0, Math.min(1, ((k * pMax) - 1) / (k - 1)));
}

function makeMalformedError(message) {
  const err = new Error(message);
  err.kind = 'malformed_response';
  err.permanent = false;
  return err;
}

function buildScoreLabelIndexMap(levelCriteria = []) {
  const map = new Map();
  if (!Array.isArray(levelCriteria)) return map;
  levelCriteria.forEach((c, idx) => {
    map.set(String(idx), String(idx));
    const rendered = renderStructuredValue(c);
    if (rendered) {
      map.set(rendered.toLowerCase(), String(idx));
      const prefix = rendered.split(':')[0].trim();
      if (prefix && prefix.length <= 60) map.set(prefix.toLowerCase(), String(idx));
    }
    if (c && typeof c === 'object') {
      if (typeof c.label === 'string' && c.label.trim()) map.set(c.label.trim().toLowerCase(), String(idx));
      if (typeof c.name === 'string' && c.name.trim()) map.set(c.name.trim().toLowerCase(), String(idx));
    }
  });
  return map;
}

function assertProbabilityDistributionSum(probMap, label) {
  const vals = Object.values(probMap || {});
  if (vals.length < 2) return;
  const sum = vals.reduce((acc, v) => acc + v, 0);
  if (!Number.isFinite(sum) || sum < 0.95 || sum > 1.05) {
    throw makeMalformedError(`Uncalibrated / unnormalized probability distribution for "${label}" (sum=${Number.isFinite(sum) ? sum.toFixed(4) : sum}, expected ~1.0).`);
  }
}

function normalizeProbabilitiesMap(rawProbs, label, { scoreMode = false, levelCount = 0, levelCriteria = [] } = {}) {
  const out = {};
  const labelIndexMap = scoreMode ? buildScoreLabelIndexMap(levelCriteria) : null;
  if (Array.isArray(rawProbs)) {
    rawProbs.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') {
        throw makeMalformedError(`Malformed probability array entry at "${label}[${idx}]": expected object.`);
      }
      const p = clampProbability(entry.probability, `${label}[${idx}]`);
      let key;
      if (scoreMode) {
        if (typeof entry.value === 'number' && Number.isFinite(entry.value)) key = String(Math.round(entry.value));
        else if (typeof entry.value === 'string' && /^\d+$/.test(entry.value.trim())) key = entry.value.trim();
        else if (typeof entry.label === 'string' && /^\d+$/.test(entry.label.trim())) key = entry.label.trim();
        else if (typeof entry.label === 'string' && labelIndexMap?.has(entry.label.trim().toLowerCase())) {
          key = labelIndexMap.get(entry.label.trim().toLowerCase());
        } else {
          key = String(idx);
        }
      } else if (entry.value !== undefined && entry.value !== null) {
        key = String(entry.value);
      } else if (entry.label !== undefined && entry.label !== null) {
        key = String(entry.label);
      } else {
        key = String(idx);
      }
      out[key] = p;
    });
    if (scoreMode && levelCount > 0) {
      if (!('0' in out) && String(levelCount) in out) {
        throw makeMalformedError(`1-indexed score probabilities detected for "${label}" (expected 0-indexed levels 0..${levelCount - 1}).`);
      }
      for (const k of Object.keys(out)) {
        const n = Number(k);
        if (!/^\d+$/.test(k) || !Number.isInteger(n) || n < 0 || n >= levelCount) {
          throw makeMalformedError(`Invalid score level key "${k}" for "${label}" (expected 0..${levelCount - 1}).`);
        }
      }
      for (let i = 0; i < levelCount; i++) {
        if (!(String(i) in out)) out[String(i)] = 0;
      }
    }
    return out;
  }
  if (rawProbs && typeof rawProbs === 'object') {
    for (const [k, v] of Object.entries(rawProbs)) {
      const p = clampProbability(v, `${label}.${k}`);
      if (scoreMode) {
        const rawKey = String(k).trim();
        let mappedKey = null;
        if (/^\d+$/.test(rawKey)) {
          mappedKey = rawKey;
        } else if (labelIndexMap?.has(rawKey.toLowerCase())) {
          mappedKey = labelIndexMap.get(rawKey.toLowerCase());
        } else {
          throw makeMalformedError(`Unrecognized non-numeric score level key "${k}" in probabilities for "${label}".`);
        }
        out[mappedKey] = p;
      } else {
        out[String(k)] = p;
      }
    }
    if (scoreMode && levelCount > 0 && Object.keys(out).length > 0) {
      if (!('0' in out) && String(levelCount) in out) {
        throw makeMalformedError(`1-indexed score probabilities detected for "${label}" (expected 0-indexed levels 0..${levelCount - 1}).`);
      }
      for (const k of Object.keys(out)) {
        const n = Number(k);
        if (!/^\d+$/.test(k) || !Number.isInteger(n) || n < 0 || n >= levelCount) {
          throw makeMalformedError(`Invalid score level key "${k}" for "${label}" (expected 0..${levelCount - 1}).`);
        }
      }
    }
    return out;
  }
  return out;
}

function normalizeUsageObject(rawUsage) {
  const u = (rawUsage && typeof rawUsage === 'object') ? rawUsage : {};
  const inputTokens = Number(u.input_tokens ?? u.prompt_tokens ?? 0);
  const outputTokens = Number(u.output_tokens ?? u.completion_tokens ?? 0);
  return {
    input_tokens: Number.isFinite(inputTokens) && inputTokens >= 0 ? inputTokens : 0,
    output_tokens: Number.isFinite(outputTokens) && outputTokens >= 0 ? outputTokens : 0,
  };
}

function extractAllowedChoiceKeys(sentQ) {
  if (!sentQ || !sentQ.criteria) return null;
  const allowed = new Set();
  if (Array.isArray(sentQ.criteria)) {
    for (const c of sentQ.criteria) {
      if (c && typeof c === 'object' && 'value' in c) allowed.add(String(c.value));
      else if (c !== null && c !== undefined) allowed.add(String(c));
    }
  } else if (typeof sentQ.criteria === 'object') {
    for (const k of Object.keys(sentQ.criteria)) allowed.add(String(k));
  }
  return allowed.size > 0 ? allowed : null;
}

function parseBinaryAnswerBool(rawAnswer) {
  if (typeof rawAnswer === 'boolean') return rawAnswer;
  if (typeof rawAnswer === 'string') {
    const low = rawAnswer.trim().toLowerCase();
    if (low === 'yes' || low === 'true') return true;
    if (low === 'no' || low === 'false') return false;
  }
  return null;
}

function normalizeSingleAnswer(qId, sentQ, rawAns) {
  if (!rawAns || typeof rawAns !== 'object') {
    throw makeMalformedError(`Missing or invalid answer for question "${qId}"`);
  }
  const ansType = String(rawAns.type || '').toLowerCase();
  if (ansType === 'refusal') {
    const err = new Error(`Decision model refused to answer question "${qId}" (never treated as clean/no).`);
    err.kind = 'refusal';
    err.permanent = false;
    throw err;
  }
  const expectedType = String(sentQ?.type || ansType || 'noul').toLowerCase();

  if (expectedType === 'noul' || expectedType === 'predicate') {
    // 1. Canonical TypeSafe `noul` field (always P(true))
    if (rawAns.noul !== undefined && rawAns.noul !== null) {
      return { type: 'noul', noul: clampProbability(rawAns.noul, qId) };
    }
    // 2. Explicit binary distribution map (probabilities / distribution / probs)
    const rawBinDist = rawAns.probabilities ?? rawAns.distribution ?? rawAns.probs;
    if (rawBinDist && typeof rawBinDist === 'object') {
      const distMap = normalizeProbabilitiesMap(rawBinDist, qId, { scoreMode: false });
      const lowerMap = {};
      for (const [k, v] of Object.entries(distMap)) lowerMap[k.trim().toLowerCase()] = v;
      const pTrue = lowerMap.true ?? lowerMap.yes;
      const pFalse = lowerMap.false ?? lowerMap.no;
      if (typeof pTrue === 'number') {
        if (typeof pFalse === 'number' && (pTrue + pFalse < 0.95 || pTrue + pFalse > 1.05)) {
          throw makeMalformedError(`Uncalibrated binary probabilities for "${qId}" (true+false=${(pTrue + pFalse).toFixed(4)}).`);
        }
        return { type: 'noul', noul: pTrue };
      }
      if (typeof pFalse === 'number') {
        return { type: 'noul', noul: Math.max(0, Math.min(1, 1 - pFalse)) };
      }
    }
    // 3. Explicit { yes, no } top-level numeric fields
    if (typeof rawAns.yes === 'number') {
      const pYes = clampProbability(rawAns.yes, `${qId}.yes`);
      if (typeof rawAns.no === 'number') {
        const pNo = clampProbability(rawAns.no, `${qId}.no`);
        if (pYes + pNo < 0.95 || pYes + pNo > 1.05) {
          throw makeMalformedError(`Uncalibrated yes/no probabilities for "${qId}" (sum=${(pYes + pNo).toFixed(4)}).`);
        }
      }
      return { type: 'noul', noul: pYes };
    }
    // 4. Scalar probability / predicate / p with cross-check against `answer` to prevent P(answer) vs P(true) inversion!
    const rawProb = rawAns.probability ?? rawAns.predicate ?? rawAns.p;
    let p = clampProbability(rawProb, qId);
    const ansBool = parseBinaryAnswerBool(rawAns.answer);
    if (ansBool === false && p > 0.505) {
      // Unambiguously P(chosen_answer="no") rather than P(true) — convert cleanly to P(true)
      p = Math.max(0, Math.min(1, 1 - p));
    } else if (ansBool === true && p < 0.495) {
      throw makeMalformedError(`Contradictory binary answer for "${qId}": answer="${rawAns.answer}" with probability=${p}.`);
    }
    return { type: 'noul', noul: p };
  }

  if (expectedType === 'choice') {
    const rawDist = rawAns.probabilities ?? rawAns.distribution ?? rawAns.probs;
    const probabilities = normalizeProbabilitiesMap(rawDist, qId, { scoreMode: false });
    const rawChosen = rawAns.choice ?? rawAns.selected ?? rawAns.answer;
    let chosen = rawChosen !== undefined && rawChosen !== null ? String(rawChosen) : '';
    if (!chosen && Object.keys(probabilities).length) {
      chosen = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0];
    }
    if (!chosen) {
      throw makeMalformedError(`Missing choice value in answer for "${qId}"`);
    }
    const allowedKeys = extractAllowedChoiceKeys(sentQ);
    if (allowedKeys && !allowedKeys.has(chosen)) {
      throw makeMalformedError(`Unrecognized choice "${chosen}" in answer for "${qId}" (allowed: ${[...allowedKeys].join(', ')}).`);
    }
    if (!(chosen in probabilities) && typeof rawAns.probability === 'number' && Number.isFinite(rawAns.probability)) {
      probabilities[chosen] = clampProbability(rawAns.probability, `${qId}.${chosen}`);
    }
    if (!(chosen in probabilities)) {
      throw makeMalformedError(`Missing probability for chosen option "${chosen}" in answer for "${qId}".`);
    }
    assertProbabilityDistributionSum(probabilities, qId);
    const confidence = (typeof rawAns.confidence === 'number' && Number.isFinite(rawAns.confidence))
      ? clampProbability(rawAns.confidence, `${qId}.confidence`)
      : computeNormalizedConfidence(probabilities);
    return {
      type: 'choice',
      choice: chosen,
      confidence,
      probabilities,
    };
  }

  if (expectedType === 'score') {
    const levelCriteria = Array.isArray(sentQ?.criteria) ? sentQ.criteria : [];
    const rawDist = rawAns.probabilities ?? rawAns.distribution ?? rawAns.probs;
    const probabilities = normalizeProbabilitiesMap(rawDist, qId, {
      scoreMode: true,
      levelCount: levelCriteria.length,
      levelCriteria,
    });
    const probEntries = Object.entries(probabilities);
    if (probEntries.length > 0) {
      assertProbabilityDistributionSum(probabilities, qId);
    }
    let scoreVal;
    if (rawAns.score !== undefined && rawAns.score !== null) {
      if (typeof rawAns.score !== 'number' || !Number.isFinite(rawAns.score)) {
        throw makeMalformedError(`Invalid non-numeric/non-finite score for "${qId}": ${rawAns.score}`);
      }
      scoreVal = rawAns.score;
    } else if (probEntries.length) {
      scoreVal = probEntries.reduce((acc, [k, p]) => acc + Number(k) * p, 0);
    } else {
      throw makeMalformedError(`Missing numeric score in answer for "${qId}"`);
    }
    if (levelCriteria.length >= 2) {
      const maxLevel = levelCriteria.length - 1;
      if (scoreVal < -0.005 || scoreVal > maxLevel + 0.005) {
        throw makeMalformedError(`Out-of-range score for "${qId}": ${scoreVal} (expected 0..${maxLevel}).`);
      }
      scoreVal = Math.max(0, Math.min(maxLevel, scoreVal));
    } else if (scoreVal < -0.005) {
      throw makeMalformedError(`Negative score for "${qId}": ${scoreVal}.`);
    }
    const confidence = (typeof rawAns.confidence === 'number' && Number.isFinite(rawAns.confidence))
      ? clampProbability(rawAns.confidence, `${qId}.confidence`)
      : computeNormalizedConfidence(probabilities);
    let legend = (rawAns.legend && typeof rawAns.legend === 'object') ? rawAns.legend : null;
    if (!legend && levelCriteria.length) {
      legend = {};
      levelCriteria.forEach((c, idx) => { legend[String(idx)] = renderStructuredValue(c); });
    }
    return {
      type: 'score',
      score: scoreVal,
      confidence,
      ...(legend ? { legend } : {}),
      probabilities,
    };
  }

  return rawAns;
}

// Normalizes OpenAI / LiteLLM / Bifrost /v1/decisions response back into SlopGap's canonical System One map.
export function fromDecisionsResponse(data, sentQuestions = {}, fallbackModel = '') {
  if (!data || typeof data !== 'object') {
    throw makeMalformedError('Malformed /v1/decisions response: expected JSON object.');
  }
  if (data.error) {
    const errText = typeof data.error === 'string' ? data.error : (data.error.message || JSON.stringify(data.error));
    throw makeMalformedError(`/v1/decisions returned HTTP 200 error payload: ${String(errText).slice(0, 200)}`);
  }
  const qIds = Object.keys(sentQuestions || {});
  const rawById = new Map();

  if (Array.isArray(data.answers)) {
    if (qIds.length > 0 && data.answers.length !== qIds.length) {
      throw makeMalformedError(`/v1/decisions returned ${data.answers.length} answers for ${qIds.length} questions.`);
    }
    data.answers.forEach((ans, idx) => {
      const ansName = (ans && typeof ans.name === 'string' && ans.name.trim()) ? ans.name.trim() : qIds[idx];
      if (ansName) rawById.set(ansName, ans);
    });
  } else if (data.answers && typeof data.answers === 'object') {
    for (const [k, v] of Object.entries(data.answers)) rawById.set(k, v);
  } else {
    throw makeMalformedError('Malformed /v1/decisions response: missing "answers" array or object.');
  }

  const normalizedAnswers = {};
  for (const qId of qIds) {
    if (!rawById.has(qId)) {
      throw makeMalformedError(`/v1/decisions response omitted answer for question "${qId}".`);
    }
    normalizedAnswers[qId] = normalizeSingleAnswer(qId, sentQuestions[qId], rawById.get(qId));
  }
  // If sentQuestions was empty (synthetic edge), still normalize any returned entries
  if (qIds.length === 0) {
    for (const [k, v] of rawById.entries()) {
      normalizedAnswers[k] = normalizeSingleAnswer(k, null, v);
    }
  }

  return {
    model: data.model || fallbackModel,
    answers: normalizedAnswers,
    usage: normalizeUsageObject(data.usage),
    responseId: typeof data.id === 'string' ? data.id : null,
  };
}

// Normalizes TypeSafe / Ollaya / Ollama / sys1 / vLLM /v1/systemone responses into SlopGap's canonical shape.
export function normalizeSystemOneResponse(data, sentQuestions = {}, fallbackModel = '') {
  if (!data || typeof data !== 'object') {
    throw makeMalformedError('Malformed /v1/systemone response: expected JSON object.');
  }
  if (data.error) {
    const errText = typeof data.error === 'string' ? data.error : (data.error.message || JSON.stringify(data.error));
    throw makeMalformedError(`/v1/systemone returned HTTP 200 error payload: ${String(errText).slice(0, 200)}`);
  }
  if (Array.isArray(data.answers)) {
    return fromDecisionsResponse(data, sentQuestions, fallbackModel);
  }
  if (!data.answers || typeof data.answers !== 'object') {
    throw makeMalformedError('Malformed /v1/systemone response: missing "answers" object.');
  }
  const qIds = Object.keys(sentQuestions || {});
  const normalizedAnswers = {};
  if (qIds.length > 0) {
    for (const qId of qIds) {
      if (!(qId in data.answers)) {
        throw makeMalformedError(`/v1/systemone response omitted answer for question "${qId}".`);
      }
      normalizedAnswers[qId] = normalizeSingleAnswer(qId, sentQuestions[qId], data.answers[qId]);
    }
  } else {
    for (const [k, v] of Object.entries(data.answers)) {
      normalizedAnswers[k] = normalizeSingleAnswer(k, null, v);
    }
  }
  return {
    model: data.model || fallbackModel,
    answers: normalizedAnswers,
    usage: normalizeUsageObject(data.usage),
    responseId: typeof data.id === 'string' ? data.id : null,
  };
}

// Detects 1-shot schema mismatch when api_format='auto' on self-hosted endpoints:
// e.g. Ollaya serves TypeSafe System One schema on /v1/decisions (returns 422 "state: Field required"),
// whereas LiteLLM/Bifrost/OpenAI serve OpenAI Decisions schema on /v1/decisions (returns 400/422 "input is required").
export function detectWireFormatMismatch(status, responseText, attemptedFormat) {
  if (status !== 400 && status !== 422) return null;
  const txt = String(responseText || '');
  if (attemptedFormat === 'decisions') {
    if (
      /["']?state["']?\s*[: ]*(?:field required|is required|missing)/i.test(txt)
      || /(?:missing|required)[^.\n]{0,40}["']state["']/i.test(txt)
      || /"loc"\s*:\s*\[\s*"body"\s*,\s*"state"\s*\]/i.test(txt)
      || /"loc"\s*:\s*\[\s*"body"\s*,\s*"questions"\s*\][^}]*(?:object|dict|map)/i.test(txt)
      || /questions.*(?:must be|should be|expected).*(?:object|dict|map)/i.test(txt)
      || /cannot unmarshal array[^\n]{0,120}(?:questions|orderedmap|map)/i.test(txt)
      || /(?:unknown|unexpected|unrecognized)[^.\n]{0,40}["']input["']/i.test(txt)
    ) {
      return 'systemone';
    }
  } else if (attemptedFormat === 'systemone') {
    if (
      /state is not part of/i.test(txt)
      || /["']?input["']?\s*[: ]*(?:field required|is required|missing)/i.test(txt)
      || /(?:missing|required)[^.\n]{0,40}["']input["']/i.test(txt)
      || /"loc"\s*:\s*\[\s*"body"\s*,\s*"input"\s*\]/i.test(txt)
      || /questions.*(?:must be|should be|expected).*(?:array|list)/i.test(txt)
      || /cannot unmarshal object[^\n]{0,120}(?:questions|slice|array)/i.test(txt)
      || /(?:unknown|unexpected|unrecognized)[^.\n]{0,40}["']state["']/i.test(txt)
      || /unsupported.*type.*["']?noul["']?/i.test(txt)
    ) {
      return 'decisions';
    }
  }
  return null;
}

// Detects server-side per-request question-count caps (e.g. Ollama's "questions must contain 1–64 fields").
export function detectQuestionLimitError(status, responseText, questionCount) {
  if ((status !== 400 && status !== 422) || questionCount <= 1) return null;
  const txt = String(responseText || '');
  const rangeMatch = txt.match(/questions\s+must\s+contain\s+\d+\s*[–-]\s*(\d+)/i)
    || txt.match(/(?:max(?:imum)?|at most|up to|limit(?:ed)? to)\s+(\d+)\s+questions/i)
    || txt.match(/questions[^.\n]{0,40}max(?:_items|_length|imum)?[\s:=]+(\d+)/i);
  if (rangeMatch) {
    const cap = Math.floor(Number(rangeMatch[1]));
    if (Number.isFinite(cap) && cap >= 1 && cap < questionCount) return cap;
  }
  if (/too many questions|max[_ ]?questions|question[s]? (?:count |batch )?limit/i.test(txt)) {
    return Math.max(1, Math.min(32, Math.floor(questionCount / 2)));
  }
  return null;
}

// Splits a questions map into bounded chunks while keeping consecutive `${base}__p0`/`__p1`/`__p2` trio groups together when groupSize <= maxPerCall.
export function chunkQuestionsMap(questions, maxPerCall) {
  const entries = Object.entries(questions || {});
  const cap = Math.floor(Number(maxPerCall) || 0);
  if (!cap || cap < 1 || entries.length <= cap) return [questions || {}];

  const trioBase = (k) => {
    const m = String(k || '').match(/^(.+)__p[012]$/);
    return m ? m[1] : null;
  };

  const chunks = [];
  let i = 0;
  while (i < entries.length) {
    let end = Math.min(entries.length, i + cap);
    if (cap >= 2 && end < entries.length) {
      const nextBase = trioBase(entries[end][0]);
      if (nextBase) {
        // Walk back to the start of this trio group if it was split across the boundary
        let splitStart = end;
        while (splitStart > i && trioBase(entries[splitStart - 1][0]) === nextBase) {
          splitStart--;
        }
        if (splitStart > i && splitStart < end) {
          end = splitStart;
        }
      }
    }
    const chunk = {};
    for (let j = i; j < end; j++) chunk[entries[j][0]] = entries[j][1];
    chunks.push(chunk);
    i = end;
  }
  return chunks;
}

function isContextExceededResponse(status, text) {
  if (status === 413) return true;
  if (status !== 400 && status !== 422) return false;
  return /max_tokens_exceeded|STATE_TRUNCATED|INPUT_TOO_LONG|context_length_exceeded|context window|exceeds.*context|state.*too long|64\s*KiB|payload too large|request(?: body)? too large/i.test(String(text || ''));
}

export function recordSpendEvent({
  source = 'poll',
  harness = 'unknown',
  model = DEFAULT_TYPESAFE_MODEL,
  inputTokens = 0,
  outputTokens = 0,
  latencyMs = 0,
  requestId = null,
  usedLongContext = false,
  callId = '',
  provider = null,
  wireFormat = null,
  config = null,
}) {
  const cfg = config || loadConfig();
  const rate = getEffectiveSpendRateUsd(cfg);
  const costUsd = (Number(inputTokens || 0) / 1e6) * rate;
  const row = {
    ts: new Date().toISOString(),
    source,
    harness,
    call_id: callId,
    provider: provider || normalizeProvider(cfg.provider),
    ...(wireFormat ? { wire_format: wireFormat } : {}),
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

function normalizeModelsList(data) {
  const raw = Array.isArray(data?.models)
    ? data.models
    : Array.isArray(data?.data)
      ? data.data
      : [];
  return raw
    .map((m) => {
      if (typeof m === 'string') return { name: m, id: m, release_date: null, description: null };
      if (!m || typeof m !== 'object') return null;
      const name = String(m.name || m.id || m.model || '').trim();
      if (!name) return null;
      return {
        name,
        id: String(m.id || name),
        release_date: m.release_date || null,
        description: m.description || null,
      };
    })
    .filter(Boolean);
}

function modelMatchesCatalog(activeModel, models) {
  const want = String(activeModel || '').trim().toLowerCase();
  if (!want || !models.length) return true;
  const wantBase = want.replace(/:latest$/, '');
  return models.some((m) => {
    const n = String(m.name || '').toLowerCase();
    const id = String(m.id || '').toLowerCase();
    return n === want || id === want || n.replace(/:latest$/, '') === wantBase || id.replace(/:latest$/, '') === wantBase;
  });
}

async function runConnectivityProbe({ endpoint, model, config, timeoutMs }) {
  const res = await callJev({
    state: { ping: 'slopgap connectivity check' },
    questions: {
      connectivity_ping: {
        type: 'noul',
        instructions: 'Does `ping` say slopgap connectivity check?',
        criteria: {
          true: { what: '`ping` states slopgap connectivity check.' },
          false: { what: '`ping` states something unrelated.' },
        },
      },
    },
    model,
    endpoint,
    timeoutMs,
    maxRetries: 0,
    config,
    spendMeta: { record: false },
  });
  return {
    ok: true,
    model: res.model,
    wireFormat: res.wireFormat,
    latencyMs: res.latencyMs,
    requestId: res.requestId,
    noul: res.answers?.connectivity_ping?.noul ?? null,
  };
}

export async function checkAccountStatus({ timeoutMs = 10000, respectSpendOff = false, probe = false, config = null } = {}) {
  const cfg = config || loadConfig();
  const provider = normalizeProvider(cfg.provider);
  const selfHosted = provider === 'self_hosted';
  const activeModel = getDefaultModel(cfg);
  if (cfg.config_error) {
    return {
      connected: false,
      status: 'CONFIG_ERROR',
      provider,
      apiFormat: normalizeApiFormat(cfg.api_format),
      wireFormat: null,
      httpStatus: null,
      latencyMs: 0,
      requestId: null,
      models: [],
      activeModel,
      endpoint: '',
      keySource: 'Blocked (config_error)',
      preset: cfg.preset,
      message: cfg.config_error,
    };
  }
  let endpoint;
  try {
    endpoint = getDefaultEndpoint(cfg);
  } catch (e) {
    return {
      connected: false,
      status: 'INVALID_ENDPOINT',
      provider,
      apiFormat: normalizeApiFormat(cfg.api_format),
      wireFormat: null,
      httpStatus: null,
      latencyMs: 0,
      requestId: null,
      models: [],
      activeModel,
      endpoint: cfg.endpoint || DEFAULT_TYPESAFE_ENDPOINT,
      keySource: getApiKeyStatus({ config: cfg }).source,
      preset: cfg.preset,
      message: e.message,
    };
  }
  const modelsUrl = deriveModelsUrl(endpoint);
  if (!modelsUrl) {
    return {
      connected: false,
      status: 'INVALID_ENDPOINT',
      provider,
      apiFormat: normalizeApiFormat(cfg.api_format),
      wireFormat: null,
      httpStatus: null,
      latencyMs: 0,
      requestId: null,
      models: [],
      activeModel,
      endpoint,
      keySource: getApiKeyStatus({ config: cfg }).source,
      preset: cfg.preset,
      message: `Could not derive /models URL from endpoint "${endpoint}".`,
    };
  }
  const auth = resolveBackendAuth(cfg, endpoint);
  if (auth.blockedReason) {
    return {
      connected: false,
      status: 'AUTH_BLOCKED',
      provider,
      apiFormat: normalizeApiFormat(cfg.api_format),
      wireFormat: inferWireFormat(endpoint, cfg.api_format, provider),
      httpStatus: null,
      latencyMs: 0,
      requestId: null,
      models: [],
      activeModel,
      endpoint,
      keySource: auth.source,
      preset: cfg.preset,
      message: auth.blockedReason,
    };
  }
  const effectiveTimeoutMs = selfHosted && timeoutMs === 10000 && cfg.request_timeout_ms > 0
    ? Math.min(cfg.request_timeout_ms, 30000)
    : timeoutMs;

  if (respectSpendOff && isJevOff(cfg)) {
    return {
      connected: false,
      status: 'JEV_OFF',
      provider,
      apiFormat: normalizeApiFormat(cfg.api_format),
      wireFormat: inferWireFormat(endpoint, cfg.api_format, provider),
      httpStatus: null,
      latencyMs: 0,
      requestId: null,
      models: [],
      activeModel,
      endpoint,
      keySource: auth.source,
      preset: cfg.preset,
      jevSpendLevel: 'off',
      message: 'JEV SPEND SETTING is JEV OFF (0 checks — zero outbound API calls made). Set `jev_spend_level` to very_low, low, medium, or high to re-enable live JEV checks.',
    };
  }

  if (auth.required && !auth.key) {
    return {
      connected: false,
      status: 'MISSING_KEY',
      provider,
      apiFormat: normalizeApiFormat(cfg.api_format),
      wireFormat: 'systemone',
      httpStatus: null,
      latencyMs: 0,
      requestId: null,
      models: [],
      activeModel,
      endpoint,
      keySource: 'Not configured',
      message: 'No TypeSafe API key found. Run `/slopgap setup` or the installer to connect your TypeSafe account (or configure a self-hosted engine in `/slopgap settings`).',
    };
  }

  const headers = {};
  if (auth.key) headers.authorization = `Bearer ${auth.key}`;
  const extraSecrets = auth.key ? [{ value: auth.key, label: selfHosted ? 'SELF_HOSTED_KEY' : 'TYPESAFE_KEY' }] : [];

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), effectiveTimeoutMs);
  const t0 = Date.now();
  try {
    const res = await fetch(modelsUrl, {
      method: 'GET',
      signal: ac.signal,
      redirect: 'error',
      headers,
    });
    const latencyMs = Date.now() - t0;
    const requestId = res.headers.get('x-typesafe-request-id') || res.headers.get('x-request-id') || null;
    const text = await res.text();
    clearTimeout(timer);

    if (res.ok) {
      let data = {};
      try { data = JSON.parse(text); } catch { /* ignore */ }
      const models = normalizeModelsList(data);
      let modelWarning = '';
      if (selfHosted && models.length && !modelMatchesCatalog(activeModel, models)) {
        const listed = models.slice(0, 6).map((m) => m.name).join(', ');
        modelWarning = `Configured model "${activeModel}" was not found in ${modelsUrl} (${listed}${models.length > 6 ? ', ...' : ''}). Run "--config set model <name>".`;
      }
      let probeResult = null;
      let wireFormat = inferWireFormat(endpoint, cfg.api_format, provider);
      if (probe) {
        try {
          probeResult = await runConnectivityProbe({ endpoint, model: activeModel, config: cfg, timeoutMs: Math.max(effectiveTimeoutMs, 15000) });
          wireFormat = probeResult.wireFormat || wireFormat;
        } catch (probeErr) {
          return {
            connected: false,
            status: 'PROBE_FAILED',
            provider,
            apiFormat: normalizeApiFormat(cfg.api_format),
            wireFormat,
            httpStatus: probeErr.status || res.status,
            latencyMs,
            requestId: probeErr.requestId || requestId,
            models,
            activeModel,
            endpoint,
            keySource: auth.source,
            preset: cfg.preset,
            ...(modelWarning ? { modelWarning } : {}),
            probeResult: { ok: false, error: redactText(probeErr.message, { extraSecrets }).text },
            message: `GET /v1/models succeeded, but live decision probe failed: ${redactText(probeErr.message, { extraSecrets }).text}`,
          };
        }
      }
      return {
        connected: true,
        status: 'CONNECTED',
        provider,
        apiFormat: normalizeApiFormat(cfg.api_format),
        wireFormat,
        httpStatus: res.status,
        latencyMs,
        requestId,
        models,
        activeModel,
        endpoint,
        keySource: auth.source,
        preset: cfg.preset,
        ...(modelWarning ? { modelWarning } : {}),
        ...(probeResult ? { probeResult } : {}),
        message: selfHosted
          ? `Connected to self-hosted decision server (${wireFormat}).`
          : 'Connected to TypeSafe System One API.',
      };
    }

    // Some self-hosted /v1/decisions or /v1/systemone proxies do not expose GET /v1/models (404/405).
    // Fall back to a tiny 1-question live probe against the actual decision endpoint.
    if (selfHosted && (res.status === 404 || res.status === 405)) {
      try {
        const probeResult = await runConnectivityProbe({ endpoint, model: activeModel, config: cfg, timeoutMs: Math.max(effectiveTimeoutMs, 15000) });
        return {
          connected: true,
          status: 'CONNECTED',
          provider,
          apiFormat: normalizeApiFormat(cfg.api_format),
          wireFormat: probeResult.wireFormat,
          httpStatus: 200,
          latencyMs: probeResult.latencyMs,
          requestId: probeResult.requestId || requestId,
          models: [],
          activeModel: probeResult.model || activeModel,
          endpoint,
          keySource: auth.source,
          preset: cfg.preset,
          probeResult,
          message: `Connected to self-hosted decision server via live ${probeResult.wireFormat} probe (GET ${modelsUrl} returned HTTP ${res.status}).`,
        };
      } catch (probeErr) {
        return {
          connected: false,
          status: probeErr.status === 401 || probeErr.status === 403 ? 'AUTH_FAILED' : 'API_ERROR',
          provider,
          apiFormat: normalizeApiFormat(cfg.api_format),
          wireFormat: inferWireFormat(endpoint, cfg.api_format, provider),
          httpStatus: probeErr.status || res.status,
          latencyMs: Date.now() - t0,
          requestId: probeErr.requestId || requestId,
          models: [],
          activeModel,
          endpoint,
          keySource: auth.source,
          message: `GET ${modelsUrl} returned HTTP ${res.status} and live probe to ${endpoint} failed: ${redactText(probeErr.message, { extraSecrets }).text}`,
        };
      }
    }

    if (res.status === 401 || res.status === 403) {
      return {
        connected: false,
        status: 'AUTH_FAILED',
        provider,
        apiFormat: normalizeApiFormat(cfg.api_format),
        wireFormat: inferWireFormat(endpoint, cfg.api_format, provider),
        httpStatus: res.status,
        latencyMs,
        requestId,
        models: [],
        activeModel,
        endpoint,
        keySource: auth.source,
        message: selfHosted
          ? `Self-hosted server rejected authentication (HTTP ${res.status}). Set SLOPGAP_SELF_HOSTED_API_KEY or configure "--config set self_hosted_api_key_env <ENV_VAR>".`
          : 'TypeSafe rejected the API key (HTTP 401/403). Check or regenerate your key at https://console.typesafe.ai.',
      };
    }

    return {
      connected: false,
      status: res.status === 429 ? 'RATE_LIMITED' : 'API_ERROR',
      provider,
      apiFormat: normalizeApiFormat(cfg.api_format),
      wireFormat: inferWireFormat(endpoint, cfg.api_format, provider),
      httpStatus: res.status,
      latencyMs,
      requestId,
      models: [],
      activeModel,
      endpoint,
      keySource: auth.source,
      message: `${selfHosted ? 'Self-hosted API' : 'TypeSafe API'} returned HTTP ${res.status}: ${redactText(text.slice(0, 180), { extraSecrets }).text}`,
    };
  } catch (e) {
    clearTimeout(timer);
    return {
      connected: false,
      status: e.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR',
      provider,
      apiFormat: normalizeApiFormat(cfg.api_format),
      wireFormat: inferWireFormat(endpoint, cfg.api_format, provider),
      httpStatus: null,
      latencyMs: Date.now() - t0,
      requestId: null,
      models: [],
      activeModel,
      endpoint,
      keySource: auth.source,
      message: `Could not reach ${modelsUrl}: ${redactText(e.message, { extraSecrets }).text}`,
    };
  }
}

async function executeSingleDecisionCall({
  scrubbedState,
  scrubbedQuestions,
  model,
  safeEndpoint,
  provider,
  apiFormat,
  auth,
  timeoutMs,
  maxRetries,
  longContext,
  allowLongContextFallback,
  canAutoSplitQuestions,
  activeCfg,
  spendMeta,
}) {
  const selfHosted = provider === 'self_hosted';
  const targetIsTypesafe = isTypesafeHost(new URL(safeEndpoint).hostname);
  const extraSecrets = auth.key ? [{ value: auth.key, label: selfHosted ? 'SELF_HOSTED_KEY' : 'TYPESAFE_KEY' }] : [];
  let wireFormat = inferWireFormat(safeEndpoint, apiFormat, provider);
  let flippedFormat = false;
  let useStringCriteria = Boolean(selfHosted && stringOnlyCriteriaCache.get(safeEndpoint));
  let flippedCriteria = false;
  let useLongCtx = Boolean(longContext && !selfHosted && targetIsTypesafe);
  let lastErr = null;
  const questionCount = Object.keys(scrubbedQuestions || {}).length;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const wireQuestions = (wireFormat === 'systemone' && selfHosted && useStringCriteria)
      ? flattenSystemOneCriteria(scrubbedQuestions)
      : scrubbedQuestions;
    const payloadObj = wireFormat === 'decisions'
      ? toDecisionsRequest({ model, state: scrubbedState, questions: scrubbedQuestions })
      : { model, state: scrubbedState, questions: wireQuestions };
    const body = JSON.stringify(payloadObj);

    const headers = { 'content-type': 'application/json' };
    if (auth.key) headers.authorization = `Bearer ${auth.key}`;
    if (useLongCtx && !selfHosted && targetIsTypesafe) {
      headers['TypeSafe-Danger-Zone-Long-Context'] = 'true';
    }

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const t0 = Date.now();
    try {
      const res = await fetch(safeEndpoint, { method: 'POST', signal: ac.signal, redirect: 'error', headers, body });
      const latencyMs = Date.now() - t0;
      const text = await res.text();
      clearTimeout(timer);

      if (res.ok) {
        let data;
        try {
          data = JSON.parse(text);
        } catch (parseErr) {
          const err = new Error(`${selfHosted ? 'Self-hosted' : 'TypeSafe'} API returned non-JSON response: ${parseErr.message}`);
          err.kind = 'malformed_response';
          err.permanent = false;
          throw err;
        }
        const normalized = wireFormat === 'decisions'
          ? fromDecisionsResponse(data, scrubbedQuestions, model)
          : normalizeSystemOneResponse(data, scrubbedQuestions, model);
        const requestId = res.headers.get('x-typesafe-request-id')
          || res.headers.get('x-request-id')
          || normalized.responseId
          || null;
        if (selfHosted && normalizeApiFormat(apiFormat) === 'auto') {
          negotiatedFormatCache.set(safeEndpoint, wireFormat);
        }
        if (selfHosted && wireFormat === 'systemone' && useStringCriteria) {
          stringOnlyCriteriaCache.set(safeEndpoint, true);
        }

        if (!spendMeta || spendMeta.record !== false) {
          recordSpendEvent({
            source: spendMeta?.source || 'poll',
            harness: spendMeta?.harness || 'unknown',
            callId: spendMeta?.callId || '',
            provider,
            wireFormat,
            model: normalized.model,
            inputTokens: normalized.usage.input_tokens,
            outputTokens: normalized.usage.output_tokens,
            latencyMs,
            requestId,
            usedLongContext: useLongCtx,
            config: activeCfg,
          });
        }

        return {
          model: normalized.model,
          requestId,
          wireFormat,
          provider,
          answers: normalized.answers,
          usage: normalized.usage,
          latencyMs,
          requestBytes: Buffer.byteLength(body, 'utf8'),
          usedLongContext: useLongCtx,
        };
      }

      // 1-shot wire-format auto-negotiation on self-hosted endpoints when api_format === 'auto'
      // (cache is updated ONLY after the flipped format succeeds to avoid cache poisoning).
      if (selfHosted && normalizeApiFormat(apiFormat) === 'auto' && !flippedFormat) {
        const alternate = detectWireFormatMismatch(res.status, text, wireFormat);
        if (alternate && alternate !== wireFormat) {
          wireFormat = alternate;
          flippedFormat = true;
          attempt--; // do not consume a retry slot for 1-shot protocol negotiation
          continue;
        }
      }

      // 1-shot auto-flattening for self-hosted /v1/systemone servers requiring string-only criteria (e.g. Ollama's Go parser).
      if (selfHosted && wireFormat === 'systemone' && !useStringCriteria && !flippedCriteria && detectStringOnlyCriteriaError(res.status, text)) {
        useStringCriteria = true;
        flippedCriteria = true;
        attempt--;
        continue;
      }

      // Detect per-request question-count limit (e.g. Ollama's 1-64 field cap) so caller can split & merge transparently.
      if (selfHosted && canAutoSplitQuestions) {
        const detectedCap = detectQuestionLimitError(res.status, text, questionCount);
        if (detectedCap) {
          const capErr = new Error(`Self-hosted server caps questions per call at ${detectedCap}`);
          capErr.kind = 'question_limit_split';
          capErr.detectedCap = detectedCap;
          capErr.permanent = true;
          throw capErr;
        }
      }

      const isContextExceeded = isContextExceededResponse(res.status, text);
      if (isContextExceeded && allowLongContextFallback && !useLongCtx && !selfHosted && targetIsTypesafe) {
        useLongCtx = true;
        continue;
      }

      const isTransient = res.status === 429 || res.status === 529 || res.status >= 500;
      const safeErrBody = redactText(text.slice(0, 300), { extraSecrets }).text;
      const providerLabel = selfHosted ? `Self-hosted (${wireFormat})` : 'TypeSafe';
      const contextHint = (isContextExceeded && selfHosted)
        ? ' — self-hosted model context exceeded (or Ollama 64 KiB payload cap; try Ollaya, a larger-context decision model like winnow:e4b/nimble, or lower jev_spend_level).'
        : '';
      const err = new Error(`${providerLabel} HTTP ${res.status}: ${safeErrBody}${contextHint}`);
      err.status = res.status;
      err.requestId = res.headers.get('x-typesafe-request-id') || res.headers.get('x-request-id') || null;
      err.permanent = !isTransient;
      err.kind = isContextExceeded ? 'context_exceeded' : isTransient ? 'transient_http' : 'permanent_4xx';
      if (!isTransient || attempt === maxRetries) throw err;

      await sleep(expBackoffMs(attempt, res.headers.get('retry-after')));
    } catch (e) {
      clearTimeout(timer);
      if (e.permanent || e.kind === 'refusal' || e.kind === 'malformed_response') throw e;
      lastErr = e;
      if (attempt < maxRetries) await sleep(expBackoffMs(attempt, null));
    }
  }

  const err = lastErr || new Error(`${selfHosted ? 'Self-hosted decision' : 'TypeSafe'} call failed after retries`);
  if (err.permanent === undefined) err.permanent = false;
  if (!err.kind) err.kind = err.name === 'AbortError' ? 'timeout' : 'network';
  throw err;
}

export async function callJev({
  state,
  questions,
  model = null,
  endpoint = null,
  timeoutMs = null,
  maxRetries = 2,
  longContext = false,
  allowLongContextFallback = false,
  spendMeta = null,
  config = null,
  allowWhenJevOff = false,
}) {
  const activeCfg = config || loadConfig();
  if (activeCfg.config_error) {
    const err = new Error(activeCfg.config_error);
    err.kind = 'config_error';
    err.permanent = true;
    throw err;
  }
  if (!allowWhenJevOff && isJevOff(activeCfg)) {
    const err = new Error('Blocked outbound JEV call because jev_spend_level is set to JEV OFF (0 checks, no calls out).');
    err.kind = 'jev_off';
    err.permanent = true;
    throw err;
  }

  const provider = normalizeProvider(activeCfg.provider);
  const selfHosted = provider === 'self_hosted';
  const apiFormat = normalizeApiFormat(activeCfg.api_format);
  const resolvedModel = model || getDefaultModel(activeCfg);
  let safeEndpoint;
  try {
    safeEndpoint = endpoint ? validateEndpoint(endpoint, activeCfg) : getDefaultEndpoint(activeCfg);
  } catch (e) {
    e.kind = 'invalid_endpoint';
    e.permanent = true;
    throw e;
  }
  const auth = resolveBackendAuth(activeCfg, safeEndpoint);

  if (auth.blockedReason) {
    const err = new Error(auth.blockedReason);
    err.kind = 'auth_blocked';
    err.permanent = true;
    throw err;
  }

  if (auth.required && !auth.key) {
    const err = new Error('TypeSafe API key is not configured. Run `/slopgap setup` or set TYPESAFE_API_KEY.');
    err.kind = 'missing_key';
    err.permanent = false;
    throw err;
  }

  const resolvedTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Number(timeoutMs)
    : (activeCfg.request_timeout_ms > 0 ? activeCfg.request_timeout_ms : (selfHosted ? 60000 : 20000));

  // Hard egress gate: recursively redact any raw secrets/API keys before leaving this machine
  const extraSecrets = auth.key ? [{ value: auth.key, label: selfHosted ? 'SELF_HOSTED_KEY' : 'TYPESAFE_KEY' }] : [];
  const scrubbed = redactDeep({ state, questions }, { extraSecrets });
  const scrubbedState = scrubbed.value.state;
  const scrubbedQuestions = scrubbed.value.questions || {};
  const totalQ = Object.keys(scrubbedQuestions).length;

  const configuredCap = Number(activeCfg.max_questions_per_call) > 0 ? Math.floor(Number(activeCfg.max_questions_per_call)) : 0;
  const cachedCap = selfHosted ? (negotiatedQuestionCapCache.get(safeEndpoint) || 0) : 0;
  const effectiveCap = configuredCap || cachedCap;

  const runChunksWithCap = async (initialCap, maxResplits = 3) => {
    let activeCap = initialCap;
    for (let splitRound = 0; splitRound <= maxResplits; splitRound++) {
      const chunks = chunkQuestionsMap(scrubbedQuestions, activeCap);
      const mergedAnswers = {};
      let totalInputTokens = 0;
      let totalOutputTokens = 0;
      let totalLatencyMs = 0;
      let totalRequestBytes = 0;
      let usedLongCtx = false;
      let resolvedModelOut = resolvedModel;
      let resolvedWireFormat = inferWireFormat(safeEndpoint, apiFormat, provider);
      const requestIds = [];
      let resplitCap = 0;

      for (let idx = 0; idx < chunks.length; idx++) {
        const chunkQCount = Object.keys(chunks[idx]).length;
        const chunkSpendMeta = spendMeta
          ? { ...spendMeta, callId: chunks.length > 1 ? `${spendMeta.callId || 'call'}__chunk${idx + 1}` : (spendMeta.callId || '') }
          : null;
        try {
          const r = await executeSingleDecisionCall({
            scrubbedState,
            scrubbedQuestions: chunks[idx],
            model: resolvedModel,
            safeEndpoint,
            provider,
            apiFormat,
            auth,
            timeoutMs: resolvedTimeoutMs,
            maxRetries,
            longContext,
            allowLongContextFallback,
            canAutoSplitQuestions: selfHosted && splitRound < maxResplits && chunkQCount > 1,
            activeCfg,
            spendMeta: chunkSpendMeta,
          });
          Object.assign(mergedAnswers, r.answers);
          totalInputTokens += r.usage.input_tokens;
          totalOutputTokens += r.usage.output_tokens;
          totalLatencyMs += r.latencyMs;
          totalRequestBytes += r.requestBytes;
          if (r.usedLongContext) usedLongCtx = true;
          if (r.model) resolvedModelOut = r.model;
          if (r.wireFormat) resolvedWireFormat = r.wireFormat;
          if (r.requestId) requestIds.push(r.requestId);
        } catch (e) {
          if (e.kind === 'question_limit_split' && e.detectedCap > 0 && e.detectedCap < activeCap && splitRound < maxResplits) {
            resplitCap = e.detectedCap;
            break;
          }
          throw e;
        }
      }

      if (resplitCap > 0) {
        activeCap = resplitCap;
        continue;
      }

      if (selfHosted && activeCap > 0) {
        const prevCached = negotiatedQuestionCapCache.get(safeEndpoint) || 0;
        if (!prevCached || activeCap < prevCached) {
          negotiatedQuestionCapCache.set(safeEndpoint, activeCap);
        }
      }

      return {
        model: resolvedModelOut,
        requestId: requestIds[0] || null,
        requestIds,
        wireFormat: resolvedWireFormat,
        provider,
        chunksSent: chunks.length,
        answers: mergedAnswers,
        usage: { input_tokens: totalInputTokens, output_tokens: totalOutputTokens },
        latencyMs: totalLatencyMs,
        requestBytes: totalRequestBytes,
        usedLongContext: usedLongCtx,
        redactions: { count: scrubbed.count, types: scrubbed.types },
      };
    }
    throw new Error(`Self-hosted server kept rejecting question batch size down to cap=${activeCap}.`);
  };

  if (effectiveCap > 0 && totalQ > effectiveCap) {
    return runChunksWithCap(effectiveCap);
  }

  try {
    const single = await executeSingleDecisionCall({
      scrubbedState,
      scrubbedQuestions,
      model: resolvedModel,
      safeEndpoint,
      provider,
      apiFormat,
      auth,
      timeoutMs: resolvedTimeoutMs,
      maxRetries,
      longContext,
      allowLongContextFallback,
      canAutoSplitQuestions: selfHosted && totalQ > 1,
      activeCfg,
      spendMeta,
    });
    return {
      ...single,
      requestIds: single.requestId ? [single.requestId] : [],
      chunksSent: 1,
      redactions: { count: scrubbed.count, types: scrubbed.types },
    };
  } catch (e) {
    if (e.kind === 'question_limit_split' && e.detectedCap > 0) {
      return runChunksWithCap(e.detectedCap);
    }
    throw e;
  }
}

export function summarizeSpend({ days = 30, config = null } = {}) {
  const cfg = config || loadConfig();
  const p = getSpendLedgerPath();
  const rate = getEffectiveSpendRateUsd(cfg);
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
    provider: normalizeProvider(cfg.provider),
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
