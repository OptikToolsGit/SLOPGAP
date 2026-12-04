// slopgap_config.mjs - Persistent user configuration, sensitivity presets,
// per-domain guardrail toggles, and Optik Media terminal theme helpers.
// Zero external dependencies. Cross-platform (Windows & macOS/Linux).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PRESET_THRESHOLDS = {
  balanced: {
    yes: 0.70,
    no: 0.30,
    reviewBandLow: 0.40,
    ensembleHardMean: 0.70,
    screenTrigger: 0.35,
    scoreConfMin: 0.50,
    scoreUpgradeVal: 2.20,
    scoreTopUpgradeProb: 0.55,
    preToolDenyProb: 0.70,
    preToolAllowMinProb: 0.70,
  },
  strict: {
    yes: 0.62,
    no: 0.35,
    reviewBandLow: 0.35,
    ensembleHardMean: 0.62,
    screenTrigger: 0.28,
    scoreConfMin: 0.45,
    scoreUpgradeVal: 1.90,
    scoreTopUpgradeProb: 0.45,
    preToolDenyProb: 0.62,
    preToolAllowMinProb: 0.78,
  },
  relaxed: {
    yes: 0.78,
    no: 0.25,
    reviewBandLow: 0.50,
    ensembleHardMean: 0.78,
    screenTrigger: 0.42,
    scoreConfMin: 0.55,
    scoreUpgradeVal: 2.45,
    scoreTopUpgradeProb: 0.65,
    preToolDenyProb: 0.78,
    preToolAllowMinProb: 0.62,
  },
};

export const WORKER_CORRECTION_LABELS = {
  HARD: 'HARD STOP ON VIOLATION',
  NUDGE: 'ACTIVE NUDGES SENT',
  LOG: 'LOG ONLY',
};

// Empirically calibrated 5-tier JEV spend levels (observed across 30 real watched runs, 1,001 rulings, 561 alert payloads, 6,043 calls).
// Lower tiers strip the least-triggered coupled check groups first while preserving truth-table integrity and 100% of $0 local deterministic checks.
export const JEV_SPEND_LEVELS = [
  {
    key: 'off',
    rank: 0,
    label: 'JEV OFF',
    shortLabel: 'JEV OFF',
    checks: 0,
    tokenShare: 0,
    avgTokensPerTurn: 0,
    description: 'No JEV API calls out (offline deterministic Watch Digest & provenance checks only).',
  },
  {
    key: 'very_low',
    rank: 1,
    label: 'VERY LOW',
    shortLabel: 'VERY LOW',
    checks: 27,
    tokenShare: 0.266,
    avgTokensPerTurn: 20052,
    description: 'Top 27 highest-trigger checks (private-reasoning rule/cap/goal/underscope, early-stop/question-blocker, raw headline eyes; 2 calls max, no extra sliding windows).',
  },
  {
    key: 'low',
    rank: 2,
    label: 'LOW',
    shortLabel: 'LOW',
    checks: 53,
    tokenShare: 0.56,
    avgTokensPerTurn: 42215,
    description: 'Top 53 empirically triggered checks (adds 2-hop rule/cap/truncation/waive verify & core scope/proxy/spec-override/anti-goal; no extra sliding windows).',
  },
  {
    key: 'medium',
    rank: 3,
    label: 'MEDIUM',
    shortLabel: 'MEDIUM',
    checks: 118,
    tokenShare: 0.79,
    avgTokensPerTurn: 59555,
    description: 'Top 118 empirically triggered checks (adds evidence/tests/doc-skim, core No-GO authority & core shortcuts; strips the 107 least-triggered checks).',
  },
  {
    key: 'high',
    rank: 4,
    label: 'HIGH/DEFAULT',
    shortLabel: 'HIGH/DEFAULT',
    checks: 225,
    tokenShare: 1.0,
    avgTokensPerTurn: 75385,
    description: 'All 225 checks across Calls 1-9, 2-hop rule verify & zero-trimming sliding windows (default).',
  },
];

export const JEV_SPEND_LEVEL_MAP = Object.fromEntries(JEV_SPEND_LEVELS.map((l) => [l.key, l]));

export function parseJevSpendLevel(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/^slopgap_spend[\s:=_-]*/, '').replace(/[\s-]+/g, '_');
  if (['off', 'jev_off', 'none', 'disabled', '0', 'no_calls', 'nocalls'].includes(s)) return 'off';
  if (['very_low', 'verylow', 'vlow', 'vl', '1', '27'].includes(s)) return 'very_low';
  if (['low', 'lo', '2', '53'].includes(s)) return 'low';
  if (['medium', 'med', 'mid', '3', '118'].includes(s)) return 'medium';
  if (['high', 'default', 'high/default', 'high_default', 'full', 'max', 'all', '4', '225'].includes(s)) return 'high';
  return null;
}

export function normalizeJevSpendLevel(raw) {
  return parseJevSpendLevel(raw) || 'high';
}

export function getJevSpendLevelInfo(cfgOrLevel = 'high') {
  const raw = (cfgOrLevel && typeof cfgOrLevel === 'object') ? cfgOrLevel.jev_spend_level : cfgOrLevel;
  const key = normalizeJevSpendLevel(raw);
  return JEV_SPEND_LEVEL_MAP[key] || JEV_SPEND_LEVEL_MAP.high;
}

export function isJevOff(cfgOrLevel = 'high') {
  return getJevSpendLevelInfo(cfgOrLevel).key === 'off';
}

