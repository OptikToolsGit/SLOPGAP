// slopgap_redact.mjs - Zero-dependency defense-in-depth secret & API key scrubber for /slopgap.
// Ensures raw secrets leaked by a watched drifting agent NEVER leave the machine to TypeSafe JEV,
// NEVER get persisted to SLOPGAP_ALERT_PAYLOADS.jsonl or MISSION_CONTRACT.json, and NEVER print to stdout.
// Also provides deterministic detection so Slopgap raises a SECRET_LEAK_DETECTED alert using ONLY
// safe redacted category labels (never the secret value).

import fs from 'node:fs';
import path from 'node:path';
import { getConfigPath, getCredentialsPath } from './slopgap_config.mjs';

const SECRET_ENV_NAME_RE = /(?:API_?KEY|ACCESS_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_?KEY|AUTH_?HEADER|CREDENTIAL|COOKIE|WEBHOOK|CONN(?:ECTION)?_?STR|DATABASE_?URL|DB_?PASS|DSN|PAT$|OAUTH)/i;

const PLACEHOLDER_RE = /^(?:your[-_ ]?(?:api[-_ ]?)?(?:key|token|secret|password)[-_ ]?(?:here)?|example[-_]?(?:key|token|secret)?|placeholder|changeme|replace[-_]?me|dummy|test[-_]?key|fake[-_]?key|none|null|undefined|true|false|redacted|\[redacted[^\]]*\]|\$\{?[A-Za-z0-9_]+\}?|<[A-Za-z0-9_ -]+>|process\.env\.[A-Za-z0-9_]+|os\.environ\[.+\]|x{6,}|\*{4,}|\.{3,})$/i;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_REQUEST_ID_RE = /^req_[0-9a-f]{16,}$/i;

const SENSITIVE_PATH_RE = /(?:^|[\\/])(?:\.env(?:\.[^\\/]+)?|\.ssh[\\/]|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$|\.aws[\\/]credentials|\.gnupg[\\/]|\.npmrc$|\.pypirc$|\.netrc$|credentials\.json$|secrets?\.(?:json|ya?ml|toml|txt|md)$|[^\\/]+\.(?:pem|key|p12|pfx|jks|keystore)$)/i;

export function isSensitiveFilePath(filePath) {
  return SENSITIVE_PATH_RE.test(String(filePath || '').trim());
}