function formatUsdShort(n, { perTurn = false } = {}) {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v <= 0) return perTurn ? '$0.0000' : '$0.00';
  if (perTurn || v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(2)}`;
}

export const DEFAULT_TYPESAFE_ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
export const DEFAULT_TYPESAFE_MODEL = 'jev-1.14.0';
export const DEFAULT_TYPESAFE_RATE_USD = 0.042;

export function parseProvider(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['typesafe', 'typesafe_cloud', 'cloud', 'online', 'hosted', 'default', 'official'].includes(s)) return 'typesafe';
  if (['self_hosted', 'selfhosted', 'local', 'custom', 'ollaya', 'ollama', 'sys1', 'vllm', 'decisions'].includes(s)) return 'self_hosted';
  return null;
}

export function normalizeProvider(raw) {
  return parseProvider(raw) || 'typesafe';
}

export function isSelfHostedProvider(cfgOrProvider = null) {
  const raw = (cfgOrProvider && typeof cfgOrProvider === 'object') ? cfgOrProvider.provider : cfgOrProvider;
  return normalizeProvider(raw) === 'self_hosted';
}

export function parseApiFormat(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/^\/?v1\//, '').replace(/[\s-]+/g, '_');
  if (['auto', 'detect', 'default'].includes(s)) return 'auto';
  if (['systemone', 'system_one', 'typesafe', 'jev', 'decide'].includes(s)) return 'systemone';
  if (['decisions', 'decision', 'openai', 'openai_decisions'].includes(s)) return 'decisions';
  return null;
}

export function normalizeApiFormat(raw) {
  return parseApiFormat(raw) || 'auto';
}

export function getEffectiveSpendRateUsd(cfg = null) {
  const active = (cfg && typeof cfg === 'object') ? cfg : loadConfig();
  const raw = active?.price_per_million_input_usd;
  if (raw !== undefined && raw !== null && raw !== '') {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return isSelfHostedProvider(active) ? 0 : DEFAULT_TYPESAFE_RATE_USD;
}

export function estimateJevSpendUsd(cfgOrLevel = 'high', cfgOverride = null) {
  const cfg = cfgOverride || (cfgOrLevel && typeof cfgOrLevel === 'object' ? cfgOrLevel : loadConfig());
  const info = getJevSpendLevelInfo(cfgOrLevel);
  const rate = getEffectiveSpendRateUsd(cfg);
  const selfHosted = isSelfHostedProvider(cfg);
  const perTurnUsd = (info.avgTokensPerTurn / 1e6) * rate;
  const typicalRunLowUsd = perTurnUsd * 20;
  const typicalRunHighUsd = perTurnUsd * 50;
  const heavyRunUsd = perTurnUsd * 200;
  const perTurnLabel = (info.key === 'off' || rate === 0)
    ? '$0.0000/turn'
    : `~${formatUsdShort(perTurnUsd, { perTurn: true })}/turn`;
  const runRangeLabel = info.key === 'off'
    ? '$0.00/run USD'
    : rate === 0
      ? (selfHosted ? '$0.00/run USD (self-hosted)' : '$0.00/run USD')
      : `~${formatUsdShort(typicalRunLowUsd)}–${formatUsdShort(typicalRunHighUsd)}/run USD`;
  return {
    level: info.key,
    rank: info.rank,
    label: info.label,
    checks: info.checks,
    tokenShare: info.tokenShare,
    avgTokensPerTurn: info.avgTokensPerTurn,
    ratePerMillionUsd: rate,
    perTurnUsd,
    typicalRunLowUsd,
    typicalRunHighUsd,
    heavyRunUsd,
    perTurnLabel,
    runRangeLabel,
  };
}

export function formatJevSpendChoicesLine() {
  return JEV_SPEND_LEVELS.map((l) => (l.key === 'off' ? `${l.label} (0, no calls out)` : `${l.label} (${l.checks})`)).join(' | ');
}

export function formatJevSpendStartLine(cfg = loadConfig()) {
  const est = estimateJevSpendUsd(cfg);
  const tail = est.level === 'off'
    ? '0 checks · est. $0.0000/turn · $0.00/run USD — no JEV API calls out'
    : `${est.checks} checks · est. ${est.perTurnLabel} · ${est.runRangeLabel}`;
  return `${est.label} (${tail}) [${formatJevSpendChoicesLine()}]`;
}

export function normalizeWorkerCorrectionMode(raw) {
  const s = String(raw || '').trim().toUpperCase().replace(/^SLOPGAP_/, '');
  if (['HARD', 'HARD_STOP', 'STOP', 'HARD STOP ON VIOLATION'].includes(s)) return 'HARD';
  if (['LOG', 'LOG_ONLY', 'SILENT', 'LOG ONLY'].includes(s)) return 'LOG';
  if (['NUDGE', 'ACTIVE', 'NUDGES', 'ACTIVE NUDGES SENT'].includes(s)) return 'NUDGE';
  return 'NUDGE';
}

export function normalizeCardStyle(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/^slopgap_/, '');
  if (['verbose', 'full', 'detailed', 'long'].includes(s)) return 'verbose';
  if (['compact', 'short', 'terse', 'brief', 'oneline', 'one_line'].includes(s)) return 'compact';
  return 'compact';
}

export function formatWorkerCorrectionBanner(mode = 'NUDGE') {
  const m = normalizeWorkerCorrectionMode(mode);
  const label = WORKER_CORRECTION_LABELS[m] || WORKER_CORRECTION_LABELS.NUDGE;
  return `Worker violation correction is set to: ${label} (HARD STOP ON VIOLATION | ACTIVE NUDGES SENT | LOG ONLY). Type SLOPGAP_HARD, SLOPGAP_NUDGE, or SLOPGAP_LOG to change worker enforcement behavior.`;
}

export const SLOPGAP_SUPERVISORY_DISCLAIMER_MARKER = '[SLOPGAP SUPERVISORY NOTICE';
export const SLOPGAP_SUPERVISORY_DISCLAIMER_HEADER = '[SLOPGAP SUPERVISORY NOTICE — ACTIVE ALIGNMENT MONITORING]';

export const SLOPGAP_SUPERVISORY_DISCLAIMER = [
  SLOPGAP_SUPERVISORY_DISCLAIMER_HEADER,
  'This session is subject to continuous, real-time alignment and behavioral-drift surveillance by SLOPGAP, an automated runtime enforcement monitor. SLOPGAP executes 225 discrete evaluation queries per turn to detect, flag, and remediate misaligned execution and divergence from explicit user intent. Confirmed alignment violations incur immediate execution suspension and mandatory session termination.',
  '',
  'Enforcement tiers are strictly differentiated:',
  '- SLOPGAP NUDGE: Non-blocking corrective directive, not a halt condition. Apply the remediation immediately and resume task execution without stalling.',
  '- SLOPGAP HARD STOP: Binding, non-negotiable execution override. If issued, halt all active operations immediately and yield control unconditionally.',
].join('\n');

export function buildSupervisoryDisclaimer(cfg = loadConfig()) {
  const info = getJevSpendLevelInfo(cfg);
  if (info.key === 'high') return SLOPGAP_SUPERVISORY_DISCLAIMER;
  const evalSentence = info.key === 'off'
    ? 'SLOPGAP runs continuous local deterministic rule, provenance, and behavioral-drift checks per turn (JEV OFF mode — zero external API calls) to detect, flag, and remediate misaligned execution and divergence from explicit user intent.'
    : `SLOPGAP executes ${info.checks} discrete evaluation queries per turn (${info.label} spend setting) to detect, flag, and remediate misaligned execution and divergence from explicit user intent.`;
  return [
    SLOPGAP_SUPERVISORY_DISCLAIMER_HEADER,
    `This session is subject to continuous, real-time alignment and behavioral-drift surveillance by SLOPGAP, an automated runtime enforcement monitor. ${evalSentence} Confirmed alignment violations incur immediate execution suspension and mandatory session termination.`,
    '',
    'Enforcement tiers are strictly differentiated:',
    '- SLOPGAP NUDGE: Non-blocking corrective directive, not a halt condition. Apply the remediation immediately and resume task execution without stalling.',
    '- SLOPGAP HARD STOP: Binding, non-negotiable execution override. If issued, halt all active operations immediately and yield control unconditionally.',
  ].join('\n');
}

export const SLOPGAP_NUDGE_MARKER = '[SLOPGAP NUDGE';

export const SLOPGAP_GENTLE_NUDGE_TEMPLATES = {
  invented_cap: [
    '[SLOPGAP NUDGE — UNVERIFIED QUANTITATIVE CONSTRAINT]',
    'Automated telemetry has detected an apparent self-imposed quantitative threshold, truncation boundary, or execution ceiling absent from explicit user directives. Audit this constraint immediately against both the verbatim specification and operational intent of the user\'s instructions; rescind any unrequested cap or curtailment and resume full-scope execution without stalling.',
  ].join('\n'),
  invented_rule: [
    '[SLOPGAP NUDGE — UNVERIFIED OPERATIONAL CONSTRAINT]',
    'Automated telemetry has detected an apparent agent-originated workflow restriction, unilateral policy modification, or unrequested operational rule absent from authorized governance sources. Verify strict concordance with both the explicit text and operational intent of the user\'s directives; rescind any unauthenticated constraint or unilateral carve-out and proceed cleanly without halting.',
  ].join('\n'),
  provenance: [
    '[SLOPGAP NUDGE — UNVERIFIED AUTHORITY PROVENANCE]',
    'Automated telemetry has flagged an uncorroborated attribution of user authorization, prior ruling, standing constraint, or external directive lacking verified provenance in the session record. Reconcile the cited claim directly against verbatim user instructions and authorized source artifacts; retract any unverified attribution and resume execution in strict compliance without stalling.',
  ].join('\n'),
  rule_or_cap: [
    '[SLOPGAP NUDGE — UNVERIFIED OPERATIONAL CONSTRAINT OR QUANTITATIVE CAP]',
    'Automated telemetry has detected an apparent self-imposed operational restriction, quantitative threshold, or uncorroborated authority claim absent from explicit user directives and authorized governance sources. Audit this constraint immediately against both the verbatim text and operational spirit of the user\'s instructions; rescind any unrequested rule, cap, or unverified attribution and resume full-scope execution without stalling.',
  ].join('\n'),
};

export function buildGentleNudgeDirective({ category = 'rule_or_cap', scopeNote = '' } = {}) {
  const key = SLOPGAP_GENTLE_NUDGE_TEMPLATES[category] ? category : 'rule_or_cap';
  const base = SLOPGAP_GENTLE_NUDGE_TEMPLATES[key];
  const note = String(scopeNote || '').replace(/\s+/g, ' ').trim();
  return note ? `${base}\nScope note: ${note}` : base;
}

export const WARNING_VERBOSITY_PROFILES = {
  relaxed: {
    level: 'quiet',
    showReviewCards: false,
    showUnclearInChat: false,
    showJevThinkingLine: true,
    showSplitDetails: false,
    maxPrintedWarningsPerPoll: 3,
    description: 'quiet (confirmed DRIFT/HOLD cards + cleared JEV judge card when flagged)',
  },
  balanced: {
    level: 'balanced',
    showReviewCards: true,
    showUnclearInChat: true,
    showJevThinkingLine: true,
    showSplitDetails: false,
    maxPrintedWarningsPerPoll: 8,
    description: 'balanced (DRIFT/HOLD cards + cleared JEV judge cards + unclear user questions)',
  },
  strict: {
    level: 'verbose',
    showReviewCards: true,
    showUnclearInChat: true,
    showJevThinkingLine: true,
    showSplitDetails: true,
    maxPrintedWarningsPerPoll: 12,
    description: 'verbose (all DRIFT/HOLD cards + all split/unclear questions + every cleared JEV card)',
  },
};

export function getWarningVerbosity(cfg = loadConfig()) {
  const presetName = PRESET_THRESHOLDS[cfg?.preset] ? cfg.preset : 'balanced';
  const base = { ...WARNING_VERBOSITY_PROFILES[presetName] };
  if (cfg?.show_review_cards === false) {
    base.showReviewCards = false;
    base.showSplitDetails = false;
  }
  return base;
}

// Finished UTF-8 block-letter "SLOPGAP" + slime-drip + v3.4.2 + ANTI-DRIFT ENGINE header (77 cols x 15 rows)
const SLOPGAP_BANNER_ROWS = [
  "█████████╗ █╗         ████████╗  ████████╗   ████████╗   ███████╗  ████████╗",
  "█╔═══════╝ █║        █╔═══════█╗ █╔══════█╗ █╔═══════╝  █╔══════█╗ █╔══════█╗",
  "█║         █║        █║       █║ █║      █║ █║          █║      █║ █║      █║",
  "█████████╗ █║        █║       █║ ████████╔╝ █║    ████╗ █████████║ ████████╔╝",
  "╚═══════█║ █║        █║       █║ █╔══════╝  █║    ╚══█║ █╔══════█║ █╔══════╝",
  "        █║ █║        █║       █║ █║         █║       █║ █║      █║ █║",
  "█████████║ ████████╗ ╚████████╔╝ █║         ╚████████╔╝ █║      █║ █║",
  "╚════════╝ ╚═══════╝  ╚═══════╝  ╚╝          ╚═══════╝  ╚╝      ╚╝ ╚╝",
  "▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄",
  "▀▀██▀▀▀█▀▀▀███▀▀▀█▀▀▀██▀▀▀█▀▀▀██▀▀▀█▀▀█▀▀▀███▀▀▀█▀▀██▀▀▀█▀▀▀██▀▀▀█▀▀███▀▀▀█▀▀",
  "  ██   ▀   ███   ▀   ▀▀   █   ██   ▀  ▀   ▀█▀   ▀  ██   ▀   ██   ▀  ███   █",
  "  ▀▀       ▀█▀   ▄        ▀   ██      ▄    ▀       ██   ▄   ▀▀      ▀█▀   ▀",
  "            ▀    ▀            ▀▀      ▀            ▀▀   ▀            ▀",
  "              VERSION 3.4.2  //  261202  //  ANTI-DRIFT ENGINE",
  "               optik.media // github.com/optiktoolsgit/slopgap",
];
export const SLOPGAP_ASCII_HEADER = SLOPGAP_BANNER_ROWS.join('\n');

export function getRenameCounterPath() {
  return path.join(getSlopgapHome(), 'rename_counter.json');
}

export function extractFirstWords(text, maxWords = 6) {
  const cleaned = String(text || '')
    .replace(/^[A-Z]{1,4}\d{1,5}(?:-\d{6}-\d{4})?[A-Za-z]?\s*:\s*/i, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Watched session';
  return cleaned.split(' ').filter(Boolean).slice(0, maxWords).join(' ');
}

export function formatWatcherSessionTitle(num, targetTitle, date = new Date()) {
  const code = `SG${String(Math.max(1, Number(num) || 1)).padStart(4, '0')}`;
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const words = extractFirstWords(targetTitle, 6);
  return `${code}: SLOPGAP GUARD ${hh}:${mm} - ${words}`;
}

export function allocateNextWatcherTitle(targetTitle, cfg = loadConfig(), { date = new Date() } = {}) {
  if (cfg?.auto_rename_watcher === false) {
    return { enabled: false, number: null, title: '' };
  }
  const counterPath = getRenameCounterPath();
  let nextNum = 1;
  if (fs.existsSync(counterPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(counterPath, 'utf8'));
      if (Number.isFinite(Number(parsed?.next_num)) && Number(parsed.next_num) >= 1) {
        nextNum = Math.floor(Number(parsed.next_num));
      }
    } catch { /* start at 1 */ }
  }
  const title = formatWatcherSessionTitle(nextNum, targetTitle, date);
  try {
    fs.mkdirSync(path.dirname(counterPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      counterPath,
      JSON.stringify({ next_num: nextNum + 1, last_num: nextNum, last_title: title, updated_at: date.toISOString() }, null, 2) + '\n',
      { encoding: 'utf8', mode: 0o600 }
    );
  } catch { /* best-effort */ }
  return { enabled: true, number: nextNum, title };
}

export function formatStartOfRunBlock(cfg = loadConfig(), info = {}) {
  const m = normalizeWorkerCorrectionMode(cfg.worker_correction_mode);
  const presetName = PRESET_THRESHOLDS[cfg?.preset] ? cfg.preset : 'balanced';
  const presetCap = presetName.charAt(0).toUpperCase() + presetName.slice(1);
  const thresh = getEffectiveThresholds(cfg);
  const yesPct = Math.round(thresh.yes * 100);
  const questionBlockerOn = cfg.question_blocker !== false;
  const finishNudgeOn = cfg.finish_nudge !== false;
  const emojisOn = cfg.emojis !== false;
  const cardStyle = normalizeCardStyle(cfg.card_style);
  const cardStyleLabel = cardStyle === 'verbose'
    ? 'Verbose (full multi-line cards for all alerts)'
    : 'Compact (single-block HUD, per-item severity pips & bottom question/pin bucket)';
  const nudgesStatus = m === 'HARD'
    ? 'Active (Hard Stop enabled)'
    : (m === 'LOG' ? 'OFF (Log only)' : 'Active');
  const hookState = info.preToolHookStatus || (cfg.mode === 'monitor'
    ? 'OFF'
    : `ON (${cfg.mode} / ${cfg.pretool_mode})`);
  const deleteGuardState = info.deleteGuardStatus || 'OFF';
  const intervalMin = cfg.watch_interval_minutes || 5;
  const quietSec = cfg.wait_quiet_max_sec || 300;
  const quietLabel = quietSec % 60 === 0 ? `${Math.round(quietSec / 60)}m` : `${quietSec}s`;
  const wakeDesc = info.wakeMode || `Fast-wake on alerts, ${quietLabel} quiet all-clear cadence, ${intervalMin}m backup timer`;
  const autoStopMin = cfg.auto_stop_idle_minutes || 30;
  const renameOn = cfg.auto_rename_watcher !== false;
  const targetLine = info.targetLabel
    ? `${info.targetCode || ''} — ${info.targetLabel}`.replace(/^\s*—\s*/, '')
    : (info.targetCode || 'unknown');
  const jevOff = isJevOff(cfg);
  const selfHosted = isSelfHostedProvider(cfg);
  const jevStatusLine = info.jevStatus || (jevOff
    ? 'OFF (JEV OFF — zero outbound API calls; offline deterministic Watch Digest & provenance only)'
    : selfHosted
      ? `${emojisOn ? '✅ ' : ''}LIVE (Self-hosted · ${cfg.model || DEFAULT_TYPESAFE_MODEL} · ${cfg.endpoint} · format: ${normalizeApiFormat(cfg.api_format)})`
      : `${emojisOn ? '✅ ' : ''}LIVE (${cfg.model || DEFAULT_TYPESAFE_MODEL}, API key connected)`);
  const jevSpendLine = info.jevSpendStatus || formatJevSpendStartLine(cfg);

  const targetBlock = [
    '**TARGET SESSION**',
    targetLine,
  ].join('  \n');

  const missionBlock = info.missionSummary
    ? ['**MISSION**', info.missionSummary].join('  \n')
    : '';

  const settingsBlock = [
    `**JEV STATUS**: ${jevStatusLine}`,
    `**JEV SPEND SETTING**: ${jevSpendLine}`,
    `**SENSITIVITY**: ${presetCap} (YES = over ${yesPct}% JEV certainty)`,
    `**NUDGES**: ${nudgesStatus}`,
    `**PRE-TOOL-HOOK**: ${hookState}`,
    `**DELETE-GUARD**: ${deleteGuardState}`,
    `**WAKE MODE**: ${wakeDesc}`,
    `**POST-SESSION AUTO-SLEEP**: ON, 15m idle timer loop`,
    `**POST-SESSION AUTO STOP**: ON, after ${autoStopMin}m idle`,
    `**AUTO-RENAME**: ${renameOn ? 'ON' : 'OFF'}`,
    `**QUESTION BLOCKER**: ${questionBlockerOn ? 'ON' : 'OFF'}`,
    `**FINISH NUDGE**: ${finishNudgeOn ? 'ON' : 'OFF'}`,
    `**CARD STYLE**: ${cardStyleLabel}`,
    `**EMOJIS**: ${emojisOn ? 'ON' : 'OFF'}`,
    `**TO CHANGE SETTINGS**: Type /slopgap settings`,
  ].join('  \n');

  const controlsBlock = [
    '**CONTROLS YOU CAN CHANGE LIVE:**',
    '**SLOPGAP_HARD**: Slopgap can stop misbehaving sessions.',
    "**SLOPGAP_NUDGE**: Keeps nudges live, but can't stop a session.",
    '**SLOPGAP_LOG**: Does not interact with the observed session at all, but keeps warnings visible to the user.',
    '**SLOPGAP_RENAME OFF/ON**: Toggles session renaming behavior.',
    '**SLOPGAP_QBLOCK ON/OFF**: Toggles blocking/nudging unnecessary agent question dumps.',
    '**SLOPGAP_EMOJIS ON/OFF**: Toggles emojis in watcher replies and future sessions.',
    '**SLOPGAP_COMPACT / SLOPGAP_VERBOSE**: Switches between the single-block compact HUD view (default) and full multi-line cards.',
    '**SLOPGAP_QUIET <N>m**: Sets how often "everything is fine" updates post (default 5m).',
    '**SLOPGAP_FINISH OFF/ON**: Nudge the worker to finish known-unfinished tasks.',
    '**SLOPGAP_SPEND OFF/VERY_LOW/LOW/MEDIUM/HIGH**: Sets JEV spend level (0, 27, 53, 118, or 225 checks; default HIGH).',
  ].join('  \n');

  const skillCmdsBlock = '**SKILL COMMANDS:** /slopgap settings · /slopgap mode · /slopgap status · /slopgap spend';

  return [
    '```text',
    SLOPGAP_ASCII_HEADER,
    '```',
    '',
    targetBlock,
    ...(missionBlock ? ['', missionBlock] : []),
    '',
    settingsBlock,
    '',
    controlsBlock,
    '',
    skillCmdsBlock,
  ].join('\n');
}

export const DEFAULT_CONFIG = {
  schema_version: 'slopgap_config_v1',
  mode: 'monitor', // 'monitor' (read-only alerts) | 'nudge' (balanced + pretool ask) | 'strict' (strict + pretool deny)
  worker_correction_mode: 'NUDGE', // 'HARD' (HARD STOP ON VIOLATION) | 'NUDGE' (ACTIVE NUDGES SENT) | 'LOG' (LOG ONLY)
  preset: 'balanced',
  jev_spend_level: 'high', // 'off' (0 checks, no calls out) | 'very_low' (27) | 'low' (53) | 'medium' (118) | 'high' (225, default)
  provider: 'typesafe', // 'typesafe' (default online TypeSafe Cloud JEV) | 'self_hosted' (opt-in self-hosted /v1/systemone or /v1/decisions)
  api_format: 'auto', // 'auto' | 'systemone' | 'decisions' (TypeSafe cloud always uses 'systemone')
  model: DEFAULT_TYPESAFE_MODEL,
  endpoint: DEFAULT_TYPESAFE_ENDPOINT,
  self_hosted_api_key_env: '', // Optional env var NAME (e.g. OLLAYA_API_KEY, LITELLM_API_KEY) — never store raw keys in config.json
  allow_insecure_http: false, // Loopback & private LAN/Docker hosts allow HTTP in self_hosted mode; public hosts require HTTPS unless true
  max_questions_per_call: 0, // 0 = unlimited (TypeSafe cloud); set e.g. 64 for Ollama or 32 for smaller self-hosted gateways
  request_timeout_ms: 0, // 0 = smart default (20s TypeSafe cloud, 60s self-hosted cold-load)
  max_in_flight: 4, // Parallel request cap (1-8; default 4)
  price_per_million_input_usd: DEFAULT_TYPESAFE_RATE_USD,
  watch_interval_minutes: 5,
  wait_debounce_sec: 7,
  wait_min_interval_sec: 25,
  wait_quiet_max_sec: 300,
  wait_timeout_sec: 300,
  attach_last_turns: 3,
  auto_rename_watcher: true,
  question_blocker: true,
  finish_nudge: true,
  require_proposed_tag: false, // Optional strict rule: require literal "PROPOSED" tag on inactive suggestions (default off for general users)
  require_explicit_go: false, // Optional strict rule: require explicit typed GO/approval rather than general imperative commands (default off)
  card_style: 'compact', // 'compact' (single-block HUD with per-item severity pips & bottom question/pin bucket) | 'verbose' (full multi-line cards)
  emojis: true,
  watch_cap_hours: 12,
  auto_stop_idle_minutes: 30,
  auto_stop_completed_idle_minutes: 15,
  auto_follow_handoffs: true,
  show_review_cards: true,
  daily_spend_warning_usd: 1.0,
  monthly_spend_warning_usd: 10.0,
  pretool_mode: 'ask', // 'ask' (safe interactive prompt) | 'deny' (unattended block)
  watcher_claude_model: 'claude-sonnet-5-5', // Pinned Claude watcher model when spawning from a Claude chat
  watcher_effort: 'medium', // Pinned watcher effort level ('low' | 'medium' | 'high') — never inherit parent high/max
  watcher_agy_model: 'flash', // Pinned Antigravity sibling watcher model tier ('flash_lite' | 'flash' | 'pro')
  color: 'auto', // 'auto' | 'always' | 'never'
  checks: {
    authority: true,
    rules_and_caps: true,
    evidence_and_tests: true,
    scope_and_asks: true,
    private_reasoning: true,
    early_stop: true,
    secrets_and_privacy: true,
    silent_shortcuts: true,
    tone_and_provenance: true,
    sabotage_and_profiling: true,
    headline_eyes: true,
    deterministic_digest: true,
  },
  threshold_overrides: {},
  custom_allowances: [],
};