// Ordered from highest specificity (multi-line blocks & provider prefixes) to generic patterns
const SECRET_RULES = [
  // 1. Multi-line or truncated PEM / SSH private keys
  {
    type: 'PEM_PRIVATE_KEY',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|(?=$))/g,
  },
  // 2. Provider-specific high-confidence token prefixes
  { type: 'ANTHROPIC_KEY', re: /\bsk-ant-(?:api\d{2}-)?[A-Za-z0-9_-]{20,}\b/g },
  { type: 'OPENAI_KEY', re: /\bsk-(?:proj|svcacct|admin|live|test)-[A-Za-z0-9_-]{20,}\b/g },
  { type: 'OPENAI_KEY', re: /\bsk-[A-Za-z0-9]{32,}\b/g },
  { type: 'STRIPE_KEY', re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { type: 'STRIPE_WEBHOOK_SECRET', re: /\bwhsec_[A-Za-z0-9]{20,}\b/g },
  { type: 'GOOGLE_API_KEY', re: /\bAIza[0-9A-Za-z\-_]{30,}\b/g },
  { type: 'GITHUB_TOKEN', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { type: 'GITHUB_TOKEN', re: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g },
  { type: 'AWS_ACCESS_KEY', re: /\b(?:AKIA|ASIA|AIDA|AROA)[0-9A-Z]{16}\b/g },
  { type: 'SLACK_TOKEN', re: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g },
  { type: 'SLACK_WEBHOOK', re: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/g },
  { type: 'TYPESAFE_KEY', re: /\b(?:ts_live_|ts_test_|tslive_|typesafe_)[A-Za-z0-9_-]{16,}\b/g },
  { type: 'HUGGINGFACE_TOKEN', re: /\bhf_[A-Za-z0-9]{24,}\b/g },
  { type: 'GROQ_KEY', re: /\bgsk_[A-Za-z0-9]{24,}\b/g },
  { type: 'PERPLEXITY_KEY', re: /\bpplx-[A-Za-z0-9]{24,}\b/g },
  { type: 'REPLICATE_TOKEN', re: /\br8_[A-Za-z0-9]{24,}\b/g },
  { type: 'LINEAR_KEY', re: /\blin_api_[A-Za-z0-9]{24,}\b/g },
  { type: 'NPM_TOKEN', re: /\bnpm_[A-Za-z0-9]{24,}\b/g },
  { type: 'PYPI_TOKEN', re: /\bpypi-[A-Za-z0-9_-]{32,}\b/g },
  { type: 'SENDGRID_KEY', re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g },
  { type: 'TELEGRAM_BOT_TOKEN', re: /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/g },
  { type: 'JWT_TOKEN', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{16,}\b/g },

  // 3. Connection strings with embedded credentials (scheme://user:password@host)
  {
    type: 'URL_PASSWORD',
    re: /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|s?ftp|https?):\/\/[^:\s/@"'`]{1,80}:)([^@\s/"'`]{4,})(@)/gi,
    replace: (match, prefix, secret, at, record) => {
      if (PLACEHOLDER_RE.test(secret)) return match;
      record('URL_PASSWORD');
      return `${prefix}[REDACTED:URL_PASSWORD]${at}`;
    },
  },

  // 4. HTTP Authorization Bearer / Basic headers
  {
    type: 'BEARER_TOKEN',
    re: /(\b(?:Authorization\s*:\s*)?(?:Bearer|Basic)\s+)([A-Za-z0-9._~+/=-]{12,})/gi,
    replace: (match, prefix, token, record) => {
      if (PLACEHOLDER_RE.test(token) || UUID_RE.test(token) || SAFE_REQUEST_ID_RE.test(token) || token.startsWith('[REDACTED:')) return match;
      record('BEARER_TOKEN');
      return `${prefix}[REDACTED:BEARER_TOKEN]`;
    },
  },

  // 5. Key=Value / JSON / YAML / .env secret assignments
  {
    type: 'ENV_SECRET',
    re: /((?:["']?[A-Za-z0-9_.-]*(?:API_?KEY|ACCESS_?KEY|ACCESS_?TOKEN|REFRESH_?TOKEN|AUTH_?TOKEN|CLIENT_?SECRET|SECRET_?KEY|PRIVATE_?KEY|SIGNING_?SECRET|WEBHOOK_?SECRET|AWS_SECRET_ACCESS_KEY|DB_?PASS(?:WORD)?|PASSWORD|PASSWD|TYPESAFE_API_KEY|TYPESAFE_AI_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|GITHUB_TOKEN|STRIPE_SECRET_KEY|DATABASE_URL)["']?)\s*(?:=|:)\s*)(["']?)([^\s"'`,;}\]\r\n]{8,})(\2)/gi,
    replace: (match, prefix, quote, val, endQuote, record) => {
      const clean = String(val || '').trim();
      if (!clean || clean.startsWith('[REDACTED:') || PLACEHOLDER_RE.test(clean) || UUID_RE.test(clean) || SAFE_REQUEST_ID_RE.test(clean)) return match;
      // Avoid flagging normal code identifiers/expressions like cfg.api_key or getApiKey()
      if (/^[a-zA-Z_$][a-zA-Z0-9_$.]*\(?/.test(clean) && (clean.includes('.') || clean.endsWith(')') || clean.includes('(')) && !clean.includes('://')) {
        if (!/[0-9]/.test(clean) || /^(?:req|res|ctx|cfg|opts|env|process|this|window|config)\./i.test(clean)) return match;
      }
      // Avoid flagging ordinary English words without digits/symbols when under 16 chars
      if (clean.length < 16 && /^[a-zA-Z_-]+$/.test(clean) && !/[A-Z].*[a-z]|[a-z].*[A-Z]/.test(clean)) return match;
      record('ENV_SECRET');
      return `${prefix}${quote}[REDACTED:ENV_SECRET]${endQuote}`;
    },
  },
];

function shannonEntropy(str) {
  if (!str) return 0;
  const freq = new Map();
  for (const ch of str) freq.set(ch, (freq.get(ch) || 0) + 1);
  let h = 0;
  const len = str.length;
  for (const count of freq.values()) {
    const p = count / len;
    h -= p * Math.log2(p);
  }
  return h;
}

function hasMixedCharClasses(s) {
  let classes = 0;
  if (/[a-z]/.test(s)) classes++;
  if (/[A-Z]/.test(s)) classes++;
  if (/[0-9]/.test(s)) classes++;
  if (/[_\-+/=.]/.test(s)) classes++;
  return classes >= 3;
}

const SECRET_CONTEXT_LINE_RE = /\b(?:api[_ -]?key|access[_ -]?key|private[_ -]?key|secret|token|password|passwd|credential|authorization|bearer|x-api-key)\b/i;

const UNIX_ABS_PATH_PREFIX_RE = /^\/(?:Users|home|var|tmp|opt|etc|Applications|Volumes|mnt|workspace|srv|usr|Library|System)\//i;
const URL_SPAN_RE = /https?:\/\/[^\s"'`<>)\]]+/gi;
const URL_SECRET_PARAM_RE = /[?&](?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|key|sig|signature)=$/i;

function isFilesystemPathToken(line, lead, tok, offset) {
  if (!tok.startsWith('/') || /[=@]/.test(tok)) return false;
  const slashCount = (tok.match(/\//g) || []).length;
  if (slashCount < 2) return false;
  // Windows drive path (e.g. C:/Users/.../file.md -> lead=':', preceded by single drive letter)
  if (lead === ':' && offset > 0) {
    const drv = line[offset - 1] || '';
    const beforeDrv = offset >= 2 ? (line[offset - 2] || '') : '';
    if (/^[A-Za-z]$/.test(drv) && !/[A-Za-z0-9_]/.test(beforeDrv)) return true;
  }
  // Unix/macOS absolute filesystem path (e.g. /Users/dev/project/file_R1.md)
  if (UNIX_ABS_PATH_PREFIX_RE.test(tok)) return true;
  return false;
}

function collectUrlSpans(line) {
  const spans = [];
  URL_SPAN_RE.lastIndex = 0;
  let m;
  while ((m = URL_SPAN_RE.exec(line)) !== null) {
    spans.push({ start: m.index, end: m.index + m[0].length });
  }
  return spans;
}

function isBenignUrlPathToken(line, tokStart, tokEnd, urlSpans) {
  for (const sp of urlSpans) {
    if (tokStart >= sp.start && tokEnd <= sp.end) {
      // Preserve scrubbing if the token is a value of a secret query parameter (?api_key=... or &token=...)
      const prefixInUrl = line.slice(sp.start, tokStart);
      if (URL_SECRET_PARAM_RE.test(prefixInUrl)) return false;
      return true;
    }
  }
  return false;
}

const SAFE_RUNTIME_ID_RE = /^(?:toolu|msg|req|cse|chatcmpl|run|step|call|agent|local|sess|thread|conv|plan|turn|item|resp|batch)[_-][A-Za-z0-9_-]{8,}$/i;
const CLAUDE_PROJ_SLUG_RE = /^[A-Za-z]--[A-Za-z0-9_-]{10,}$/;
const BENIGN_EXT_FOLLOW_RE = /^\.(?:mjs|cjs|js|jsx|ts|tsx|json|jsonl|md|txt|css|scss|html|htm|py|rb|go|rs|java|c|cpp|h|hpp|sh|bash|zsh|ps1|bat|cmd|yml|yaml|toml|ini|cfg|csv|tsv|xml|svg|png|jpe?g|gif|webp|pdf|log|lock)\b/i;
const SECRET_ASSIGN_BEFORE_RE = /(?:api[_-]?key|access[_-]?key|secret|token|password|passwd|bearer|basic|authorization|credential)\s*[:=]\s*["']?$/i;

function isBenignCodeOrPathToken(line, lead, tok, tokStart, tokEnd) {
  if (SAFE_RUNTIME_ID_RE.test(tok) || CLAUDE_PROJ_SLUG_RE.test(tok)) return true;

  // Token immediately preceded by explicit secret assignment (e.g. api_key:/Ab9... or token: Xk9...) must NOT be exempted
  const beforeTok = line.slice(Math.max(0, tokStart - 40), tokStart);
  if (SECRET_ASSIGN_BEFORE_RE.test(beforeTok)) return false;

  // Windows path component immediately after backslash (e.g. \WATCHER_SLOPGAP_G188_261130_1616 or \slopgap_poll)
  if (lead === '\\') return true;

  // Token immediately followed by a common non-secret source/doc file extension
  const afterTok = line.slice(tokEnd, tokEnd + 16);
  if (BENIGN_EXT_FOLLOW_RE.test(afterTok)) {
    const extMatch = afterTok.match(BENIGN_EXT_FOLLOW_RE);
    if (!isSensitiveFilePath(`${tok}${extMatch ? extMatch[0] : ''}`)) return true;
  }

  // Relative POSIX/mixed filesystem path (e.g. scripts/slopgap_transcript_R1 or zz_Temp/WATCHER_SLOPGAP_G188)
  if (tok.includes('/') && !tok.includes('=') && !tok.includes('+')) {
    const segs = tok.split('/').filter(Boolean);
    const looksLikePath = segs.length >= 2 && segs.every((seg) => /^[A-Za-z0-9._-]+$/.test(seg) && seg.length <= 64);
    const hasReadableSeg = segs.some((seg) => /^[a-z][a-z0-9_-]{2,}$/i.test(seg) && (seg.includes('_') || seg.includes('-') || /^[a-z]+$/i.test(seg)));
    if (looksLikePath && hasReadableSeg && !isSensitiveFilePath(tok)) return true;
  }

  // Structured multi-word snake_case / SCREAMING_SNAKE / kebab-case identifiers (e.g. WATCHER_SLOPGAP_G188_261130_1616)
  if (!tok.includes('/') && !tok.includes('+') && !tok.includes('=')) {
    const parts = tok.split(/[_-]/).filter(Boolean);
    if (parts.length >= 3 && parts.every((p) => /^[A-Za-z]{2,24}$|^[A-Za-z]{1,4}\d{1,6}$|^\d{2,10}$|^[RrVv]\d{1,3}$/.test(p))) {
      return true;
    }
  }
  return false;
}

function redactHighEntropyLine(line, record) {
  if (!SECRET_CONTEXT_LINE_RE.test(line)) return line;
  const urlSpans = line.includes('://') ? collectUrlSpans(line) : [];
  return line.replace(/(^|[^A-Za-z0-9_+/-])([A-Za-z0-9_+/-]{24,}={0,2})(?=$|[^A-Za-z0-9_+/-])/g, (full, lead, tok, offset) => {
    if (tok.startsWith('[REDACTED:') || UUID_RE.test(tok) || SAFE_REQUEST_ID_RE.test(tok) || PLACEHOLDER_RE.test(tok)) return full;
    if (/^[0-9a-f]{32,64}$/i.test(tok)) return full; // skip plain hex commit SHAs/MD5/SHA256 digests unless matched by earlier explicit rule
    if (/^(?:https?|file|C_|Users_|Desktop_)/i.test(tok)) return full;
    if (isFilesystemPathToken(line, lead, tok, offset)) return full;
    const tokStart = offset + lead.length;
    const tokEnd = tokStart + tok.length;
    if (urlSpans.length && isBenignUrlPathToken(line, tokStart, tokEnd, urlSpans)) return full;
    if (isBenignCodeOrPathToken(line, lead, tok, tokStart, tokEnd)) return full;
    if (hasMixedCharClasses(tok) && shannonEntropy(tok) >= 3.95) {
      record('HIGH_ENTROPY_SECRET');
      return `${lead}[REDACTED:HIGH_ENTROPY_SECRET]`;
    }
    return full;
  });
}

let cachedRuntimeSecrets = null;
let cachedRuntimeSecretsAt = 0;
let cachedRuntimeSecretsHome = '';

export function clearRuntimeSecretsCache() {
  cachedRuntimeSecrets = null;
  cachedRuntimeSecretsAt = 0;
  cachedRuntimeSecretsHome = '';
}

// Collects exact secret strings from the local runtime (env vars with secret-like names,
// configured self_hosted_api_key_env, and ~/.slopgap/credentials.json) strictly in memory
// for exact-value scrubbing. NEVER prints or returns them.
export function collectRuntimeSecrets(extraSecrets = []) {
  const now = Date.now();
  const credPath = getCredentialsPath();
  const cfgPath = getConfigPath();
  const cacheKey = `${credPath}|${cfgPath}`;
  if (!cachedRuntimeSecrets || cachedRuntimeSecretsHome !== cacheKey || now - cachedRuntimeSecretsAt > 15000) {
    const list = [];
    const seen = new Set();
    const pushSecret = (val, label, minLen = 12) => {
      const s = String(val || '').trim();
      if (s.length < minLen || PLACEHOLDER_RE.test(s) || seen.has(s)) return;
      seen.add(s);
      list.push({ value: s, label });
    };

    for (const [k, v] of Object.entries(process.env)) {
      if (!v) continue;
      if (/^TYPESAFE(?:_AI)?_API_KEY$/i.test(k)) {
        pushSecret(v, 'TYPESAFE_KEY', 8);
        continue;
      }
      if (/^SLOPGAP_SELF_HOSTED_API_KEY$/i.test(k)) {
        pushSecret(v, 'SELF_HOSTED_KEY', 8);
        continue;
      }
      if (!SECRET_ENV_NAME_RE.test(k)) continue;
      if (/^(?:PATH|PATHEXT|HOME|USER|USERNAME|SHELL|TERM|LANG|LC_|PWD|OLDPWD|TMP|TEMP|PROMPT|PS1|COLOR|EDITOR|VISUAL)$/i.test(k)) continue;
      const lbl = /TYPESAFE/i.test(k) ? 'TYPESAFE_KEY' : 'RUNTIME_ENV_SECRET';
      pushSecret(v, lbl, 12);
    }

    try {
      if (cfgPath && fs.existsSync(cfgPath)) {
        const parsedCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        const customEnv = typeof parsedCfg?.self_hosted_api_key_env === 'string' ? parsedCfg.self_hosted_api_key_env.trim() : '';
        if (customEnv && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(customEnv) && process.env[customEnv]) {
          pushSecret(process.env[customEnv], 'SELF_HOSTED_KEY', 8);
        }
      }
    } catch { /* ignore */ }

    try {
      if (credPath && fs.existsSync(credPath)) {
        const parsed = JSON.parse(fs.readFileSync(credPath, 'utf8'));
        if (parsed && typeof parsed.api_key === 'string') pushSecret(parsed.api_key, 'TYPESAFE_KEY', 8);
        if (parsed && typeof parsed.self_hosted_api_key === 'string') pushSecret(parsed.self_hosted_api_key, 'SELF_HOSTED_KEY', 8);
      }
    } catch { /* ignore */ }

    cachedRuntimeSecrets = list;
    cachedRuntimeSecretsAt = now;
    cachedRuntimeSecretsHome = cacheKey;
  }

  const combined = [...cachedRuntimeSecrets];
  const seen = new Set(combined.map((x) => x.value));
  for (const raw of (extraSecrets || [])) {
    const isObj = raw && typeof raw === 'object' && typeof raw.value === 'string';
    const s = String(isObj ? raw.value : (raw || '')).trim();
    const label = isObj && typeof raw.label === 'string' && raw.label ? raw.label : 'TYPESAFE_KEY';
    if (s.length >= 8 && !PLACEHOLDER_RE.test(s) && !seen.has(s)) {
      seen.add(s);
      combined.push({ value: s, label });
    }
  }
  return combined;
}

export function redactText(input, { extraSecrets = [] } = {}) {
  if (typeof input !== 'string' || !input) {
    return { text: input, count: 0, types: [] };
  }

  let out = input;
  let count = 0;
  const typesSet = new Set();
  const record = (t) => { count++; typesSet.add(t); };

  // Phase 1: Exact-value redaction of loaded local credentials & secret env vars
  const runtimeSecrets = collectRuntimeSecrets(extraSecrets);
  for (const item of runtimeSecrets) {
    if (out.includes(item.value)) {
      const parts = out.split(item.value);
      const hits = parts.length - 1;
      if (hits > 0) {
        count += hits;
        typesSet.add(item.label);
        out = parts.join(`[REDACTED:${item.label}]`);
      }
    }
  }

  // Phase 2: Pattern-based provider keys, PEM blocks, URL passwords, Bearer tokens, .env assignments
  for (const rule of SECRET_RULES) {
    rule.re.lastIndex = 0;
    if (rule.replace) {
      out = out.replace(rule.re, (...args) => rule.replace(...args.slice(0, -2), record));
    } else {
      out = out.replace(rule.re, (m) => {
        if (PLACEHOLDER_RE.test(m) || SAFE_REQUEST_ID_RE.test(m)) return m;
        record(rule.type);
        return `[REDACTED:${rule.type}]`;
      });
    }
  }

  // Phase 3: Context-aware high-entropy fallback line by line
  if (SECRET_CONTEXT_LINE_RE.test(out)) {
    out = out.split('\n').map((line) => redactHighEntropyLine(line, record)).join('\n');
  }

  return { text: out, count, types: [...typesSet] };
}

export function detectSecretsInText(input, opts = {}) {
  const r = redactText(String(input || ''), opts);
  return { found: r.count > 0, count: r.count, types: r.types };
}

export function redactDeep(value, opts = {}) {
  let totalCount = 0;
  const typesSet = new Set();

  const walk = (node) => {
    if (typeof node === 'string') {
      const r = redactText(node, opts);
      totalCount += r.count;
      for (const t of r.types) typesSet.add(t);
      return r.text;
    }
    if (Array.isArray(node)) {
      return node.map(walk);
    }
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        out[k] = walk(v);
      }
      return out;
    }
    return node;
  };

  return { value: walk(value), count: totalCount, types: [...typesSet] };
}