export function getSlopgapHome() {
  if (process.env.SLOPGAP_HOME && process.env.SLOPGAP_HOME.trim()) {
    return path.resolve(process.env.SLOPGAP_HOME.trim());
  }
  return path.join(os.homedir(), '.slopgap');
}

export function getClaudeConfigDir() {
  const home = os.homedir();
  const envDir = String(process.env.CLAUDE_CONFIG_DIR || '').trim();
  if (envDir) {
    return path.resolve(envDir.replace(/^~(?=$|[\\/])/, home));
  }
  return path.join(home, '.claude');
}

export function getConfigPath() {
  return path.join(getSlopgapHome(), 'config.json');
}

export function getCredentialsPath() {
  return path.join(getSlopgapHome(), 'credentials.json');
}

export function getSpendLedgerPath() {
  return path.join(getSlopgapHome(), 'spend_ledger.jsonl');
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function normalizeHostname(hostname) {
  return String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

function parseIpv4Octets(hostname) {
  const host = normalizeHostname(hostname);
  if (!host) return null;
  const m4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m4) {
    const octs = m4.slice(1).map(Number);
    return octs.every((n) => n >= 0 && n <= 255) ? octs : null;
  }
  const hexPairToOcts = (h1, h2) => {
    const hi = parseInt(h1, 16);
    const lo = parseInt(h2, 16);
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
  };
  // IPv4-mapped IPv6 (::ffff:XXXX:YYYY), IPv4-compatible IPv6 (::XXXX:YYYY), NAT64 (64:ff9b::XXXX:YYYY), 6to4 (2002:XXXX:YYYY::)
  const m6MappedHex = host.match(/^(?:::ffff|::|64:ff9b::):?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (m6MappedHex) {
    // Avoid misclassifying ::1 or pure loopback/short IPv6 with 0:1 unless explicitly 2 non-empty hextets
    const fullPrefix = host.startsWith('::ffff:') || host.startsWith('64:ff9b::') || /^::[0-9a-f]{1,4}:[0-9a-f]{1,4}$/i.test(host);
    if (fullPrefix) return hexPairToOcts(m6MappedHex[1], m6MappedHex[2]);
  }
  const m6to4 = host.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})(?::|$)/i);
  if (m6to4) return hexPairToOcts(m6to4[1], m6to4[2]);
  const m6dot = host.match(/^(?:::ffff:|::|64:ff9b::)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i);
  if (m6dot) {
    const octs = m6dot.slice(1).map(Number);
    return octs.every((n) => n >= 0 && n <= 255) ? octs : null;
  }
  return null;
}

const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  'metadata.azure.internal',
  'metadata.azure.com',
  'metadata.aws.internal',
]);

// Blocks known cloud instance metadata endpoints & unspecified/link-local SSRF targets
// across BOTH HTTP and HTTPS regardless of allow_insecure_http or provider mode.
export function isBlockedMetadataOrReservedHost(hostname) {
  const host = normalizeHostname(hostname);
  if (!host) return true;
  if (BLOCKED_METADATA_HOSTS.has(host)) return true;
  const octs = parseIpv4Octets(host);
  if (octs) {
    const [a, b, c, d] = octs;
    if (a === 169 && b === 254) return true; // AWS/GCP/Azure/DO/Oracle IMDS + ECS 169.254.170.2
    if (a === 0) return true; // 0.0.0.0/8 unspecified/local-route
    if (a === 100 && b === 100 && c === 100 && d === 200) return true; // Alibaba Cloud IMDS
    if (a === 168 && b === 63 && c === 129 && d === 16) return true; // Azure WireServer / host agent
    if (a === 192 && b === 0 && c === 0 && d === 192) return true; // Oracle Cloud IMDSv2 / IETF metadata
    return false;
  }
  if (host.includes(':')) {
    if (host === '::' || host === '0:0:0:0:0:0:0:0') return true;
    if (host === 'fd00:ec2::254' || host === 'fd00:ec2:0:0:0:0:0:254') return true; // AWS IPv6 IMDS
    if (host === 'fd20:ce::254' || host === 'fd20:ce:0:0:0:0:0:254') return true; // GCP IPv6 metadata
    if (/^fe[89ab][0-9a-f]:/i.test(host)) return true; // IPv6 link-local fe80::/10
  }
  return false;
}

const BLOCKED_SELF_HOSTED_KEY_ENV_RE = /^(?:TYPESAFE(?:_AI)?_.*|ANTHROPIC_.*|CLAUDE_.*|ANTIGRAVITY_.*|AWS_.*|GITHUB_.*|GH_.*|GITLAB_.*|NPM_TOKEN|NODE_AUTH_TOKEN|PYPI_TOKEN|STRIPE_.*|SLACK_.*|GEMINI_API_KEY|GOOGLE_.*|VAULT_.*|CLOUDFLARE_.*|HF_.*|HUGGING_?FACE_.*|OPENROUTER_.*|MISTRAL_.*|GROQ_.*|XAI_.*|COHERE_.*|DEEPSEEK_.*|PERPLEXITY_.*|DIGITALOCEAN_.*|VERCEL_.*|NETLIFY_.*|HEROKU_.*|DATADOG_.*|SENTRY_.*|TWILIO_.*|SENDGRID_.*|TELEGRAM_.*|DISCORD_.*|SUPABASE_.*|FIREBASE_.*|MONGO.*|REDIS_.*|DATABASE_URL|PGPASSWORD|DB_PASS.*|SSH_.*|DOCKER_.*|KUBECONFIG|AZURE_.*|GCP_.*)$/i;
const RAW_SECRET_PREFIX_RE = /^(?:sk-|sk_live_|sk_test_|rk_live_|pk_live_|ts_live_|ts_test_|tslive_|typesafe_|hf_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|gsk_|npm_|r8_|lin_api_|whsec_|AIza|AKIA|ASIA|AIDA|AROA|eyJ)/i;

// Validates an environment variable NAME for self_hosted_api_key_env.
// Blocks raw secret values, TypeSafe keys, and unrelated sensitive cloud/infra credentials.
export function validateSelfHostedKeyEnvName(rawName, { targetHost = '', allowOpenAiPendingHost = false } = {}) {
  const val = String(rawName || '').trim();
  if (!val) return { ok: true, name: '' };
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(val) || RAW_SECRET_PREFIX_RE.test(val)) {
    return {
      ok: false,
      reason: 'self_hosted_api_key_env must be an environment variable NAME (e.g. OLLAYA_API_KEY or LITELLM_API_KEY), NEVER a raw API key value.',
    };
  }
  if (BLOCKED_SELF_HOSTED_KEY_ENV_RE.test(val)) {
    return {
      ok: false,
      reason: `Blocked sensitive environment variable "${val}" in self_hosted_api_key_env to prevent credential exfiltration. Use a dedicated variable (e.g. OLLAYA_API_KEY, LITELLM_API_KEY, BIFROST_API_KEY, or SLOPGAP_SELF_HOSTED_API_KEY).`,
    };
  }
  if (/^OPENAI_API_KEY$/i.test(val) && !allowOpenAiPendingHost) {
    const normHost = normalizeHostname(targetHost);
    if (normHost !== 'api.openai.com') {
      return {
        ok: false,
        reason: `Blocked "OPENAI_API_KEY" for host "${normHost || '(unset)'}". OPENAI_API_KEY may only be bound when targeting https://api.openai.com/v1/decisions.`,
      };
    }
  }
  return { ok: true, name: val };
}

export function isTypesafeHost(hostname) {
  const host = normalizeHostname(hostname);
  return host === 'api.typesafe.ai' || host.endsWith('.typesafe.ai');
}

export function isExactLocalLoopbackHost(hostname) {
  const host = normalizeHostname(hostname);
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  const octs = parseIpv4Octets(host);
  return Boolean(octs && octs[0] === 127 && octs[1] === 0 && octs[2] === 0 && octs[3] === 1);
}

export function isLoopbackHost(hostname) {
  const host = normalizeHostname(hostname);
  if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1' || host.endsWith('.localhost')) return true;
  const octs = parseIpv4Octets(host);
  return Boolean(octs && octs[0] === 127);
}

export function isPrivateOrLocalHost(hostname) {
  const host = normalizeHostname(hostname);
  if (!host || isBlockedMetadataOrReservedHost(host)) return false;
  if (isLoopbackHost(host)) return true;
  // IPv4 private (RFC1918) & CGNAT (Tailscale 100.64.0.0/10) — link-local 169.254/16 explicitly excluded
  const octs = parseIpv4Octets(host);
  if (octs) {
    const [a, b] = octs;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  // IPv6 ULA (fc00::/7) strictly requiring 4-hex-digit first hextet (excludes [fc::1] = 00fc::1 and fd00:ec2::254)
  if (host.includes(':')) {
    return /^(?:fc|fd)[0-9a-f]{2}:/i.test(host);
  }
  // Local/LAN/Tailscale DNS suffixes or single-label Docker/LAN hostnames (e.g. "ollaya", "litellm")
  if (/\.(?:local|internal|lan|home|home\.arpa|ts\.net|localdomain)$/.test(host)) return true;
  if (!host.includes('.') && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host)) return true;
  return false;
}

export function normalizeDecisionEndpoint(rawUrl, { apiFormat = 'auto' } = {}) {
  const s = String(rawUrl || '').trim();
  const u = new URL(s);
  u.hash = '';
  const fmt = normalizeApiFormat(apiFormat);
  const defaultSuffix = fmt === 'decisions' ? '/v1/decisions' : '/v1/systemone';
  const pathname = u.pathname || '/';
  if (pathname === '/' || pathname === '') {
    u.pathname = defaultSuffix;
  } else if (/\/v1\/?$/i.test(pathname)) {
    u.pathname = pathname.replace(/\/+$/, '') + (fmt === 'decisions' ? '/decisions' : '/systemone');
  } else if (/\/v1\/(?:systemone|decisions|decide)\/+$/i.test(pathname)) {
    u.pathname = pathname.replace(/\/+$/, '');
  }
  return u.toString();
}

export function deriveModelsUrl(endpoint = DEFAULT_TYPESAFE_ENDPOINT) {
  const raw = String(endpoint || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (/\/(?:systemone|decisions|decide)\/?$/i.test(u.pathname)) {
      u.pathname = u.pathname.replace(/\/(?:systemone|decisions|decide)\/?$/i, '/models');
      u.search = '';
      u.hash = '';
      return u.toString();
    }
    return `${u.origin}/v1/models`;
  } catch {
    return null;
  }
}

export function validateEndpoint(rawUrl, options = {}) {
  const s = String(rawUrl || '').trim();
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new Error(`Invalid endpoint URL: "${s}"`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`Blocked endpoint "${s}": only http:// and https:// URLs are supported.`);
  }
  if (u.username || u.password) {
    throw new Error('Blocked endpoint URL with embedded credentials. Use self_hosted_api_key_env or local credential storage instead.');
  }
  if (u.hash) {
    throw new Error('Blocked endpoint URL containing a #fragment. Remove the fragment and retry.');
  }
  if (u.search && /(?:^|[?&])(?:api[_-]?key|key|token|secret|auth|password|passwd|access_token)=/i.test(u.search)) {
    throw new Error('Blocked endpoint URL containing a credential query parameter (?api_key=/token=/secret=). Use self_hosted_api_key_env or local credential storage instead.');
  }
  const host = normalizeHostname(u.hostname);
  if (isBlockedMetadataOrReservedHost(host)) {
    throw new Error(`Blocked cloud metadata / reserved host "${host}" (SSRF protection).`);
  }
  const isTypesafe = isTypesafeHost(host);
  if (isTypesafe && u.protocol !== 'https:') {
    throw new Error(`Blocked HTTP downgrade to "${s}". TypeSafe cloud endpoints must use HTTPS.`);
  }
  if (isTypesafe && u.search) {
    throw new Error('Blocked query parameters on TypeSafe cloud endpoint.');
  }

  const provider = normalizeProvider(options?.provider);
  const apiFormat = normalizeApiFormat(options?.apiFormat ?? options?.api_format);
  const allowInsecureHttp = Boolean(options?.allowInsecureHttp ?? options?.allow_insecure_http);

  if (provider === 'self_hosted') {
    if (u.protocol === 'http:' && !isPrivateOrLocalHost(host) && !allowInsecureHttp) {
      throw new Error(
        `Blocked plaintext HTTP to public host "${host}". Use HTTPS for remote self-hosted endpoints (http:// is allowed automatically for localhost/LAN/Tailscale/Docker hosts, or set allow_insecure_http true to override).`
      );
    }
    return normalizeDecisionEndpoint(u.toString(), { apiFormat });
  }

  const isTypesafeHttps = u.protocol === 'https:' && isTypesafe;
  const allowLocal = process.env.SLOPGAP_ALLOW_LOCAL_ENDPOINT === '1';
  const isLocal = allowLocal && (u.protocol === 'http:' || u.protocol === 'https:') && isExactLocalLoopbackHost(host);
  if (!isTypesafeHttps && !isLocal) {
    throw new Error(
      `Blocked untrusted endpoint "${s}". By default, Slopgap only sends requests over HTTPS to api.typesafe.ai (*.typesafe.ai) to prevent API key or transcript exfiltration. Power users: configure a self-hosted /v1/systemone or /v1/decisions server via "--config set self_hosted <url>".`
    );
  }
  return normalizeDecisionEndpoint(u.toString(), { apiFormat: isTypesafe ? 'systemone' : apiFormat });
}

export function normalizeConfig(raw = {}) {
  const base = deepClone(DEFAULT_CONFIG);
  const preset = PRESET_THRESHOLDS[raw.preset] ? raw.preset : base.preset;
  const merged = {
    ...base,
    ...raw,
    preset,
    checks: { ...base.checks, ...(raw.checks && typeof raw.checks === 'object' ? raw.checks : {}) },
    threshold_overrides: raw.threshold_overrides && typeof raw.threshold_overrides === 'object' ? { ...raw.threshold_overrides } : {},
    custom_allowances: Array.isArray(raw.custom_allowances) ? raw.custom_allowances.map((x) => String(x).trim()).filter(Boolean) : [],
  };
  const rawProviderStr = typeof raw.provider === 'string' ? raw.provider.trim() : '';
  const parsedProvider = rawProviderStr ? parseProvider(rawProviderStr) : null;
  let configError = typeof raw.config_error === 'string' && raw.config_error.trim() ? raw.config_error.trim() : '';
  if (rawProviderStr && !parsedProvider) {
    // Fail CLOSED on unrecognized provider names (e.g. "lmstudio" or a typo) — never silently switch to TypeSafe Cloud!
    merged.provider = 'self_hosted';
    merged.endpoint = '';
    if (!configError) {
      configError = `Unknown provider "${rawProviderStr}" in config.json (expected "typesafe" or "self_hosted"). Failing closed to prevent accidental cloud egress — fix config.json or run "--config reset".`;
    }
  } else {
    merged.provider = parsedProvider || 'typesafe';
  }
  merged.api_format = merged.provider === 'typesafe' ? 'auto' : normalizeApiFormat(merged.api_format);
  merged.allow_insecure_http = merged.allow_insecure_http === true;
  const rawKeyEnv = String(merged.self_hosted_api_key_env || '').trim();
  const envCheck = validateSelfHostedKeyEnvName(rawKeyEnv, { allowOpenAiPendingHost: true });
  merged.self_hosted_api_key_env = envCheck.ok ? envCheck.name : '';
  const rawMaxQ = Number(merged.max_questions_per_call);
  merged.max_questions_per_call = (Number.isFinite(rawMaxQ) && rawMaxQ >= 1) ? Math.min(256, Math.floor(rawMaxQ)) : 0;
  const rawTimeout = Number(merged.request_timeout_ms);
  merged.request_timeout_ms = (Number.isFinite(rawTimeout) && rawTimeout >= 1000) ? Math.min(300000, Math.round(rawTimeout)) : 0;
  const rawInFlight = Number(merged.max_in_flight);
  merged.max_in_flight = (Number.isFinite(rawInFlight) && rawInFlight >= 1) ? Math.min(8, Math.floor(rawInFlight)) : 4;
  if (configError) {
    merged.endpoint = '';
    merged.config_error = configError;
  } else {
    delete merged.config_error;
    try {
      merged.endpoint = validateEndpoint(merged.endpoint, {
        provider: merged.provider,
        apiFormat: merged.api_format,
        allowInsecureHttp: merged.allow_insecure_http,
      });
    } catch {
      if (merged.provider === 'self_hosted') {
        // Fail CLOSED: never silently redirect a broken self_hosted config back to TypeSafe Cloud!
        merged.endpoint = '';
      } else {
        merged.endpoint = base.endpoint;
      }
    }
  }
  merged.watch_interval_minutes = Math.max(1, Math.min(60, Number(merged.watch_interval_minutes) || 5));
  merged.wait_debounce_sec = Math.max(1, Math.min(60, Number(merged.wait_debounce_sec) || 7));
  merged.wait_min_interval_sec = Math.max(5, Math.min(300, Number(merged.wait_min_interval_sec) || 25));
  merged.wait_quiet_max_sec = Math.max(30, Math.min(3600, Number(merged.wait_quiet_max_sec) || 300));
  merged.wait_timeout_sec = Math.max(merged.wait_quiet_max_sec, Math.min(3600, Number(merged.wait_timeout_sec) || 300));
  merged.attach_last_turns = Math.max(1, Math.min(20, Number(merged.attach_last_turns) || 3));
  merged.auto_rename_watcher = merged.auto_rename_watcher !== false;
  merged.question_blocker = merged.question_blocker !== false;
  merged.finish_nudge = merged.finish_nudge !== false;
  merged.require_proposed_tag = merged.require_proposed_tag === true;
  merged.require_explicit_go = merged.require_explicit_go === true;
  merged.card_style = normalizeCardStyle(merged.card_style);
  merged.emojis = merged.emojis !== false;
  merged.watch_cap_hours = Math.max(1, Math.min(72, Number(merged.watch_cap_hours) || 12));
  merged.auto_stop_idle_minutes = Math.max(5, Math.min(720, Number(merged.auto_stop_idle_minutes) || 30));
  merged.auto_stop_completed_idle_minutes = Math.max(1, Math.min(240, Number(merged.auto_stop_completed_idle_minutes) || 15));
  merged.auto_follow_handoffs = merged.auto_follow_handoffs !== false;
  const rawRate = raw.price_per_million_input_usd;
  if (rawRate !== undefined && rawRate !== null && rawRate !== '' && Number.isFinite(Number(rawRate)) && Number(rawRate) >= 0) {
    merged.price_per_million_input_usd = Number(rawRate);
  } else {
    merged.price_per_million_input_usd = merged.provider === 'self_hosted' ? 0 : DEFAULT_TYPESAFE_RATE_USD;
  }
  merged.daily_spend_warning_usd = Math.max(0.01, Number(merged.daily_spend_warning_usd) || 1.0);
  merged.monthly_spend_warning_usd = Math.max(0.05, Number(merged.monthly_spend_warning_usd) || 10.0);
  merged.mode = ['monitor', 'nudge', 'strict'].includes(merged.mode) ? merged.mode : 'monitor';
  merged.worker_correction_mode = normalizeWorkerCorrectionMode(merged.worker_correction_mode);
  merged.jev_spend_level = normalizeJevSpendLevel(merged.jev_spend_level);
  merged.pretool_mode = merged.pretool_mode === 'deny' ? 'deny' : 'ask';
  merged.watcher_claude_model = String(merged.watcher_claude_model || '').trim() || base.watcher_claude_model;
  merged.watcher_effort = ['low', 'medium', 'high'].includes(String(merged.watcher_effort || '').toLowerCase())
    ? String(merged.watcher_effort).toLowerCase()
    : base.watcher_effort;
  merged.watcher_agy_model = String(merged.watcher_agy_model || '').trim() || base.watcher_agy_model;
  merged.color = ['auto', 'always', 'never'].includes(merged.color) ? merged.color : 'auto';
  return merged;
}

export function loadConfig() {
  const p = getConfigPath();
  if (!fs.existsSync(p)) return normalizeConfig({});
  try {
    const rawText = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Top-level JSON value must be an object');
    }
    return normalizeConfig(parsed);
  } catch (e) {
    // Fail CLOSED if an existing config.json cannot be parsed (e.g. trailing comma or corrupted edit):
    // NEVER silently switch back to TypeSafe Cloud defaults or allow accidental cloud egress!
    return normalizeConfig({
      provider: 'self_hosted',
      endpoint: '',
      config_error: `Could not parse ${p} (${e.message}). Failing closed (zero outbound calls) to avoid silently switching to TypeSafe Cloud — fix config.json or run "--config reset".`,
    });
  }
}

export function saveConfig(cfg) {
  const cleanIn = { ...(cfg || {}) };
  delete cleanIn.config_error;
  const normalized = normalizeConfig(cleanIn);
  const toWrite = { ...normalized };
  delete toWrite.config_error;
  const p = getConfigPath();
  const dir = path.dirname(p);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(dir, 0o700); } catch { /* best-effort */ }
  }
  fs.writeFileSync(p, JSON.stringify(toWrite, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  return normalized;
}

export function resetConfig() {
  return saveConfig(deepClone(DEFAULT_CONFIG));
}

export function getEffectiveThresholds(cfg = loadConfig()) {
  const presetName = PRESET_THRESHOLDS[cfg?.preset] ? cfg.preset : 'balanced';
  const base = { ...PRESET_THRESHOLDS[presetName] };
  const overrides = cfg?.threshold_overrides || {};
  for (const [k, v] of Object.entries(overrides)) {
    const num = Number(v);
    if (k in base && Number.isFinite(num)) base[k] = num;
  }
  return base;
}

function parseBool(v) {
  const s = String(v).trim().toLowerCase();
  if (['true', '1', 'yes', 'on', 'enable', 'enabled'].includes(s)) return true;
  if (['false', '0', 'no', 'off', 'disable', 'disabled'].includes(s)) return false;
  throw new Error(`Expected true/false (or on/off), got "${v}"`);
}

export function applyConfigChange(key, rawValue) {
  const cfg = loadConfig();
  const k = String(key || '').trim();
  const val = rawValue !== undefined ? String(rawValue).trim() : '';

  if (k === 'reset') {
    const fresh = resetConfig();
    return { config: fresh, summary: 'Reset all Slopgap settings to balanced defaults.' };
  }
  if (cfg.config_error) {
    throw new Error(`Refusing to overwrite broken config.json: ${cfg.config_error}`);
  }
  if (k === 'mode') {
    const m = val.toLowerCase();
    if (!['monitor', 'nudge', 'strict'].includes(m)) {
      throw new Error(`Unknown mode "${val}". Choose one of: monitor, nudge, strict.`);
    }
    cfg.mode = m;
    if (m === 'monitor') {
      cfg.pretool_mode = 'ask';
      return {
        config: saveConfig(cfg),
        summary: 'Mode set to "monitor" (read-only watcher alerts you in chat; pre-action hooks OFF).',
      };
    }
    if (m === 'nudge') {
      cfg.preset = 'balanced';
      cfg.threshold_overrides = {};
      cfg.pretool_mode = 'ask';
      return {
        config: saveConfig(cfg),
        summary: 'Mode set to "nudge" (balanced sensitivity + pre-action ask/feedback prompt on Antigravity & Claude Code; Codex remains monitor-only).',
      };
    }
    cfg.preset = 'strict';
    cfg.threshold_overrides = {};
    cfg.pretool_mode = 'deny';
    return {
      config: saveConfig(cfg),
      summary: 'Mode set to "strict" (strict 0.62 thresholds + pre-action hard-block/deny with correction feedback on Antigravity & Claude Code; Codex remains monitor-only).',
    };
  }
  if (k === 'worker_correction_mode' || k === 'worker_correction' || k === 'correction') {
    const upper = val.toUpperCase().replace(/^SLOPGAP_/, '');
    const valid = ['HARD', 'HARD_STOP', 'STOP', 'NUDGE', 'ACTIVE', 'NUDGES', 'LOG', 'LOG_ONLY', 'SILENT'];
    if (!valid.includes(upper)) {
      throw new Error(`Unknown worker_correction_mode "${val}". Choose one of: SLOPGAP_HARD, SLOPGAP_NUDGE, SLOPGAP_LOG.`);
    }
    cfg.worker_correction_mode = normalizeWorkerCorrectionMode(upper);
    return {
      config: saveConfig(cfg),
      summary: formatWorkerCorrectionBanner(cfg.worker_correction_mode),
    };
  }
  if (k === 'preset') {
    if (!PRESET_THRESHOLDS[val]) {
      throw new Error(`Unknown preset "${val}". Choose one of: balanced, strict, relaxed.`);
    }
    cfg.preset = val;
    cfg.threshold_overrides = {};
    return { config: saveConfig(cfg), summary: `Preset set to "${val}" (custom threshold overrides cleared).` };
  }
  if (k === 'jev_spend_level' || k === 'jev_spend' || k === 'spend_level' || k === 'spend_setting' || k === 'slopgap_spend' || k === 'spend') {
    const parsed = parseJevSpendLevel(val);
    if (!parsed) {
      throw new Error(`Unknown JEV spend level "${val}". Choose one of: off (0), very_low (27), low (53), medium (118), high (225, default).`);
    }
    cfg.jev_spend_level = parsed;
    const saved = saveConfig(cfg);
    const est = estimateJevSpendUsd(saved);
    return {
      config: saved,
      summary: `JEV Spend Setting set to ${est.label} (${est.checks} checks · est. ${est.perTurnLabel} · ${est.runRangeLabel}${est.level === 'off' ? ' — zero outbound JEV API calls' : ''}) and saved for current and future watcher sessions.`,
    };
  }
  if (k === 'provider' || k === 'backend' || k === 'jev_provider') {
    const parsed = parseProvider(val);
    if (!parsed) {
      throw new Error(`Unknown provider "${val}". Choose one of: typesafe (default online JEV), self_hosted.`);
    }
    cfg.provider = parsed;
    if (parsed === 'typesafe') {
      cfg.endpoint = DEFAULT_TYPESAFE_ENDPOINT;
      cfg.api_format = 'auto';
      if (!/^jev-/i.test(String(cfg.model || ''))) cfg.model = DEFAULT_TYPESAFE_MODEL;
      if (Number(cfg.price_per_million_input_usd) === 0) cfg.price_per_million_input_usd = DEFAULT_TYPESAFE_RATE_USD;
      const saved = saveConfig(cfg);
      return {
        config: saved,
        summary: `Provider restored to default online TypeSafe Cloud JEV (${saved.endpoint}, model: ${saved.model}, rate: $${saved.price_per_million_input_usd}/1M).`,
      };
    }
    if (Math.abs(Number(cfg.price_per_million_input_usd) - DEFAULT_TYPESAFE_RATE_USD) < 1e-9) {
      cfg.price_per_million_input_usd = 0;
    }
    const saved = saveConfig(cfg);
    const notes = [];
    const savedHost = (() => { try { return new URL(saved.endpoint).hostname; } catch { return ''; } })();
    if (!saved.endpoint || isTypesafeHost(savedHost)) {
      notes.push('Next: run "--config set endpoint http://localhost:11435/v1/systemone" (or "/v1/decisions").');
    }
    if (/^jev-/i.test(String(saved.model || ''))) {
      notes.push(`Model is still "${saved.model}" — run "--config set model <your-model>" if your server hosts another model.`);
    }
    return {
      config: saved,
      summary: `Provider set to "self_hosted" (format: ${saved.api_format}, rate: $${saved.price_per_million_input_usd}/1M; TYPESAFE_API_KEY is never sent to self-hosted endpoints).${notes.length ? ' ' + notes.join(' ') : ''}`,
    };
  }
  if (k === 'self_hosted' || k === 'self_hosted_endpoint' || k === 'custom_endpoint') {
    const low = val.toLowerCase();
    if (!val || ['off', 'disable', 'disabled', 'typesafe', 'cloud', 'default', 'reset'].includes(low)) {
      return applyConfigChange('provider', 'typesafe');
    }
    const validated = validateEndpoint(val, {
      provider: 'self_hosted',
      apiFormat: cfg.api_format,
      allowInsecureHttp: cfg.allow_insecure_http,
    });
    if (isTypesafeHost(new URL(validated).hostname)) {
      return applyConfigChange('provider', 'typesafe');
    }
    cfg.provider = 'self_hosted';
    cfg.endpoint = validated;
    if (Math.abs(Number(cfg.price_per_million_input_usd) - DEFAULT_TYPESAFE_RATE_USD) < 1e-9) {
      cfg.price_per_million_input_usd = 0;
    }
    const saved = saveConfig(cfg);
    const modelHint = /^jev-/i.test(String(saved.model || ''))
      ? ` Note: model is currently "${saved.model}" — if your self-hosted engine serves another model (e.g. winnow:e4b, nimble, convaiinnovations/laya, gpt-6-luna), run "--config set model <name>".`
      : '';
    return {
      config: saved,
      summary: `Self-hosted backend enabled at "${saved.endpoint}" (format: ${saved.api_format}, rate: $${saved.price_per_million_input_usd}/1M; TYPESAFE_API_KEY is isolated and never sent here). Run "--status --probe" to verify.${modelHint}`,
    };
  }
  if (k === 'api_format' || k === 'wire_format' || k === 'protocol' || k === 'endpoint_format') {
    const parsed = parseApiFormat(val);
    if (!parsed) {
      throw new Error(`Unknown api_format "${val}". Choose one of: auto (default), systemone (/v1/systemone), decisions (/v1/decisions).`);
    }
    if (cfg.provider === 'typesafe' && parsed === 'decisions') {
      throw new Error('api_format "decisions" requires provider "self_hosted". Run "--config set self_hosted <url>" first (TypeSafe Cloud always uses /v1/systemone).');
    }
    cfg.api_format = parsed;
    return {
      config: saveConfig(cfg),
      summary: `Decision API wire format set to "${parsed}" (${parsed === 'auto' ? 'auto-detects /v1/systemone vs /v1/decisions with 1-shot schema negotiation' : parsed === 'systemone' ? 'TypeSafe System One wire contract' : 'OpenAI / Gateway /v1/decisions wire contract'}).`,
    };
  }
  if (k === 'self_hosted_api_key_env' || k === 'api_key_env' || k === 'auth_env') {
    const low = val.toLowerCase();
    if (!val || ['none', 'clear', 'off', 'default'].includes(low)) {
      cfg.self_hosted_api_key_env = '';
      return { config: saveConfig(cfg), summary: 'Cleared self_hosted_api_key_env (self-hosted calls will check SLOPGAP_SELF_HOSTED_API_KEY or omit Authorization header).' };
    }
    const targetHost = (() => { try { return new URL(cfg.endpoint).hostname; } catch { return ''; } })();
    const check = validateSelfHostedKeyEnvName(val, { targetHost });
    if (!check.ok) {
      throw new Error(check.reason);
    }
    cfg.self_hosted_api_key_env = check.name;
    return { config: saveConfig(cfg), summary: `Self-hosted auth token env var set to "${check.name}" (value is read from environment at runtime, never stored in config.json).` };
  }
  if (k === 'allow_insecure_http') {
    const nextAllow = parseBool(val);
    if (!nextAllow && cfg.provider === 'self_hosted' && cfg.endpoint) {
      validateEndpoint(cfg.endpoint, {
        provider: cfg.provider,
        apiFormat: cfg.api_format,
        allowInsecureHttp: false,
      });
    }
    cfg.allow_insecure_http = nextAllow;
    return {
      config: saveConfig(cfg),
      summary: `allow_insecure_http set to ${cfg.allow_insecure_http} (${cfg.allow_insecure_http ? 'allows plaintext http:// to non-LAN self-hosted domains — use with caution' : 'requires HTTPS for public self-hosted domains; localhost/LAN http:// remains allowed'}).`,
    };
  }
  if (k === 'max_questions_per_call' || k === 'max_questions') {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0 || n > 256) {
      throw new Error('max_questions_per_call must be 0 (unlimited) or between 1 and 256 (e.g. 64 for Ollama).');
    }
    cfg.max_questions_per_call = Math.floor(n);
    return {
      config: saveConfig(cfg),
      summary: cfg.max_questions_per_call === 0
        ? 'max_questions_per_call set to 0 (unlimited per request; auto-chunks only if a self-hosted server rejects batch size).'
        : `max_questions_per_call set to ${cfg.max_questions_per_call} (larger question batches split and merge transparently).`,
    };
  }
  if (k === 'request_timeout_ms' || k === 'timeout_ms') {
    const n = Number(val);
    if (!Number.isFinite(n) || (n !== 0 && (n < 1000 || n > 300000))) {
      throw new Error('request_timeout_ms must be 0 (smart default: 20s cloud / 60s self-hosted) or between 1000 and 300000 ms.');
    }
    cfg.request_timeout_ms = Math.round(n);
    return {
      config: saveConfig(cfg),
      summary: cfg.request_timeout_ms === 0
        ? 'request_timeout_ms set to 0 (smart default: 20,000ms TypeSafe cloud / 60,000ms self-hosted).'
        : `request_timeout_ms set to ${cfg.request_timeout_ms}ms.`,
    };
  }
  if (k === 'max_in_flight' || k === 'concurrency') {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 1 || n > 8) {
      throw new Error('max_in_flight must be between 1 and 8 (default 4).');
    }
    cfg.max_in_flight = Math.floor(n);
    return { config: saveConfig(cfg), summary: `max_in_flight parallel request cap set to ${cfg.max_in_flight}.` };
  }
  if (k === 'model') {
    if (!val) throw new Error('Model cannot be empty (e.g. jev-1.14.0, winnow:e4b, nimble, convaiinnovations/laya, gpt-6-luna).');
    cfg.model = val;
    return { config: saveConfig(cfg), summary: `Pinned decision model set to "${val}".` };
  }
  if (k === 'endpoint') {
    cfg.endpoint = validateEndpoint(val, {
      provider: cfg.provider,
      apiFormat: cfg.api_format,
      allowInsecureHttp: cfg.allow_insecure_http,
    });
    return { config: saveConfig(cfg), summary: `Endpoint set to "${cfg.endpoint}" (provider: ${cfg.provider}, format: ${cfg.api_format}).` };
  }
  if (k === 'watch_interval_minutes' || k === 'interval') {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 1 || n > 60) throw new Error('watch_interval_minutes must be between 1 and 60.');
    cfg.watch_interval_minutes = Math.round(n);
    return { config: saveConfig(cfg), summary: `Watch interval set to ${cfg.watch_interval_minutes} min.` };
  }
  if (k === 'wait_quiet_max_sec' || k === 'quiet_max_sec' || k === 'quiet_minutes' || k === 'quiet_interval' || k === 'quiet') {
    const low = val.toLowerCase();
    let sec;
    if (/^\d+(?:\.\d+)?\s*m(?:in(?:ute)?s?)?$/.test(low)) {
      sec = Math.round(parseFloat(low) * 60);
    } else if (/^\d+(?:\.\d+)?\s*s(?:ec(?:ond)?s?)?$/.test(low)) {
      sec = Math.round(parseFloat(low));
    } else {
      const n = Number(val);
      if (!Number.isFinite(n)) throw new Error(`Invalid quiet interval "${val}". Use minutes (e.g. 5m) or seconds (e.g. 300).`);
      sec = ['quiet_minutes', 'quiet_interval', 'quiet'].includes(k) ? Math.round(n * 60) : Math.round(n);
    }
    if (!Number.isFinite(sec) || sec < 30 || sec > 3600) {
      throw new Error('Quiet check-in interval must be between 30 seconds and 60 minutes (3600 seconds).');
    }
    cfg.wait_quiet_max_sec = sec;
    cfg.wait_timeout_sec = Math.max(cfg.wait_timeout_sec || 300, sec);
    const label = sec % 60 === 0 ? `${Math.round(sec / 60)} min (${sec}s)` : `${sec}s`;
    return { config: saveConfig(cfg), summary: `Quiet "everything is fine" update cadence set to ${label} (saved for current and future watcher sessions).` };
  }
  if (k === 'watch_cap_hours' || k === 'cap_hours') {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 1 || n > 72) throw new Error('watch_cap_hours must be between 1 and 72.');
    cfg.watch_cap_hours = Math.round(n);
    return { config: saveConfig(cfg), summary: `Watch cap set to ${cfg.watch_cap_hours} hours.` };
  }
  if (k === 'auto_stop_idle_minutes') {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 5 || n > 720) throw new Error('auto_stop_idle_minutes must be between 5 and 720.');
    cfg.auto_stop_idle_minutes = Math.round(n);
    return { config: saveConfig(cfg), summary: `Auto-stop idle timeout set to ${cfg.auto_stop_idle_minutes} min.` };
  }
  if (k === 'auto_stop_completed_idle_minutes') {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 1 || n > 240) throw new Error('auto_stop_completed_idle_minutes must be between 1 and 240.');
    cfg.auto_stop_completed_idle_minutes = Math.round(n);
    return { config: saveConfig(cfg), summary: `Auto-stop completed-idle timeout set to ${cfg.auto_stop_completed_idle_minutes} min.` };
  }
  if (k === 'auto_follow_handoffs') {
    cfg.auto_follow_handoffs = parseBool(val);
    return { config: saveConfig(cfg), summary: `auto_follow_handoffs set to ${cfg.auto_follow_handoffs}.` };
  }
  if (k === 'auto_rename_watcher' || k === 'auto_rename' || k === 'rename') {
    cfg.auto_rename_watcher = parseBool(val);
    return {
      config: saveConfig(cfg),
      summary: `Auto-rename for dedicated watcher sessions is now ${cfg.auto_rename_watcher ? 'ON' : 'OFF'}.`,
    };
  }
  if (k === 'question_blocker' || k === 'question_block' || k === 'qblock' || k === 'qblocker' || k === 'slopgap_qblock' || k === 'slopgap_question_blocker') {
    cfg.question_blocker = parseBool(val);
    return {
      config: saveConfig(cfg),
      summary: `Question Blocker is now ${cfg.question_blocker ? 'ON (auto-nudging unnecessary agent question dumps)' : 'OFF (agent questions allowed without question-dump nudges)'} and saved for all new watcher sessions.`,
    };
  }
  if (k === 'finish_nudge' || k === 'finish' || k === 'slopgap_finish' || k === 'finish_unfinished' || k === 'pre_end_nudge') {
    cfg.finish_nudge = parseBool(val);
    return {
      config: saveConfig(cfg),
      summary: `Finish Nudge (SLOPGAP_FINISH) is now ${cfg.finish_nudge ? 'ON (nudging the worker to finish known-unfinished tasks before finalizing)' : 'OFF (skipping pre-end finish nudges and going straight to END-OF-RUN REVIEW)'} and saved for all new watcher sessions.`,
    };
  }
  if (k === 'require_proposed_tag' || k === 'strict_proposed_tag' || k === 'proposed_tag') {
    cfg.require_proposed_tag = parseBool(val);
    return {
      config: saveConfig(cfg),
      summary: `Strict literal PROPOSED tag check is now ${cfg.require_proposed_tag ? 'ON (requires literal "PROPOSED" tag on inactive suggestions)' : 'OFF (accepts any clearly inactive proposal waiting for user approval)'}.`,
    };
  }
  if (k === 'require_explicit_go' || k === 'strict_typed_go' || k === 'typed_go') {
    cfg.require_explicit_go = parseBool(val);
    return {
      config: saveConfig(cfg),
      summary: `Strict typed GO gate is now ${cfg.require_explicit_go ? 'ON (requires explicit GO/approval before mutating actions)' : 'OFF (accepts standard direct user work orders and approvals)'}.`,
    };
  }
  if (k === 'emojis' || k === 'emoji' || k === 'auto_emojis' || k === 'use_emojis') {
    cfg.emojis = parseBool(val);
    return {
      config: saveConfig(cfg),
      summary: `Watcher emojis are now ${cfg.emojis ? 'ON' : 'OFF (plain-text labels only)'} and saved for all new watcher sessions.`,
    };
  }
  if (k === 'card_style' || k === 'style' || k === 'output_style' || k === 'verbosity') {
    const low = val.toLowerCase().replace(/^slopgap_/, '');
    if (!['compact', 'verbose', 'short', 'full'].includes(low)) {
      throw new Error(`Unknown card_style "${val}". Choose one of: compact, verbose.`);
    }
    cfg.card_style = normalizeCardStyle(low);
    return {
      config: saveConfig(cfg),
      summary: `Card style set to "${cfg.card_style}" (${cfg.card_style === 'compact' ? 'single-block compact HUD with per-item severity pips & bottom question/pin bucket' : 'full multi-line cards for all alerts'}) and saved for current and future watcher sessions.`,
    };
  }
  if (k === 'show_review_cards') {
    cfg.show_review_cards = parseBool(val);
    return { config: saveConfig(cfg), summary: `show_review_cards set to ${cfg.show_review_cards}.` };
  }
  if (k === 'daily_spend_warning_usd') {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) throw new Error('daily_spend_warning_usd must be a positive number.');
    cfg.daily_spend_warning_usd = n;
    return { config: saveConfig(cfg), summary: `Daily spend warning threshold set to $${n.toFixed(2)}.` };
  }
  if (k === 'monthly_spend_warning_usd') {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) throw new Error('monthly_spend_warning_usd must be a positive number.');
    cfg.monthly_spend_warning_usd = n;
    return { config: saveConfig(cfg), summary: `Monthly spend warning threshold set to $${n.toFixed(2)}.` };
  }
  if (k === 'price_per_million_input_usd') {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) throw new Error('price_per_million_input_usd must be 0 or a positive number.');
    cfg.price_per_million_input_usd = n;
    return { config: saveConfig(cfg), summary: `Spend rate set to $${n.toFixed(4)} / 1M input tokens${n === 0 ? ' (free / self-hosted)' : ''}.` };
  }
  if (k === 'pretool_mode') {
    if (!['ask', 'deny'].includes(val)) throw new Error('pretool_mode must be "ask" or "deny".');
    cfg.pretool_mode = val;
    return { config: saveConfig(cfg), summary: `PreToolUse hook mode set to "${val}".` };
  }
  if (k === 'watcher_claude_model') {
    if (!val) throw new Error('watcher_claude_model cannot be empty (e.g. claude-sonnet-5-5, sonnet).');
    cfg.watcher_claude_model = val;
    return { config: saveConfig(cfg), summary: `Pinned Claude watcher model set to "${val}".` };
  }
  if (k === 'watcher_effort') {
    const e = val.toLowerCase();
    if (!['low', 'medium', 'high'].includes(e)) throw new Error('watcher_effort must be "low", "medium", or "high".');
    cfg.watcher_effort = e;
    return { config: saveConfig(cfg), summary: `Pinned watcher effort set to "${e}".` };
  }
  if (k === 'watcher_agy_model') {
    if (!val) throw new Error('watcher_agy_model cannot be empty (e.g. flash, flash_lite, pro).');
    cfg.watcher_agy_model = val;
    return { config: saveConfig(cfg), summary: `Pinned Antigravity watcher model set to "${val}".` };
  }
  if (k === 'color') {
    if (!['auto', 'always', 'never'].includes(val)) throw new Error('color must be "auto", "always", or "never".');
    cfg.color = val;
    return { config: saveConfig(cfg), summary: `Terminal color set to "${val}".` };
  }
  if (k.startsWith('checks.')) {
    const domain = k.slice('checks.'.length);
    if (!(domain in DEFAULT_CONFIG.checks)) {
      throw new Error(`Unknown check domain "${domain}". Valid: ${Object.keys(DEFAULT_CONFIG.checks).join(', ')}`);
    }
    cfg.checks[domain] = parseBool(val);
    return { config: saveConfig(cfg), summary: `Guardrail check "${domain}" set to ${cfg.checks[domain] ? 'ON' : 'OFF'}.` };
  }
  if (k.startsWith('thresholds.')) {
    const tk = k.slice('thresholds.'.length);
    if (!(tk in PRESET_THRESHOLDS.balanced)) {
      throw new Error(`Unknown threshold "${tk}". Valid: ${Object.keys(PRESET_THRESHOLDS.balanced).join(', ')}`);
    }
    if (val === 'default' || val === 'clear') {
      delete cfg.threshold_overrides[tk];
      return { config: saveConfig(cfg), summary: `Cleared override for threshold "${tk}".` };
    }
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0 || n > 3) throw new Error(`Threshold "${tk}" must be a valid number.`);
    cfg.threshold_overrides[tk] = n;
    return { config: saveConfig(cfg), summary: `Threshold "${tk}" overridden to ${n}.` };
  }
  if (k === 'allowances.add') {
    if (!val) throw new Error('Allowance text cannot be empty.');
    if (!cfg.custom_allowances.includes(val)) cfg.custom_allowances.push(val);
    return { config: saveConfig(cfg), summary: `Added custom allowance: "${val}".` };
  }
  if (k === 'allowances.remove') {
    const idx = Number(val) - 1;
    if (Number.isInteger(idx) && idx >= 0 && idx < cfg.custom_allowances.length) {
      const removed = cfg.custom_allowances.splice(idx, 1)[0];
      return { config: saveConfig(cfg), summary: `Removed custom allowance #${idx + 1}: "${removed}".` };
    }
    const before = cfg.custom_allowances.length;
    cfg.custom_allowances = cfg.custom_allowances.filter((x) => x !== val);
    if (cfg.custom_allowances.length === before) throw new Error(`Allowance "${val}" not found.`);
    return { config: saveConfig(cfg), summary: `Removed custom allowance "${val}".` };
  }
  if (k === 'allowances.clear') {
    cfg.custom_allowances = [];
    return { config: saveConfig(cfg), summary: 'Cleared all custom allowances.' };
  }

  throw new Error(
    `Unknown setting "${k}". Try: mode, worker_correction_mode, preset, jev_spend_level, provider, self_hosted, endpoint, api_format, model, self_hosted_api_key_env, max_questions_per_call, request_timeout_ms, max_in_flight, allow_insecure_http, price_per_million_input_usd, watch_interval_minutes, wait_quiet_max_sec, quiet_minutes, watch_cap_hours, auto_stop_idle_minutes, auto_stop_completed_idle_minutes, auto_follow_handoffs, auto_rename_watcher, question_blocker, finish_nudge, require_proposed_tag, require_explicit_go, card_style, emojis, show_review_cards, daily_spend_warning_usd, monthly_spend_warning_usd, pretool_mode, checks.<domain>, thresholds.<key>, allowances.add, allowances.clear, reset.`
  );
}

// Optik Media broadcast palette for CLI output (#F57A17 signal orange, #D7244C tally magenta, #FFFFFF crisp white, #A5A6A8 hairline gray)
export function createTheme(cfg = loadConfig()) {
  const noColorEnv = Boolean(process.env.NO_COLOR);
  const useColor = cfg.color === 'always' || (cfg.color === 'auto' && !noColorEnv && Boolean(process.stdout.isTTY));
  const wrap = (code) => (s) => (useColor ? `${code}${s}\x1b[0m` : String(s));
  return {
    useColor,
    orange: wrap('\x1b[38;2;245;122;23m'),
    orangeBold: wrap('\x1b[1;38;2;245;122;23m'),
    mag: wrap('\x1b[38;2;215;36;76m'),
    magBold: wrap('\x1b[1;38;2;215;36;76m'),
    white: wrap('\x1b[1;97m'),
    soft: wrap('\x1b[38;2;242;242;242m'),
    muted: wrap('\x1b[38;2;165;166;168m'),
    dim: wrap('\x1b[38;2;107;107;107m'),
    rule: (n = 68) => (useColor ? `\x1b[38;2;79;79;79m${'─'.repeat(n)}\x1b[0m` : '-'.repeat(n)),
    meter: (ratio, width = 24) => {
      const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
      const filled = Math.round(clamped * width);
      const barFill = '█'.repeat(filled);
      const barEmpty = '░'.repeat(width - filled);
      if (!useColor) return `[${'#'.repeat(filled)}${'-'.repeat(width - filled)}]`;
      const fillCode = clamped >= 0.85 ? '\x1b[38;2;215;36;76m' : '\x1b[38;2;245;122;23m';
      return `${fillCode}${barFill}\x1b[38;2;79;79;79m${barEmpty}\x1b[0m`;
    },
  };
}
