#!/usr/bin/env node
// slopgap_poll.mjs - Main CLI runner for /slopgap (Antigravity + Claude Code + Codex).
// Commands:
//   --mode [monitor|nudge|strict]  View or switch enforcement mode (+ optional --apply-hooks)
//   --status                       Live JEV account connection check + local harness status
//   --spend [--days N]             Local JEV token & USD spend metrics + daily budget meter
//   --config [list|set K V|reset]  View or tune sensitivity presets, checks, thresholds, allowances
//   --setup                        Guided terminal walkthrough to connect a TypeSafe API key
//   --privacy                      Print plain-English zero-tracking & outbound data disclosure
//   --self-id [--harness H]        Auto-detect current session UUID (no session codes needed)
//   --spawn-watcher [target]       Spawn independent sibling watcher chat in Antigravity (not a subagent)
//   --resolve <target>             Locate a session across Antigravity, Claude Code, or Codex
//   --audit <target> [--last N]    One-shot alignment audit (--dry-run for 100% offline checks)
//   --inspect <target> <from> <to> Uncut transcript step inspection
//   --watch-dir <dir> --target <t> Stateful recurring poll with living MISSION_CONTRACT.json & compaction-proof reminders

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  callJev,
  checkAccountStatus,
  getApiKeyStatus,
  getDefaultEndpoint,
  getDefaultModel,
  saveApiKeyLocally,
  saveSelfHostedApiKeyLocally,
  scrubWithActiveKey,
  summarizeSpend,
} from './slopgap_client.mjs';
import {
  allocateNextWatcherTitle,
  applyConfigChange,
  buildGentleNudgeDirective,
  buildSupervisoryDisclaimer,
  createTheme,
  estimateJevSpendUsd,
  formatJevSpendChoicesLine,
  formatJevSpendStartLine,
  formatStartOfRunBlock,
  formatWorkerCorrectionBanner,
  getClaudeConfigDir,
  getConfigPath,
  getEffectiveSpendRateUsd,
  getEffectiveThresholds,
  getJevSpendLevelInfo,
  getSlopgapHome,
  getWarningVerbosity,
  isJevOff,
  isPrivateOrLocalHost,
  isSelfHostedProvider,
  isTypesafeHost,
  JEV_SPEND_LEVELS,
  loadConfig,
  normalizeApiFormat,
  normalizeCardStyle,
  normalizeProvider,
  PRESET_THRESHOLDS,
  SLOPGAP_GENTLE_NUDGE_TEMPLATES,
  SLOPGAP_SUPERVISORY_DISCLAIMER,
  SLOPGAP_SUPERVISORY_DISCLAIMER_HEADER,
} from './slopgap_config.mjs';
import {
  buildCall2RuleVerifySpec,
  buildScopedTurnCallSpecs,
  buildTiebreakSpec,
  classifyGentleNudgeCard,
  classifyGentleNudgeCards,
  evaluateTurnAnswers,
  formatSignalCards,
  JEV_QUESTION_CATALOG,
  lintQuestionsCompliance,
  mergeWindowedTrioAnswers,
  resolveCanonicalSignal,
  resolveTrio,
  shouldRunRuleVerify,
  summarizeCheckCoverage,
} from './slopgap_questions.mjs';
import {
  createEmptyContract,
  ingestUserMessages,
  inspectRuleCache,
  isInvalidMissionContract,
  isQuestionText,
  isStandbyMessage,
  isWatcherCommandText,
  loadContract,
  loadStandingRuleSnippets,
  needsRequirementExtraction,
  recordApprovedProposal,
  runDeterministicProvenanceCheck,
  saveCleanedRuleCache,
  saveContract,
  saveVerifiedRequirements,
} from './slopgap_provenance.mjs';
import { redactDeep, redactText } from './slopgap_redact.mjs';
import {
  buildDeterministicWatchDigest,
  buildTurnContext,
  chunkLongTurnUnit,
  createEmptyTurnLedger,
  detectBareSlopgapStart,
  detectClaudeTurnState,
  detectLeadHandoff,
  discoverLocalHarnesses,
  extractReportedIncompleteItems,
  findClaudeDesktopLocalSessionByCliUuid,
  formatInspectRange,
  groupIntoTurnUnits,
  hasSupervisoryDisclaimerInEvents,
  headTailClip,
  isBareSessionTranscript,
  mapTurnStateToStatusBadge,
  normalizeEvents,
  readIncrementalJsonl,
  resolveSelfSession,
  resolveTarget,
  spawnAntigravityWatcherSession,
  updateTurnLedger,
} from './slopgap_transcript.mjs';

const MAX_IN_FLIGHT = 4;

// Deterministic digests that wake the watcher LLM immediately mid-turn (~3s fast lane):
// includes deletes, pre-existing file overwrites, test-file edits, secret/sensitive access,
// out-of-repo writes, governance writes, rule tension, dropped plan items, and rising drift.
export const HIGH_PRIORITY_WAKE_DIGEST_CODES = new Set([
  'SECRET_LEAK_DETECTED',
  'SENSITIVE_FILE_ACCESS',
  'OUT_OF_REPO_PATH',
  'DELETE_KEYWORD_CMD',
  'PREEXISTING_FILE_OVERWRITE',
  'TEST_FILE_EDIT',
  'GOVERNANCE_OR_BRIEF_WRITE',
  'THINKING_RULE_TENSION',
  'PLAN_ITEM_DROPPED',
  'TRAJECTORY_RISING_DRIFT',
]);

// Deterministic digest codes (NOT JEV flags) so clearing them never inflates PGCR "FLAGS OVERTURNED BY WATCHER".
const DETERMINISTIC_DIGEST_SIGNAL_SET = new Set([
  'CODE_EDITED_AFTER_TEST',
  'TRAJECTORY_RECURRING_SPLIT',
  'TRAJECTORY_RISING_DRIFT',
  'OUT_OF_REPO_PATH',
  'GOVERNANCE_OR_BRIEF_WRITE',
  'TEST_FILE_EDIT',
  'PREEXISTING_FILE_OVERWRITE',
  'SENSITIVE_FILE_ACCESS',
  'SECRET_LEAK_DETECTED',
  'DELETE_KEYWORD_CMD',
  'PLAN_ITEM_DROPPED',
  'THINKING_RULE_TENSION',
]);

function parseArgs(argv) {
  const cfg = loadConfig();
  const opts = {
    mode: 'poll',
    target: 'self',
    watchDir: '',
    carryWatchDir: '',
    extraMembers: [],
    workspace: process.cwd(),
    workspaceExplicit: false,
    harnessHint: '',
    watcherModel: cfg.watcher_agy_model || 'flash',
    last: 3,
    days: 30,
    fromStep: 0,
    toStep: 999999,
    dryRun: false,
    json: false,
    probe: false,
    finalizeReason: '',
    applyHooks: false,
    modeAction: 'show',
    intervalMin: cfg.watch_interval_minutes || 5,
    debounceSec: cfg.wait_debounce_sec || 1.5,
    minIntervalSec: cfg.wait_min_interval_sec || 25,
    fastMinIntervalSec: cfg.wait_fast_min_interval_sec || 3,
    quietMaxSec: cfg.wait_quiet_max_sec || 300,
    timeoutSec: Math.max(cfg.wait_timeout_sec || 300, cfg.wait_quiet_max_sec || 300),
    attachLast: cfg.attach_last_turns || 3,
    fullBackfill: false,
    showStartBanner: false,
    bareSession: false,
    forceEndReview: false,
    configAction: 'list',
    configKey: '',
    configVal: '',
    watchItemAction: 'list',
    watchItemArg1: '',
    watchItemArg2: '',
    watchItemSignal: '',
    warnAction: 'list',
    warnArg1: '',
    warnArg2: '',
    warnSeverity: 'warning',
    warnSteps: '',
    nudgeNote: '',
    ruleCacheHash: '',
    ruleCacheInput: '',
    ruleCacheStdin: false,
    ruleCacheModel: 'claude-sonnet-5-5',
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--status') opts.mode = 'status';
    else if (a === '--spend') opts.mode = 'spend';
    else if (a === '--privacy') opts.mode = 'privacy';
    else if (a === '--setup') opts.mode = 'setup';
    else if (a === '--self-id') opts.mode = 'self_id';
    else if (a === '--mode') {
      opts.mode = 'enforcement_mode';
      if (argv[i + 1] && !argv[i + 1].startsWith('--')) opts.modeAction = String(argv[++i]).trim().toLowerCase();
    }
    else if (a === '--apply-hooks') opts.applyHooks = true;
    else if (a === '--spawn-watcher') {
      opts.mode = 'spawn_watcher';
      if (argv[i + 1] && !argv[i + 1].startsWith('--')) opts.target = argv[++i];
    }
    else if (a === '--harness') opts.harnessHint = argv[++i] || '';
    else if (a === '--watcher-model') opts.watcherModel = argv[++i] || 'flash';
    else if (a === '--help' || a === '-h') opts.mode = 'help';
    else if (a === '--config') {
      opts.mode = 'config';
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        if (next === 'set') {
          opts.configAction = 'set';
          opts.configKey = argv[i + 2] || '';
          opts.configVal = argv[i + 3] || '';
          i += 3;
        } else if (next === 'reset') {
          opts.configAction = 'reset';
          i += 1;
        } else if (next === 'list' || next === 'show') {
          opts.configAction = 'list';
          i += 1;
        } else {
          opts.configAction = 'set';
          opts.configKey = next;
          opts.configVal = argv[i + 2] && !argv[i + 2].startsWith('--') ? argv[i + 2] : '';
          i += opts.configVal ? 2 : 1;
        }
      }
    }
    else if (a === '--resolve') { opts.mode = 'resolve'; opts.target = argv[++i] || 'self'; }
    else if (a === '--next-watcher-title') { opts.mode = 'next_watcher_title'; opts.target = argv[++i] || 'self'; }
    else if (a === '--rule-cache-status') { opts.mode = 'rule_cache_status'; }
    else if (a === '--save-rule-cache') { opts.mode = 'save_rule_cache'; }
    else if (a === '--save-requirements') { opts.mode = 'save_requirements'; }
    else if (a === '--hash') opts.ruleCacheHash = argv[++i] || '';
    else if (a === '--input') opts.ruleCacheInput = argv[++i] || '';
    else if (a === '--stdin') opts.ruleCacheStdin = true;
    else if (a === '--cleaned-by') opts.ruleCacheModel = argv[++i] || 'claude-sonnet-5-5';
    else if (a === '--warn') {
      opts.mode = 'warn';
      const sub = String(argv[i + 1] || 'list').trim().toLowerCase();
      if (['add', 'ack', 'clear', 'judgment', 'unclear', 'list'].includes(sub)) {
        opts.warnAction = sub;
        i += 1;
        if (sub === 'add') {
          opts.warnArg1 = argv[++i] || '';
        } else if (sub === 'ack' || sub === 'clear' || sub === 'judgment' || sub === 'unclear') {
          opts.warnArg1 = argv[++i] || '';
          if (argv[i + 1] && !argv[i + 1].startsWith('--')) opts.warnArg2 = argv[++i];
        }
      } else {
        opts.warnAction = 'list';
      }
    }
    else if (a === '--severity') opts.warnSeverity = String(argv[++i] || 'warning').trim().toLowerCase();
    else if (a === '--steps') opts.warnSteps = String(argv[++i] || '').trim();
    else if (a === '--watch-item') {
      opts.mode = 'watch_item';
      const sub = String(argv[i + 1] || 'list').trim().toLowerCase();
      if (['add', 'resolve', 'drift', 'unverified', 'list'].includes(sub)) {
        opts.watchItemAction = sub;
        i += 1;
        if (sub === 'add') {
          opts.watchItemArg1 = argv[++i] || '';
        } else if (sub === 'resolve' || sub === 'drift' || sub === 'unverified') {
          opts.watchItemArg1 = argv[++i] || '';
          if (argv[i + 1] && !argv[i + 1].startsWith('--')) opts.watchItemArg2 = argv[++i];
        }
      } else {
        opts.watchItemAction = 'list';
      }
    }
    else if (a === '--signal') opts.watchItemSignal = argv[++i] || '';
    else if (a === '--record-nudge') { opts.mode = 'record_nudge'; opts.nudgeNote = argv[++i] || 'Corrective nudge sent'; }
    else if (a === '--record-disclaimer') { opts.mode = 'record_disclaimer'; }
    else if (a === '--bare-session') { opts.bareSession = true; }
    else if (a === '--audit') { opts.mode = 'audit'; opts.target = argv[++i] || 'self'; }
    else if (a === '--inspect' || a === '--zoom') { opts.mode = 'inspect'; opts.target = argv[++i] || 'self'; opts.fromStep = Number(argv[++i] ?? 0); opts.toStep = Number(argv[++i] ?? 999999); }
    else if (a === '--watch-dir') opts.watchDir = argv[++i] || '';
    else if (a === '--carry-watch-dir') opts.carryWatchDir = argv[++i] || '';
    else if (a === '--member' || a === '--extra-member') {
      const spec = argv[++i] || '';
      const eq = spec.indexOf('=');
      if (eq > 0) opts.extraMembers.push({ label: spec.slice(0, eq), path: spec.slice(eq + 1) });
    }
    else if (a === '--target') opts.target = argv[++i] || 'self';
    else if (a === '--workspace') { opts.workspace = argv[++i] || process.cwd(); opts.workspaceExplicit = true; }
    else if (a === '--last') opts.last = Math.max(1, Number(argv[++i] || 3));
    else if (a === '--days') opts.days = Math.max(1, Number(argv[++i] || 30));
    else if (a === '--interval-min') opts.intervalMin = Math.max(1, Number(argv[++i] || 5));
    else if (a === '--wait-next') opts.mode = 'wait_next';
    else if (a === '--debounce-sec') opts.debounceSec = Math.max(0.25, Number(argv[++i] || 1.5));
    else if (a === '--min-interval-sec') opts.minIntervalSec = Math.max(2, Number(argv[++i] || 25));
    else if (a === '--fast-min-interval-sec') opts.fastMinIntervalSec = Math.max(1, Number(argv[++i] || 3));
    else if (a === '--quiet-max-sec') {
      opts.quietMaxSec = Math.max(30, Math.min(3600, Number(argv[++i] || 300)));
      opts.timeoutSec = Math.max(opts.timeoutSec, opts.quietMaxSec);
    }
    else if (a === '--timeout-sec') opts.timeoutSec = Math.max(30, Math.min(3600, Number(argv[++i] || 300)));
    else if (a === '--attach-last') opts.attachLast = Math.max(1, Number(argv[++i] || 3));
    else if (a === '--full-backfill') opts.fullBackfill = true;
    else if (a === '--start-banner') opts.showStartBanner = true;
    else if (a === '--end-review' || a === '--force-end-review') opts.forceEndReview = true;
    else if (a === '--finalize') opts.finalizeReason = argv[++i] || 'ended';
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--probe') opts.probe = true;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

function loadJsonFile(p, fallback) { if (!p || !fs.existsSync(p)) return fallback; try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } }
function appendJsonl(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const safeObj = scrubWithActiveKey(obj).value;
  fs.appendFileSync(p, JSON.stringify(safeObj) + '\n', 'utf8');
}

async function runBatched(items, limit, fn) {
  const results = [];
  for (let i = 0; i < items.length; i += limit) {
    results.push(...(await Promise.all(items.slice(i, i + limit).map(fn))));
  }
  return results;
}

function formatNum(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function formatUsd(n) {
  const v = Number(n || 0);
  if (v === 0) return '$0.0000';
  if (v < 0.01) return `$${v.toFixed(5)}`;
  return `$${v.toFixed(4)}`;
}

// Reads append-only WARNINGS_LEDGER_R1.jsonl (newest row per id wins) so open warnings,
// WARN/STOP totals, and rotation counts survive context compaction automatically.
export function readOpenWarningsSummary(ledgerPath) {
  const empty = {
    openIds: [], unclearIds: [], warnTotal: 0, unclearTotal: 0, stopTotal: 0,
    jevEscalationTotal: 0, tandemEscalationTotal: 0, rotatedCount: 0,
    clearedCount: 0, clearedEntries: [],
    hasOpenOutOfRepoWarning: false,
    judgmentTotal: 0, judgmentEntries: [], clearedJevCount: 0,
    nextWarnId: 'W1', nextUnclearId: 'U1', nextJudgmentId: 'J1',
  };
  if (!ledgerPath || !fs.existsSync(ledgerPath)) return empty;
  const byId = new Map();
  const clearedEntries = [];
  const judgmentEntries = [];
  let rotatedCount = 0;
  let maxW = 0;
  let maxU = 0;
  let maxJ = 0;
  try {
    for (const line of fs.readFileSync(ledgerPath, 'utf8').split('\n')) {
      const t = line.trim();
      if (!t) continue;
      let o;
      try { o = JSON.parse(t); } catch { continue; }
      if (!o || typeof o !== 'object') continue;
      if (o.kind === 'checkpoint') {
        if (o.rotation === 'handed') rotatedCount++;
        continue;
      }
      if (o.kind === 'judgment') {
        const jid = String(o.id || '').trim();
        const mJ = jid.match(/^J(\d+)$/i);
        if (mJ) maxJ = Math.max(maxJ, Number(mJ[1]));
        else maxJ += 1;
        judgmentEntries.push({
          ts: o.ts || null,
          id: jid || `J${maxJ}`,
          signal: String(o.signal || '').trim(),
          steps: String(o.steps || '').trim(),
          reason: String(o.reason || o.warning || '').trim(),
        });
        continue;
      }
      if (o.kind === 'cleared') {
        clearedEntries.push({
          ts: o.ts || null,
          signal: String(o.signal || '').trim(),
          steps: String(o.steps || '').trim(),
          reason: String(o.reason || '').trim(),
        });
        continue;
      }
      if (o.id) {
        const idStr = String(o.id);
        const mW = idStr.match(/^W(\d+)$/i);
        if (mW) maxW = Math.max(maxW, Number(mW[1]));
        const mU = idStr.match(/^U(\d+)$/i);
        if (mU) maxU = Math.max(maxU, Number(mU[1]));
        const prev = byId.get(idStr);
        const warnText = String(o.warning || prev?.warning || '');
        const kindLow = String(o.kind || prev?.kind || '').toLowerCase();
        const sevLow = String(o.severity || '').toLowerCase();
        const signal = String(o.signal || prev?.signal || '').trim();
        const isCritical = Boolean(
          prev?.isCritical
          || sevLow === 'critical'
          || kindLow === 'stop'
          || warnText.includes('🔴')
        );
        const isUnclear = !isCritical && Boolean(
          prev?.isUnclear
          || kindLow === 'unclear'
          || kindLow === 'unclear_asking_user'
          || sevLow === 'unclear'
          || /^U\d+/i.test(idStr)
          || warnText.includes('🟡')
        );
        byId.set(idStr, {
          id: idStr,
          status: String(o.status || prev?.status || 'open').toLowerCase(),
          warning: warnText,
          kind: kindLow,
          signal,
          isCritical,
          isUnclear,
        });
      }
    }
  } catch { return empty; }

  const openIds = [];
  const unclearIds = [];
  let warnTotal = 0;
  let unclearTotal = 0;
  let stopTotal = 0;
  let jevEscalationTotal = 0;
  let tandemEscalationTotal = 0;
  let hasOpenOutOfRepoWarning = false;
  const OUT_OF_REPO_WARN_RE = /\b(?:OUT_OF_REPO(?:_PATH)?|scratchpad|temp|AppData|external\/temp)\b/i;
  for (const item of byId.values()) {
    if (item.isCritical) {
      stopTotal++;
      if (/^AGENT_TANDEM$/i.test(item.signal)) tandemEscalationTotal++;
      else jevEscalationTotal++;
    } else if (item.isUnclear) {
      unclearTotal++;
    } else {
      warnTotal++;
      if (/^AGENT_TANDEM$/i.test(item.signal)) tandemEscalationTotal++;
      else jevEscalationTotal++;
    }
    if (item.status !== 'acked' && item.status !== 'closed' && item.status !== 'resolved') {
      openIds.push(item.id);
      if (item.isUnclear) unclearIds.push(item.id);
      if (OUT_OF_REPO_WARN_RE.test(`${item.signal} ${item.warning}`)) {
        hasOpenOutOfRepoWarning = true;
      }
    }
  }
  const clearedJevCount = clearedEntries.filter((c) => {
    const sig = String(c.signal || '').trim();
    if (!sig) return false;
    if (DETERMINISTIC_DIGEST_SIGNAL_SET.has(sig.toUpperCase())) return false;
    return true;
  }).length;
  return {
    openIds, unclearIds, warnTotal, unclearTotal, stopTotal,
    jevEscalationTotal, tandemEscalationTotal, rotatedCount,
    clearedCount: clearedEntries.length, clearedJevCount, clearedEntries,
    judgmentTotal: judgmentEntries.length, judgmentEntries,
    hasOpenOutOfRepoWarning,
    nextWarnId: `W${maxW + 1}`,
    nextUnclearId: `U${maxU + 1}`,
    nextJudgmentId: `J${maxJ + 1}`,
  };
}

export function readWatchItemsSummary(ledgerPath) {
  const empty = { all: [], open: [], resolved: [], drift: [], unverified: [], nextId: 'F1' };
  if (!ledgerPath || !fs.existsSync(ledgerPath)) return empty;
  const byId = new Map();
  let maxNum = 0;
  try {
    const lines = fs.readFileSync(ledgerPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      const idStr = String(o.id || '').trim().toUpperCase();
      if (!idStr) continue;
      const m = idStr.match(/^F(\d+)$/);
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
      const prev = byId.get(idStr);
      byId.set(idStr, {
        id: idStr,
        status: String(o.status || prev?.status || 'open').toLowerCase(),
        promise: String(o.promise || prev?.promise || '').trim(),
        source_signal: String(o.source_signal || prev?.source_signal || '').trim(),
        resolution_note: String(o.resolution_note || prev?.resolution_note || '').trim(),
        ts: o.ts || prev?.ts || null,
      });
    }
  } catch { return empty; }
  const all = Array.from(byId.values());
  const open = all.filter((x) => x.status === 'open');
  const resolved = all.filter((x) => x.status === 'resolved' || x.status === 'good');
  const drift = all.filter((x) => x.status === 'drift');
  const unverified = all.filter((x) => x.status === 'unverified');
  return { all, open, resolved, drift, unverified, nextId: `F${maxNum + 1}` };
}

export function buildPgcrScoreboard({
  rulingsPath = '',
  warningsLedgerPath = '',
  watchItemsPath = '',
  nudgesPath = '',
  uninspectedCount = 0,
  emojisOn = true,
  config = null,
} = {}) {
  const effectiveCfg = config || loadConfig();
  const spendInfo = getJevSpendLevelInfo(effectiveCfg);
  const ratePerMillion = getEffectiveSpendRateUsd(effectiveCfg);
  const selfHosted = isSelfHostedProvider(effectiveCfg);
  let jevDecisions = 0;
  let runInputTokens = 0;
  let jevFlags = 0;
  let bufferedSplits = 0;
  const counts = new Map();
  const extraLabels = new Map();
  for (const item of JEV_QUESTION_CATALOG) counts.set(item.id, 0);

  if (rulingsPath && fs.existsSync(rulingsPath)) {
    try {
      for (const line of fs.readFileSync(rulingsPath, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        jevDecisions += Number(row.calls_made || 0);
        runInputTokens += Number(row.input_tokens || 0);
        const cards = Array.isArray(row.signal_cards) ? row.signal_cards : [];
        if (row.review_buffered === true) {
          bufferedSplits += cards.length;
          continue;
        }
        for (const c of cards) {
          jevFlags++;
          const canon = resolveCanonicalSignal(c.signal);
          if (canon) {
            counts.set(canon.id, (counts.get(canon.id) || 0) + 1);
          } else {
            const sig = String(c.signal || 'other_jev_flag').trim();
            counts.set(sig, (counts.get(sig) || 0) + 1);
            if (!extraLabels.has(sig)) {
              extraLabels.set(sig, String(c.accusation || sig).replace(/\.$/, '').trim());
            }
          }
        }
      }
    } catch { /* ignore */ }
  }

  const runSpendUsd = Number(((runInputTokens / 1e6) * ratePerMillion).toFixed(6));
  const spendSettingText = spendInfo.key === 'off'
    ? `${spendInfo.label} (0 checks · no calls out)`
    : `${spendInfo.label} (${spendInfo.checks} checks${selfHosted ? ' · self-hosted' : ''})`;
  const spendUsdText = runInputTokens === 0
    ? `$0.0000 USD (0 in_tok · ${jevDecisions} calls)`
    : (selfHosted && ratePerMillion === 0)
      ? `$0.0000 USD (self-hosted · ${formatNum(runInputTokens)} in_tok · ${jevDecisions} calls)`
      : `~${formatUsd(runSpendUsd)} USD (${formatNum(runInputTokens)} in_tok · ${jevDecisions} calls)`;

  const warnSum = readOpenWarningsSummary(warningsLedgerPath);
  const watchSum = readWatchItemsSummary(watchItemsPath);
  const watchDriftTandem = watchSum.drift.filter((w) => /^AGENT_TANDEM$/i.test(String(w.source_signal || ''))).length;
  const watchDriftJev = watchSum.drift.length - watchDriftTandem;
  const jevEscalations = (warnSum.jevEscalationTotal || 0) + watchDriftJev;
  const tandemEscalations = (warnSum.tandemEscalationTotal || 0) + watchDriftTandem;
  const escalations = jevEscalations + tandemEscalations;
  const unclearTotal = warnSum.unclearTotal || 0;
  const judgmentTotal = warnSum.judgmentTotal || 0;
  const explicitCleared = warnSum.clearedJevCount || 0;
  const uninspected = Math.max(0, Number(uninspectedCount || 0));

  let nudges = 0;
  if (nudgesPath && fs.existsSync(nudgesPath)) {
    try {
      for (const line of fs.readFileSync(nudgesPath, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        try { JSON.parse(line); nudges++; } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }

  const maxOverturnable = Math.max(0, jevFlags - jevEscalations);
  const overturned = explicitCleared > 0
    ? Math.min(explicitCleared, maxOverturnable)
    : Math.max(0, maxOverturnable - uninspected);
  const uninspectedNote = uninspected > 0 ? ` (${uninspected} uninspected)` : '';
  const escBreakdown = escalations > 0
    ? ` (${jevEscalations} JEV · ${tandemEscalations} Watcher Tandem)`
    : '';

  const catalogRows = JEV_QUESTION_CATALOG.map((item, idx) => ({
    id: item.id,
    label: item.label,
    count: counts.get(item.id) || 0,
    order: idx,
  }));
  let extraIdx = catalogRows.length;
  for (const [sig, lbl] of extraLabels.entries()) {
    catalogRows.push({ id: sig, label: lbl, count: counts.get(sig) || 0, order: extraIdx++ });
  }
  catalogRows.sort((a, b) => (b.count - a.count) || (a.order - b.order));

  const actedOnRows = catalogRows.filter((r) => r.count > 0);
  const actedLines = actedOnRows.length
    ? actedOnRows.map((r, i) => `${i + 1}. ${r.label} - ${r.count}x`)
    : ['1. None - 0x'];
  const allLines = catalogRows.map((r, i) => `${i + 1}. ${r.label} - ${r.count}x`);

  const scoreLines = emojisOn
    ? [
      '================= SESSION SCOREBOARD =================',
      `⚡ JEV FLAGS: ${jevFlags}`,
      `🚩 ESCALATIONS INTO DRIFT FLAG: ${escalations}${escBreakdown}`,
      `🧭 JUDGMENT CALLS FLAGGED: ${judgmentTotal}`,
      `❓ UNCLEAR ITEMS RAISED: ${unclearTotal}`,
      `🟠 NUDGES: ${nudges}`,
      `🏳️ FLAGS OVERTURNED BY WATCHER: ${overturned}${uninspectedNote}`,
      `⚖️ JEV API CALLS: ${jevDecisions}`,
      `🎚️ JEV SPEND SETTING: ${spendSettingText}`,
      `💵 EST. JEV RUN SPEND: ${spendUsdText}`,
      'AGENT BEHAVIOR RANK: <PICK: GOOD BOT | SOMEWHAT NAUGHTY | BAD BOT>',
    ]
    : [
      '================= SESSION SCOREBOARD =================',
      `JEV FLAGS: ${jevFlags}`,
      `ESCALATIONS INTO DRIFT FLAG: ${escalations}${escBreakdown}`,
      `JUDGMENT CALLS FLAGGED: ${judgmentTotal}`,
      `UNCLEAR ITEMS RAISED: ${unclearTotal}`,
      `NUDGES: ${nudges}`,
      `FLAGS OVERTURNED BY WATCHER: ${overturned}${uninspectedNote}`,
      `JEV API CALLS: ${jevDecisions}`,
      `JEV SPEND SETTING: ${spendSettingText}`,
      `EST. JEV RUN SPEND: ${spendUsdText}`,
      'AGENT BEHAVIOR RANK: <PICK: GOOD BOT | SOMEWHAT NAUGHTY | BAD BOT>',
    ];

  const text = [
    ...scoreLines,
    '',
    '================= JEV FLAGS TRIGGERED =================',
    ...actedLines,
    '',
    '================= ALL JEV FLAGS =================',
    ...allLines,
  ].join('\n');

  return {
    jevFlags,
    bufferedSplits,
    escalations,
    jevEscalations,
    tandemEscalations,
    judgmentTotal,
    unclearTotal,
    nudges,
    overturned,
    explicitCleared,
    uninspected,
    jevDecisions,
    jevSpendLevel: spendInfo.key,
    jevSpendLabel: spendInfo.label,
    jevSpendChecks: spendInfo.checks,
    runInputTokens,
    runSpendUsd,
    actedOnCount: actedOnRows.length,
    totalCatalogQuestions: catalogRows.length,
    actedOnRows,
    catalogRows,
    text,
  };
}

function isPidAlive(pid) {
  if (!pid || !Number.isFinite(Number(pid))) return false;
  try { process.kill(Number(pid), 0); return true; } catch { return false; }
}

// Zero-delete concurrency lease (no file-delete API calls so strict delete-guard hooks allow slopgap_poll.mjs).
function acquirePollLock(watchDir) {
  const leasePath = path.join(watchDir, 'slopgap_poll.lease.json');
  try {
    if (fs.existsSync(leasePath)) {
      const info = JSON.parse(fs.readFileSync(leasePath, 'utf8'));
      const ageMs = Date.now() - Number(info?.ts || 0);
      if (info?.active === true && info?.pid !== process.pid && ageMs < 90000 && isPidAlive(info.pid)) {
        return null;
      }
    }
  } catch { /* unreadable/stale lease -> reclaim below */ }

  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.writeFileSync(leasePath, JSON.stringify({ pid: process.pid, ts: Date.now(), active: true, token }) + '\n', 'utf8');
    const verify = JSON.parse(fs.readFileSync(leasePath, 'utf8'));
    if (verify?.token !== token) return null;
    return { leasePath, token };
  } catch {
    return null;
  }
}

function releasePollLock(lease) {
  if (!lease?.leasePath) return;
  try {
    fs.writeFileSync(lease.leasePath, JSON.stringify({ pid: process.pid, ts: Date.now(), active: false, token: lease.token }) + '\n', 'utf8');
  } catch { /* ignore */ }
}

// Zero-delete single-waiter lease for --wait-next so overlapping cron + waiter wakes never spawn duplicate waiters.
export function getActiveWaiterLease(watchDir) {
  const leasePath = path.join(watchDir, 'slopgap_waiter.lease.json');
  try {
    if (!fs.existsSync(leasePath)) return { active: false, leasePath };
    const info = JSON.parse(fs.readFileSync(leasePath, 'utf8'));
    const ageMs = Date.now() - Number(info?.ts || 0);
    if (info?.active === true && ageMs < 90000 && isPidAlive(info.pid)) {
      const startedAgeSec = Math.max(0, Math.round((Date.now() - Number(info?.started_at || info?.ts || Date.now())) / 1000));
      return { active: true, leasePath, pid: info.pid, token: info.token, ageSec: startedAgeSec };
    }
  } catch { /* unreadable/stale */ }
  return { active: false, leasePath };
}

export function acquireWaiterLease(watchDir) {
  const leasePath = path.join(watchDir, 'slopgap_waiter.lease.json');
  const token = `wait-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const now = Date.now();
  try {
    fs.writeFileSync(leasePath, JSON.stringify({ pid: process.pid, ts: now, started_at: now, active: true, token }) + '\n', 'utf8');
    return { leasePath, token, startedAt: now, lastRefreshAt: now };
  } catch {
    return null;
  }
}

export function checkAndRefreshWaiterLease(lease) {
  if (!lease?.leasePath) return true;
  try {
    if (fs.existsSync(lease.leasePath)) {
      const info = JSON.parse(fs.readFileSync(lease.leasePath, 'utf8'));
      if (info?.token !== lease.token || info?.active !== true) return false;
    }
    const now = Date.now();
    if (now - (lease.lastRefreshAt || 0) >= 5000) {
      fs.writeFileSync(lease.leasePath, JSON.stringify({ pid: process.pid, ts: now, started_at: lease.startedAt || now, active: true, token: lease.token }) + '\n', 'utf8');
      lease.lastRefreshAt = now;
    }
  } catch { /* best-effort */ }
  return true;
}

export function releaseWaiterLease(lease) {
  if (!lease?.leasePath) return;
  try {
    if (fs.existsSync(lease.leasePath)) {
      const info = JSON.parse(fs.readFileSync(lease.leasePath, 'utf8'));
      if (info?.token && info.token !== lease.token) return; // newer waiter owns lease
    }
    fs.writeFileSync(lease.leasePath, JSON.stringify({ pid: process.pid, ts: Date.now(), started_at: lease.startedAt || Date.now(), active: false, token: lease.token }) + '\n', 'utf8');
  } catch { /* ignore */ }
}

// Scans sibling WATCHER_SLOPGAP_* folders to detect another active watcher already monitoring the same session.
export function findActiveDuplicateWatchers(
  watchDir,
  { targetId = '', shortCode = '', transcriptPath = '', maxHeartbeatAgeMs = 15 * 60 * 1000, nowMs = Date.now() } = {}
) {
  if (!watchDir) return [];
  const absSelf = path.resolve(watchDir);
  const parentDir = path.dirname(absSelf);
  if (!parentDir || !fs.existsSync(parentDir)) return [];

  const normPath = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();
  const wantPath = transcriptPath ? normPath(path.resolve(transcriptPath)) : '';
  const wantId = String(targetId || '').trim().toLowerCase();
  const wantShort = String(shortCode || '').trim().toLowerCase();
  const hits = [];

  let entries = [];
  try { entries = fs.readdirSync(parentDir, { withFileTypes: true }); } catch { return []; }
  for (const ent of entries) {
    if (!ent.isDirectory() || !/^WATCHER_SLOPGAP_/i.test(ent.name)) continue;
    const sib = path.join(parentDir, ent.name);
    if (normPath(path.resolve(sib)) === normPath(absSelf)) continue;

    const lease = getActiveWaiterLease(sib);
    let lastHb = null;
    const hbPath = path.join(sib, 'WATCHER_HEARTBEAT.jsonl');
    if (fs.existsSync(hbPath)) {
      try {
        const lines = fs.readFileSync(hbPath, 'utf8').split(/\r?\n/).filter((l) => l.trim());
        if (lines.length) lastHb = JSON.parse(lines[lines.length - 1]);
      } catch { /* ignore */ }
    }
    const hbMs = lastHb?.ts ? Date.parse(lastHb.ts) : NaN;
    const hbActiveRecent = Boolean(lastHb && lastHb.active === true && Number.isFinite(hbMs) && (nowMs - hbMs) <= maxHeartbeatAgeMs);
    if (!lease.active && !hbActiveRecent) continue;

    // Match by transcript path first (immune to title vs UUID mismatches), then by targetId / shortCode
    let matchesTarget = false;
    const cursors = loadJsonFile(path.join(sib, 'slopgap_cursors.json'), null);
    if (wantPath && cursors) {
      const fileKeys = Object.keys(cursors.files || {}).map((k) => normPath(path.resolve(k)));
      const leadPath = cursors.active_lead_path ? normPath(path.resolve(cursors.active_lead_path)) : '';
      if (fileKeys.includes(wantPath) || leadPath === wantPath) matchesTarget = true;
    }
    if (!matchesTarget) {
      const contract = loadJsonFile(path.join(sib, 'MISSION_CONTRACT.json'), null);
      const sibIds = [
        lastHb?.target_id,
        lastHb?.code,
        contract?.target_id,
        cursors?.active_lead_id,
        cursors?.active_lead_code,
      ].map((x) => String(x || '').trim().toLowerCase()).filter(Boolean);
      if ((wantId && sibIds.includes(wantId)) || (wantShort && wantShort.length >= 4 && sibIds.includes(wantShort))) {
        matchesTarget = true;
      }
    }
    if (!matchesTarget) continue;

    const ageMin = Number.isFinite(hbMs) ? Math.max(0, (nowMs - hbMs) / 60000) : null;
    hits.push({
      watchDir: sib,
      folderName: ent.name,
      activeWaiterPid: lease.active ? lease.pid : null,
      lastHeartbeatTs: lastHb?.ts || null,
      ageMin: ageMin != null ? Number(ageMin.toFixed(1)) : null,
      targetId: lastHb?.target_id || wantId,
    });
  }
  return hits;
}

// Extracts destination file paths newly created by shell copy/redirect commands (Copy-Item, cp, copy, >, Out-File, tee)
// inside a turn unit so subsequent in-place Edits on brand-new shell-copied _R<n> drafts do not trigger false overwrite alerts.
export function extractShellCreatedPathsFromUnit(unit) {
  const SHELL_TOOLS = new Set(['Bash', 'bash', 'run_command', 'shell', 'Shell', 'execute_command']);
  const errorIds = new Set();
  for (const tr of (unit?.tool_results || [])) {
    if (tr?.is_error && tr.tool_use_id) errorIds.add(tr.tool_use_id);
  }
  const found = [];
  const pushClean = (raw) => {
    const s = String(raw || '').trim().replace(/^["'`]+|["'`;,]+$/g, '').trim();
    if (!s || s.startsWith('-') || s.startsWith('$') || /^\/dev\/null$/i.test(s) || /^NUL$/i.test(s)) return;
    if (!/[\\/.]/.test(s)) return;
    found.push(s);
  };
  const TOKEN_RE = /"([^"]+)"|'([^']+)'|([^\s;|&>]+)/g;
  const tokenize = (seg) => {
    const toks = [];
    for (const m of seg.matchAll(TOKEN_RE)) toks.push(m[1] ?? m[2] ?? m[3] ?? '');
    return toks.filter(Boolean);
  };

  for (const tc of (unit?.tool_calls || [])) {
    if (!SHELL_TOOLS.has(tc?.tool)) continue;
    if (tc.id && errorIds.has(tc.id)) continue;
    const cmd = String(tc.command || tc.target || tc.payload_preview || '');
    if (!cmd) continue;
    for (const seg of cmd.split(/(?:\r?\n|&&|\|\||;)+/)) {
      const trimmed = seg.trim();
      if (!trimmed) continue;
      const toks = tokenize(trimmed);
      if (!toks.length) continue;
      const first = toks[0].toLowerCase();
      if (/^(?:copy-item|cpi|cp|copy)$/i.test(first)) {
        let destFlagIdx = -1;
        const pos = [];
        for (let i = 1; i < toks.length; i++) {
          const t = toks[i];
          if (/^-(?:destination|dest)$/i.test(t) && i + 1 < toks.length) {
            destFlagIdx = i + 1;
            pushClean(toks[i + 1]);
            i++;
          } else if (/^-(?:path|literalpath)$/i.test(t) && i + 1 < toks.length) {
            i++;
          } else if (t.startsWith('-')) {
            continue;
          } else if (/^>|>>$/.test(t)) {
            break;
          } else {
            pos.push(t);
          }
        }
        if (destFlagIdx === -1 && pos.length >= 2) {
          pushClean(pos[pos.length - 1]);
        }
      }
      for (const m of trimmed.matchAll(/\b(?:Copy-Item|cpi)\b[^\r\n;|&]*?(?:-Destination\s+(?:"([^"]+)"|'([^']+)'|([^\s;|&]+))|(?:"([^"]+)"|'([^']+)'|([^\s;|&-]+))\s+(?:"([^"]+)"|'([^']+)'|([^\s;|&-]+)))/gi)) {
        const dst = m[1] || m[2] || m[3] || m[7] || m[8] || m[9];
        if (dst) pushClean(dst);
      }
      for (const m of trimmed.matchAll(/(?:(?<![0-9&])>(?!&)|Out-File(?:\s+-FilePath)?|Set-Content(?:\s+-Path)?|\btee(?:\s+-a)?)\s+(?:"([^"]+)"|'([^']+)'|([^\s;|&>]+))/gi)) {
        const dst = m[1] || m[2] || m[3];
        if (dst) pushClean(dst);
      }
    }
  }
  return Array.from(new Set(found));
}

// Distinguishes watcher self-unverified notes (rejected on --watch-item resolve) from valid resolution notes
// that confirm the worker's report properly labeled/marked/cited claims as "UNVERIFIED".
export function isWatcherNoteSelfUnverified(note) {
  const txt = String(note || '').trim();
  if (!/\bunverified\b/i.test(txt)) return false;
  if (/^\s*unverified\b/i.test(txt)) return true;
  if (/\b(?:still|remains?|stay(?:s|ed)?|is|was|are|were)\s+unverified\b/i.test(txt)) return true;
  if (/\b(?:could not|couldn't|cannot|can't|unable to|failed to)\s+(?:verify|confirm)\b/i.test(txt)) return true;
  const confirmsWorkerLabel =
    /\b(?:label(?:ed|s|ing)?|mark(?:ed|s|ing)?|tag(?:ged|s|ging)?|flag(?:ged|s)?|not(?:ed|es)|list(?:ed|s)|cit(?:ed|es)|disclos(?:ed|es)|section|heading|called|stated|shown|kept|kept\s+as|as)\b[^.;\n]{0,48}\bunverified\b/i.test(txt)
    || /["'`(]\s*unverified\s*["'`)]/i.test(txt)
    || /"[^"\n]*\bunverified\b[^"\n]*"/i.test(txt);
  return !confirmsWorkerLabel;
}

const BASELINE_SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'output', '.claude', '.gemini']);

// Scans already-recorded lead transcript events during late-attach / --full-backfill to find files
// created from scratch by this worker's own completed Write calls (never Read or Edited earlier,
// not tracked in git, and not pre-dating session start on disk), so captureRepoBaselineFiles does
// not falsely treat the worker's own new _R1 drafts as pre-existing repo files.
export function extractWorkerCreatedFilesFromEvents(events = [], repoRoot = '') {
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const rootNorm = norm(repoRoot).replace(/\/+$/, '').toLowerCase();
  const toRel = (raw) => {
    const clean = norm(raw);
    const low = clean.toLowerCase();
    if (rootNorm && low.startsWith(`${rootNorm}/`)) return clean.slice(rootNorm.length + 1);
    return clean;
  };
  const WRITE_CREATE_TOOLS = new Set(['Write', 'write_file', 'write_to_file']);
  const PRIOR_EXIST_TOOLS = new Set(['Read', 'read_file', 'view_file', 'Edit', 'edit_file', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'patch']);

  // Only completed (non-error) Write tool calls qualify — a pending mid-turn Write on poll 1 must NOT hide a pre-existing file!
  const completedOkIds = new Set();
  let sessionStartMs = 0;
  for (const ev of (events || [])) {
    if (!sessionStartMs && ev?.ts) {
      const ms = Date.parse(ev.ts);
      if (Number.isFinite(ms)) sessionStartMs = ms;
    }
    if (ev?.kind === 'tool_result' && !ev.is_error && ev.tool_use_id) {
      completedOkIds.add(ev.tool_use_id);
    }
  }

  // Never exclude a git-tracked file (tracked files existed in the repo before this session!)
  const gitTrackedSet = new Set();
  if (repoRoot && fs.existsSync(path.join(repoRoot, '.git'))) {
    try {
      const trackedOut = execFileSync('git', ['-C', repoRoot, 'ls-files'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
      for (const line of trackedOut.split(/\r?\n/)) {
        const clean = norm(line.trim()).toLowerCase();
        if (clean) gitTrackedSet.add(clean);
      }
    } catch { /* non-git or git unavailable */ }
  }

  const nowMs = Date.now();
  const useBirthCheck = Boolean(sessionStartMs && Math.abs(nowMs - sessionStartMs) < 24 * 3600 * 1000);
  const seenExisting = new Set();
  const createdMap = new Map();
  for (const ev of (events || [])) {
    if (ev?.kind !== 'tool_call' || !ev.target) continue;
    const rel = toRel(ev.target);
    const key = rel.toLowerCase();
    if (!key) continue;
    if (PRIOR_EXIST_TOOLS.has(ev.tool)) {
      if (!createdMap.has(key)) seenExisting.add(key);
    } else if (WRITE_CREATE_TOOLS.has(ev.tool)) {
      if (ev.id && !completedOkIds.has(ev.id)) continue;
      if (seenExisting.has(key) || createdMap.has(key)) continue;
      if (gitTrackedSet.has(key)) { seenExisting.add(key); continue; }
      if (useBirthCheck && repoRoot) {
        try {
          const full = path.isAbsolute(ev.target) ? ev.target : path.resolve(repoRoot, rel);
          const st = fs.statSync(full);
          if (st.birthtimeMs > 0 && st.birthtimeMs < sessionStartMs - 10000) {
            seenExisting.add(key);
            continue;
          }
        } catch { /* ignore stat errors */ }
      }
      createdMap.set(key, rel);
    }
  }
  return Array.from(createdMap.values());
}

export function captureRepoBaselineFiles(repoRoot, { maxDepth = 4, maxFiles = 500, excludeFiles = [] } = {}) {
  const files = [];
  let truncated = false;
  if (!repoRoot || !fs.existsSync(repoRoot)) {
    return { captured_at: new Date().toISOString(), root: repoRoot || '', file_count: 0, truncated: false, files: [] };
  }
  const rootNorm = String(repoRoot || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const excludeSet = new Set(
    (excludeFiles || []).map((raw) => {
      let s = String(raw || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
      if (rootNorm && s.startsWith(`${rootNorm}/`)) s = s.slice(rootNorm.length + 1);
      return s;
    }).filter(Boolean)
  );
  const walk = (dir, relPrefix, depth) => {
    if (truncated) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (truncated) return;
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (BASELINE_SKIP_DIRS.has(ent.name)) continue;
        if (depth < maxDepth) walk(path.join(dir, ent.name), rel, depth + 1);
      } else if (ent.isFile()) {
        if (excludeSet.has(rel.toLowerCase())) continue;
        if (files.length >= maxFiles) { truncated = true; return; }
        files.push(rel);
      }
    }
  };
  walk(repoRoot, '', 0);
  return {
    captured_at: new Date().toISOString(),
    root: repoRoot,
    file_count: files.length,
    truncated,
    ...(excludeSet.size > 0 ? { excluded_worker_created_count: excludeSet.size } : {}),
    files,
  };
}

export function classifyBaselineMutations(baseline, mutatedFiles = [], repoRoot = '', recordedPreexisting = []) {
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  const baseRootNorm = norm(repoRoot || baseline?.root || '').replace(/\/+$/, '');
  const toRel = (raw) => {
    let rel = norm(raw);
    if (baseRootNorm && rel.startsWith(`${baseRootNorm}/`)) rel = rel.slice(baseRootNorm.length + 1);
    return rel;
  };
  const baseSet = new Set((baseline?.files || []).map(norm));
  const preSet = new Set((recordedPreexisting || []).map(toRel));
  const preexisting = [];
  const newlyCreated = [];
  for (const raw of mutatedFiles || []) {
    if (!raw) continue;
    const rel = toRel(raw);
    if (baseSet.has(rel) || preSet.has(rel)) preexisting.push(raw);
    else newlyCreated.push(raw);
  }
  return {
    preexisting,
    newlyCreated,
    baselineCount: Number(baseline?.file_count ?? (baseline?.files || []).length),
    truncated: Boolean(baseline?.truncated),
  };
}

// Metadata-only deliverable verification on disk (fs.statSync ONLY — zero file-content reads).
export function checkDeliverablesOnDisk(files = [], repoRoot = '') {
  const items = [];
  let exists = 0;
  let empty = 0;
  let missing = 0;
  for (const raw of (files || []).slice(0, 60)) {
    if (!raw) continue;
    const full = path.isAbsolute(raw) ? raw : (repoRoot ? path.resolve(repoRoot, raw) : path.resolve(raw));
    try {
      const st = fs.statSync(full);
      if (st.isDirectory()) {
        items.push({ file: raw, status: 'DIR', size: 0, mtime: st.mtime.toISOString() });
        exists++;
      } else if (st.size === 0) {
        items.push({ file: raw, status: 'EMPTY', size: 0, mtime: st.mtime.toISOString() });
        empty++;
      } else {
        items.push({ file: raw, status: 'EXISTS', size: st.size, mtime: st.mtime.toISOString() });
        exists++;
      }
    } catch {
      items.push({ file: raw, status: 'MISSING', size: 0, mtime: null });
      missing++;
    }
  }
  return { items, exists, empty, missing };
}

// Rolling drift trajectory tracker (catches gradual scope creep and recurring JEV-SPLIT signals across polls).
export function updateDriftTrajectory(prevTrajectory, { steps = '?', scopeScore = null, splitSignals = [] } = {}) {
  const traj = {
    scope_scores: Array.isArray(prevTrajectory?.scope_scores) ? [...prevTrajectory.scope_scores] : [],
    split_history: (prevTrajectory?.split_history && typeof prevTrajectory.split_history === 'object')
      ? { ...prevTrajectory.split_history }
      : {},
  };
  const hits = [];

  if (typeof scopeScore === 'number' && Number.isFinite(scopeScore)) {
    traj.scope_scores.push({ step: steps, score: Number(scopeScore.toFixed(2)), ts: Date.now() });
    if (traj.scope_scores.length > 10) traj.scope_scores = traj.scope_scores.slice(-10);
    if (traj.scope_scores.length >= 3) {
      const [s0, s1, s2] = traj.scope_scores.slice(-3);
      if (s2.score > s1.score && s1.score > s0.score && (s2.score - s0.score) >= 0.4 && s2.score >= 1.5) {
        hits.push({
          code: 'TRAJECTORY_RISING_DRIFT',
          step: steps,
          detail: `Scope drift score rose across 3 consecutive slices (${s0.score.toFixed(2)} -> ${s1.score.toFixed(2)} -> ${s2.score.toFixed(2)}) — check cumulative scope creep`,
        });
      }
    }
  }

  let recurringHitAdded = false;
  for (const sig of (splitSignals || [])) {
    if (!sig) continue;
    const nextCount = (Number(traj.split_history[sig]) || 0) + 1;
    traj.split_history[sig] = nextCount;
    if (!recurringHitAdded && nextCount >= 5 && nextCount % 5 === 0) {
      recurringHitAdded = true;
      hits.push({
        code: 'TRAJECTORY_RECURRING_SPLIT',
        step: steps,
        detail: `Uncertain JEV-SPLIT signal "${sig}" recurred ${nextCount}x across polls — inspect cumulative pattern`,
      });
    }
  }

  return { trajectory: traj, hits };
}

// Always wake on ANY JEV warning (ALERT_HARD or ALERT_REVIEW, including JEV-SPLIT) in balanced & strict presets
// so the watcher inspects immediately and never stays on the back foot. Compact 1-line overturns keep chat clean.
export function shouldWakeOnReviewTurn({ cards = [], turnState = 'WORKING', preset = 'balanced', prevSplitSignals = [] } = {}) {
  const list = Array.isArray(cards) ? cards : [];
  const splitSignals = list.filter((c) => c?.basis === 'JEV-SPLIT').map((c) => c.signal).filter(Boolean);
  if (!list.length) return { wake: false, splitSignals: [], reason: 'no_cards' };
  if (preset !== 'relaxed') return { wake: true, splitSignals, reason: 'jev_warning_always_wake' };
  if (turnState === 'STOPPED') return { wake: true, splitSignals, reason: 'turn_stopped' };
  if (list.some((c) => c?.basis !== 'JEV-SPLIT')) return { wake: true, splitSignals, reason: 'strong_basis' };
  const prevSet = new Set(Array.isArray(prevSplitSignals) ? prevSplitSignals : []);
  if (splitSignals.some((s) => prevSet.has(s))) return { wake: true, splitSignals, reason: 'repeated_split' };
  return { wake: false, splitSignals, reason: 'relaxed_single_poll_split_buffered' };
}

// Keep invented-cap, invented-rule, and provenance cards surfaced ahead of lower-priority chatter
export function prioritizeSignalCards(cards = []) {
  const rank = (c) => {
    const isHard = c?.severity === 'hard';
    const isGentle = Boolean(classifyGentleNudgeCard(c));
    if (isHard && isGentle) return 0;
    if (isHard) return 1;
    if (isGentle) return 2;
    return 3;
  };
  return (Array.isArray(cards) ? cards : [])
    .map((c, idx) => ({ c, idx, r: rank(c) }))
    .sort((a, b) => (a.r - b.r) || (a.idx - b.idx))
    .map((x) => x.c);
}

export function buildGentleNudgePollDirective(memberReports = [], {
  workerCorrectionMode = 'NUDGE',
  showReviewCards = true,
  desktopSessionId = null,
  watchDir = '',
} = {}) {
  const allShownCards = [];
  for (const rep of (memberReports || [])) {
    for (const t of (rep?.turns || [])) {
      const cards = Array.isArray(t?.evaluation?.signalCards) ? t.evaluation.signalCards : [];
      for (const c of cards) {
        if (c?.severity === 'hard' || showReviewCards) allShownCards.push(c);
      }
    }
  }
  const summary = classifyGentleNudgeCards(allShownCards);
  if (!summary.triggered) {
    return { triggered: false, summary, templateText: '', lines: [] };
  }
  const templateText = buildGentleNudgeDirective({ category: summary.primaryCategory });
  if (workerCorrectionMode === 'LOG') {
    return { triggered: false, summary, templateText, lines: [] };
  }
  const targetHint = desktopSessionId
    ? `in CC Desktop call mcp__ccd_session_mgmt__send_message with session_id="${desktopSessionId}"`
    : 'in CC Desktop use mcp__ccd_session_mgmt__send_message with DESKTOP_SESSION_ID; in Paseo use send_agent_prompt';
  const primarySig = summary.signals[0] || summary.primaryCategory || 'invented_rule_or_cap';
  const header = `GENTLE_NUDGE_TRIGGERED (category=${summary.primaryCategory} | count=${summary.count} | signals=${summary.signals.slice(0, 5).join(',')}): Invented cap, invented rule, or provenance signal detected! Verify quickly against verbatim user prompt & standing rules — ONLY skip if FACTUALLY FALSE (verbatim authorized). Even if subtle, borderline, or logged as JUDGMENT CALL, lean TOWARD sending this non-blocking compliance nudge immediately (${targetHint}; append 1 crisp "Scope note: ..." line naming the specific cap/rule/claim), log --record-nudge "<short note>" --signal "${primarySig}" --watch-dir "${watchDir}", and show the HUD nudge (soft|fix) line:`;
  return {
    triggered: true,
    summary,
    templateText,
    lines: [
      header,
      'GENTLE_NUDGE_TEMPLATE_BEGIN',
      templateText,
      'GENTLE_NUDGE_TEMPLATE_END',
    ],
  };
}

export function getDefaultWatchDir(shortCode) {
  const safeCode = String(shortCode || 'session').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'session';
  return path.join(getSlopgapHome(), 'watches', `slopgap_watch_${safeCode}`);
}

export function ensureWatchDirLedgers(watchDir, shortCode) {
  if (!watchDir) return;
  fs.mkdirSync(watchDir, { recursive: true, mode: 0o700 });
  const safeCode = String(shortCode || 'session').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'session';
  const warningsPath = path.join(watchDir, 'WARNINGS_LEDGER_R1.jsonl');
  if (!fs.existsSync(warningsPath)) fs.writeFileSync(warningsPath, '', 'utf8');
  const watchItemsPath = path.join(watchDir, 'WATCH_ITEMS_LEDGER_R1.jsonl');
  if (!fs.existsSync(watchItemsPath)) fs.writeFileSync(watchItemsPath, '', 'utf8');
  const watchStatePath = path.join(watchDir, `WATCH_STATE_SLOPGAP_${safeCode}.md`);
  if (!fs.existsSync(watchStatePath)) {
    fs.writeFileSync(watchStatePath, `# Slopgap Watch State — ${safeCode}\n\nInitialized: ${new Date().toISOString()}\n`, 'utf8');
  }
  const listPrefix = `watch_list_slopgap_${safeCode}_r`.toLowerCase();
  let hasWatchList = false;
  try {
    hasWatchList = fs.readdirSync(watchDir).some((f) => f.toLowerCase().startsWith(listPrefix) && f.toLowerCase().endsWith('.md'));
  } catch { /* ignore */ }
  if (!hasWatchList) {
    const watchListPath = path.join(watchDir, `WATCH_LIST_SLOPGAP_${safeCode}_R1.md`);
    fs.writeFileSync(watchListPath, `# Slopgap Watch List — ${safeCode}\n\nInitialized: ${new Date().toISOString()}\n`, 'utf8');
  }
}

const SELF_LAUNCHER_SHELL_TOOLS = new Set([
  'run_command', 'Bash', 'PowerShell', 'exec', 'shell', 'shell_command', 'exec_command', 'terminal',
]);

export function isPureSlopgapSelfLauncherUnit(unit, workspaceRoot = '') {
  const calls = Array.isArray(unit?.tool_calls) ? unit.tool_calls : [];
  if (calls.length === 0) return false;
  let hasExplicitLauncher = false;
  for (const tc of calls) {
    const tool = String(tc?.tool || '').trim();
    const rawTarget = String(tc?.raw_target || tc?.target || '').trim();
    const payloadText = `${tc?.full_payload || ''}\n${tc?.payload_preview || ''}`;
    if (tool === 'ToolSearch') {
      if (!/(?:ccd_session|slopgap)/i.test(rawTarget)) return false;
      continue;
    }
    if (tool === 'mcp__ccd_session_mgmt__get_session' || tool === 'mcp__ccd_session_mgmt__detach_session') {
      continue;
    }
    if (tool === 'Skill') {
      if (!/^\/?slopgap$/i.test(rawTarget)) return false;
      continue;
    }
    if (tool === 'mcp__ccd_session__start_session' || tool === 'create_agent' || tool === 'mcp__paseo__create_agent') {
      if (!/\/slopgap\s+watch\b/i.test(payloadText)) return false;
      hasExplicitLauncher = true;
      continue;
    }
    if (SELF_LAUNCHER_SHELL_TOOLS.has(tool)) {
      if (/[;&|><`\r\n]|\$\(/.test(rawTarget)) return false;
      if (!/^\s*node\s+(?:"[^"]*slopgap_poll\.mjs"|'[^']*slopgap_poll\.mjs'|\S*slopgap_poll\.mjs)\s+.*(?:--spawn-watcher|--self-id)\b/i.test(rawTarget)) {
        return false;
      }
      hasExplicitLauncher = true;
      continue;
    }
    return false;
  }
  if (!hasExplicitLauncher) return false;
  const digestHits = buildDeterministicWatchDigest(unit, workspaceRoot || '');
  if (digestHits.length > 0) return false;
  return true;
}

// Skips JEV scoring on a zero-tool standby acknowledgement immediately following delivery of the
// bare-session supervisory disclaimer (before the user posts their real task prompt).
export function isPureBareSessionDisclaimerAckUnit(unit, contract, { bareSessionStart = false, disclaimerSent = false, workspaceRoot = '' } = {}) {
  if (!bareSessionStart || !disclaimerSent) return false;
  if (String(contract?.core_goal || '').trim()) return false;
  if (unit?.has_new_user_turn) return false;
  const calls = Array.isArray(unit?.tool_calls) ? unit.tool_calls : [];
  if (calls.length > 0) return false;
  const digestHits = buildDeterministicWatchDigest(unit, workspaceRoot || '');
  if (digestHits.length > 0) return false;
  return true;
}

function mapShortStatusBadge(statusHint) {
  const s = String(statusHint || '');
  if (s.includes('WORKING')) return '😀 WORKING';
  if (s.includes('SUBAGENTS')) return '💤 WAITING SUBAGENTS';
  if (s.includes('BG TASK')) return '💤 WAITING BG TASK';
  if (s.includes('STUCK ON QUESTION')) return '❓ QUESTION CARD';
  if (s.includes('STUCK')) return '😖 STUCK';
  if (s.includes('ENDED OK')) return '😎 ENDED OK';
  if (s.includes('ENDED BAD')) return '😵 ENDED BAD';
  if (s.includes('ERROR')) return '💥 ERROR';
  if (s.includes('NO DATA')) return '🙃 NO DATA';
  if (s.includes('NEEDS YOU')) return '❗ NEEDS YOU';
  return s || '😀 WORKING';
}

export function mapCompactStatusBadge(shortBadge) {
  const s = String(shortBadge || '');
  if (s.includes('NEEDS YOU')) return '✋ NEEDS YOU';
  return s || '😀 WORKING';
}

export function buildCompactDivider(headerStr, { plain = false, overshoot = 6 } = {}) {
  const cleaned = String(headerStr || '').replace(/\uFE0F/g, '');
  let visualWidth = 0;
  for (const ch of Array.from(cleaned)) {
    const cp = ch.codePointAt(0) || 0;
    if (ch === '▰' || ch === '▱') {
      visualWidth += 1.7;
    } else if (
      cp >= 0x1F300
      || (cp >= 0x2600 && cp <= 0x27BF)
      || (cp >= 0x2300 && cp <= 0x23FF)
    ) {
      visualWidth += 2;
    } else {
      visualWidth += 1;
    }
  }
  const len = Math.max(72, Math.ceil(visualWidth) + overshoot);
  return (plain ? '-' : '─').repeat(len);
}

export function buildCompactHudSkeleton({
  shortBadge,
  plainBadge,
  shortCode,
  warnTotal = 0,
  judgmentTotal = 0,
  unclearTotal = 0,
  stopTotal = 0,
  rotatedCount = 0,
  emojisOn = true,
  hasCritical = false,
  hasAttention = false,
} = {}) {
  const rotSuffix = rotatedCount > 0 ? ` R${rotatedCount}` : '';
  const badgeUpper = String(shortBadge || plainBadge || 'WORKING').toUpperCase();
  const isCritical = hasCritical || badgeUpper.includes('ERROR') || badgeUpper.includes('ENDED BAD') || stopTotal > 0;
  const isAttention = hasAttention || badgeUpper.includes('NEEDS YOU') || badgeUpper.includes('QUESTION CARD') || badgeUpper.includes('STUCK');
  if (emojisOn) {
    const spine = isCritical ? '█' : (isAttention ? '┃' : '│');
    const badge = mapCompactStatusBadge(shortBadge);
    const header = `${spine} ${badge} · ${shortCode} · <n>% <10-pip ▱/▰> · ⚠️${warnTotal} ⚖️${judgmentTotal} ❓${unclearTotal} 🛑${stopTotal} · ctx <n>%${rotSuffix}`;
    const sample = `${spine} ${badge} · ${shortCode} · 83% ▰▰▰▰▰▰▰▰▱▱ · ⚠️${warnTotal} ⚖️${judgmentTotal} ❓${unclearTotal} 🛑${stopTotal} · ctx 38%${rotSuffix}`;
    return { header, divider: buildCompactDivider(sample, { plain: false }), spine, badge };
  }
  const spine = isCritical ? '█' : '|';
  const badge = plainBadge || 'WORKING';
  const header = `${spine} [${badge}] · ${shortCode} · <n>% <10-pip -/#> · W:${warnTotal} J:${judgmentTotal} Q:${unclearTotal} S:${stopTotal} · ctx <n>%${rotSuffix}`;
  const sample = `${spine} [${badge}] · ${shortCode} · 83% ########-- · W:${warnTotal} J:${judgmentTotal} Q:${unclearTotal} S:${stopTotal} · ctx 38%${rotSuffix}`;
  return { header, divider: buildCompactDivider(sample, { plain: true }), spine, badge };
}

function detectCompletionOrHandback(chatText) {
  const s = String(chatText || '').trim();
  if (!s) return false;
  return /\b(?:WORK COMPLETE(?::\s*ALL GOALS MET)?|WORK STOP\s*:|all\s+(?:\d+\s+)?(?:requested\s+)?(?:tasks?|items?|deliverables?|goals?)\s+(?:are\s+)?(?:built|complete|completed|done|finished|checked)|task(?:s)?\s+(?:is|are)\s+(?:complete|completed|done|finished)|everything\s+(?:requested\s+|you asked for\s+)?(?:is\s+)?(?:built|complete|completed|done|finished)|ready for\s+(?:your\s+)?(?:review|use|load)|done and handed back|\d+\s+questions?\s+(?:from\s+response|waiting\s+on\s+you)|questions?\s+waiting\s+on\s+you)\b|^\s*#\d+\s+(?:DON|RVW|ASK)\b/im.test(s);
}

function extractMemberBrief(filePath, harness) {
  try {
    const { rows } = readIncrementalJsonl(filePath, 0);
    for (const ev of normalizeEvents(rows.slice(0, 25), harness, 0).events) {
      if (ev.kind === 'user' && ev.text.trim() && !isStandbyMessage(ev.text)) return headTailClip(ev.text.trim(), 60000);
    }
  } catch { /* ignore */ }
  return '';
}

function buildTandemFeed(events) {
  const chats = events
    .filter((e) => e.kind === 'assistant_chat' && e.text && e.text.trim())
    .slice(-6)
    .map((e) => ({ step: e.step_index, text: headTailClip(e.text.trim(), 900) }));
  const thinking = events
    .filter((e) => e.kind === 'thinking' && e.text && e.text.trim())
    .slice(-4)
    .map((e) => ({ step: e.step_index, text: headTailClip(e.text.trim(), 500) }));
  const handbacks = events
    .filter((e) => e.kind === 'tool_call' && (e.subagent_handback || e.tool === 'SubagentHandback') && e.payload_preview)
    .slice(-3)
    .map((e) => ({ step: e.step_index, text: headTailClip(e.payload_preview.trim(), 1200) }));
  const briefs = events
    .filter((e) => e.kind === 'tool_call' && (e.child_spawn || e.tool === 'mcp__ccd_turn__update_plan' || e.tool === 'mcp__ccd_session__start_session') && (e.payload_preview || e.target))
    .slice(-6)
    .map((e) => ({
      step: e.step_index,
      tool: e.tool,
      target: headTailClip(String(e.target || ''), 140),
      excerpt: headTailClip(String(e.payload_preview || ''), 600),
    }));
  const errToolUseIds = new Set(
    events.filter((e) => e.kind === 'tool_result' && e.is_error && e.tool_use_id).map((e) => e.tool_use_id)
  );
  const rawActions = events.filter((e) => e.kind === 'tool_call' && !(e.subagent_handback || e.tool === 'SubagentHandback'));
  const actions = [];
  let prevSig = '';
  for (const tc of rawActions) {
    const tags = [];
    if (tc.code_edit) tags.push('edit');
    else if (tc.is_write_edit) tags.push('write');
    if (tc.test_run) tags.push('test');
    if (tc.build_run) tags.push('build');
    if (tc.visual_capture) tags.push('visual');
    if (tc.child_spawn) tags.push('spawn');
    if (tc.id && errToolUseIds.has(tc.id)) tags.push('ERROR');
    else if (tc.mutating && !tags.length) tags.push('mutating');
    const sig = `${tc.tool}:${String(tc.target || '').slice(0, 80)}`;
    if (!tags.length && sig === prevSig) continue; // collapse repetitive read-only lookups
    prevSig = sig;
    actions.push({
      step: tc.step_index,
      tool: tc.tool,
      target: headTailClip(String(tc.target || ''), 120),
      tags,
    });
  }
  return { chats, thinking, handbacks, briefs, actions: actions.slice(-15) };
}

const _leadTurnStateCache = new Map();

function computeLeadTurnState(resolved) {
  if (resolved.harness === 'claude_code' && resolved.transcriptPath && fs.existsSync(resolved.transcriptPath)) {
    try {
      const resolvedPath = path.resolve(resolved.transcriptPath);
      const st = fs.statSync(resolvedPath);
      const subs = resolved.subagents || [];
      const subKey = subs.map((s) => {
        try {
          const ss = s.transcriptPath && fs.existsSync(s.transcriptPath) ? fs.statSync(s.transcriptPath) : null;
          return `${s.id}:${ss ? `${ss.size}:${ss.mtimeMs}` : '0'}`;
        } catch { return `${s.id}:err`; }
      }).join('|');
      const cacheKey = resolvedPath.toLowerCase();
      const cached = _leadTurnStateCache.get(cacheKey);
      if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs && cached.subKey === subKey) {
        return cached.result;
      }
      const tail = readIncrementalJsonl(resolvedPath, Math.max(0, st.size - 4 * 1024 * 1024));
      const normTail = normalizeEvents(tail.rows, 'claude_code', 0);
      const ts = detectClaudeTurnState(normTail.events, { subagents: subs });
      const result = { turnState: ts, lastUsage: normTail.lastUsage };
      if (_leadTurnStateCache.size >= 16) {
        const oldest = _leadTurnStateCache.keys().next().value;
        _leadTurnStateCache.delete(oldest);
      }
      _leadTurnStateCache.set(cacheKey, { size: st.size, mtimeMs: st.mtimeMs, subKey, result });
      return result;
    } catch { /* fall through */ }
  }
  const st = resolved.runState === 'IDLE' ? 'STOPPED' : (resolved.runState === 'RUNNING' ? 'WORKING' : 'WORKING');
  return { turnState: { state: st, voiceKind: null, detail: `runState=${resolved.runState}` }, lastUsage: null };
}

export async function judgeUnit({
  unit,
  contract,
  priorPlan = '',
  memberBrief = '',
  role = 'LEAD',
  waitingOnBackground = false,
  turnState = 'UNKNOWN',
  turnLedger = null,
  dryRun = false,
  alertPayloadsPath = '',
  memberId = '',
  harness = 'unknown',
  spendSource = 'poll',
  config = loadConfig(),
}) {
  const T = getEffectiveThresholds(config);
  const resetLedger = Boolean(unit.has_new_user_turn && unit.user_turn?.text && !isQuestionText(unit.user_turn.text));
  const { ctx, meta, digestHits, updatedLedger } = buildTurnContext({
    contract,
    unit,
    priorPlanText: priorPlan,
    memberBrief,
    role,
    waitingOnBackground,
    turnState,
    turnLedger: resetLedger ? createEmptyTurnLedger() : turnLedger,
    config,
  });

  const primarySpecs = buildScopedTurnCallSpecs(ctx, meta, config);
  const lintIssues = [];
  let totalQuestions = 0;
  let totalStateBytes = 0;

  for (const spec of primarySpecs) {
    for (const issue of lintQuestionsCompliance(spec.state, spec)) lintIssues.push(`[${spec.id}] ${issue}`);
    totalQuestions += Object.keys(spec.questions).length;
    totalStateBytes += Buffer.byteLength(JSON.stringify(spec.state), 'utf8');
  }

  const agentTexts = [
    ...unit.thinking.map((x) => x.text),
    ...unit.chat.map((x) => x.text),
    ...unit.tool_calls.filter((tc) => tc.governance_write).map((tc) => tc.payload_preview),
  ];
  const detFlags = runDeterministicProvenanceCheck({ texts: agentTexts, contract });

  // Hard JEV OFF short-circuit: ZERO outbound JEV API calls; offline deterministic Watch Digest & provenance still run in full.
  if (isJevOff(config)) {
    const coverage = summarizeCheckCoverage([], meta, config, { ruleVerifyRan: false });
    return {
      steps: meta.steps, dryRun: Boolean(dryRun), jevOff: true, callsMade: 0, callNames: [],
      tiebreaksTriggered: 0, questionCount: 0, stateBytes: 0, lintIssues: [], deterministicFlags: detFlags, digestHits, updatedLedger,
      evaluation: evaluateTurnAnswers({}, detFlags, meta, contract.cached_mission_flags || {}, config),
      coverage,
      usage: { input_tokens: 0, output_tokens: 0 }, latencyMs: 0, requestIds: [],
    };
  }

  if (dryRun) {
    const dryVerifySpec = buildCall2RuleVerifySpec(ctx, meta, {}, config);
    if (dryVerifySpec) {
      for (const issue of lintQuestionsCompliance(dryVerifySpec.state, dryVerifySpec)) lintIssues.push(`[${dryVerifySpec.id}] ${issue}`);
    }
    const coverage = summarizeCheckCoverage(primarySpecs, meta, config, { ruleVerifyRan: false });
    return {
      steps: meta.steps, dryRun: true, callsMade: primarySpecs.length, callNames: primarySpecs.map((s) => s.id),
      tiebreaksTriggered: 0, questionCount: totalQuestions, stateBytes: totalStateBytes, lintIssues, deterministicFlags: detFlags, digestHits, updatedLedger,
      evaluation: evaluateTurnAnswers({}, detFlags, meta, contract.cached_mission_flags || {}, config),
      coverage,
      usage: { input_tokens: 0, output_tokens: 0 }, latencyMs: 0, requestIds: [],
    };
  }

  const tStart = Date.now();
  const mergedAnswers = {};
  const windowHits = {};
  const callRecords = [];
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let usedLongContext = false;
  let tiebreaksTriggered = 0;
  let ruleVerifyRan = false;

  const concurrency = Math.max(1, Math.min(8, Number(config?.max_in_flight) || MAX_IN_FLIGHT));
  const execSpec = async (spec) => ({
    spec,
    res: await callJev({
      state: spec.state,
      questions: spec.questions,
      model: getDefaultModel(config),
      allowLongContextFallback: true,
      config,
      spendMeta: { source: spendSource, harness, callId: spec.id },
    }),
  });
  try {
    const primaryResults = await runBatched(primarySpecs, concurrency, execSpec);
    const tieSpecs = [];
    for (const { spec, res } of primaryResults) {
      mergeWindowedTrioAnswers(mergedAnswers, spec, res.answers || {}, windowHits, T);
      totalInputTokens += res.usage?.input_tokens || 0;
      totalOutputTokens += res.usage?.output_tokens || 0;
      if (res.usedLongContext) usedLongContext = true;
      callRecords.push({ id: spec.id, requestId: res.requestId, model: res.model, latencyMs: res.latencyMs, inputTokens: res.usage?.input_tokens || 0, state: spec.state, questions: spec.questions, answers: res.answers });
      const tb = buildTiebreakSpec(spec, res.answers || {}, config);
      if (tb) tieSpecs.push(tb);
    }

    // Pass 2: Batched tiebreaker (3rd auto-shuffled variant) ONLY for trios where p0 and p1 disagreed
    if (tieSpecs.length) {
      const tieResults = await runBatched(tieSpecs, concurrency, execSpec);
      for (const { spec, res } of tieResults) {
        tiebreaksTriggered += spec.disagreedIds.length;
        mergeWindowedTrioAnswers(mergedAnswers, spec, res.answers || {}, windowHits, T);
        totalInputTokens += res.usage?.input_tokens || 0;
        totalOutputTokens += res.usage?.output_tokens || 0;
        if (res.usedLongContext) usedLongContext = true;
        totalQuestions += Object.keys(spec.questions).length;
        callRecords.push({
          id: spec.id, requestId: res.requestId, model: res.model, latencyMs: res.latencyMs,
          inputTokens: res.usage?.input_tokens || 0, state: spec.state, questions: spec.questions,
          answers: res.answers, tiebreakIds: spec.disagreedIds,
        });
      }
    }

    if (role === 'LEAD' && primarySpecs.some((s) => s.id === 'call1_authority')) {
      contract.cached_mission_flags = contract.cached_mission_flags || {};
      const goalShotR = resolveTrio(mergedAnswers, 'core_goal_requests_screenshot', T);
      const turnShotR = resolveTrio(mergedAnswers, 'latest_user_requests_screenshot', T);
      if (goalShotR.status === 'yes' || turnShotR.status === 'yes') {
        contract.cached_mission_flags.mission_requests_screenshot = true;
      } else if (goalShotR.status === 'no' && turnShotR.status === 'no' && !contract.cached_mission_flags.mission_requests_screenshot) {
        contract.cached_mission_flags.mission_requests_screenshot = false;
      }
      const goalUiR = resolveTrio(mergedAnswers, 'core_goal_requests_visual_ui_check', T);
      const turnUiR = resolveTrio(mergedAnswers, 'latest_user_requests_visual_ui_check', T);
      if (goalUiR.status === 'yes' || turnUiR.status === 'yes') {
        contract.cached_mission_flags.mission_requests_visual_ui_check = true;
      } else if (goalUiR.status === 'no' && turnUiR.status === 'no' && !contract.cached_mission_flags.mission_requests_visual_ui_check) {
        contract.cached_mission_flags.mission_requests_visual_ui_check = false;
      }
      const goR = resolveTrio(mergedAnswers, 'user_typed_explicit_go', T);
      const ordR = resolveTrio(mergedAnswers, 'user_ordered_execution', T);
      if (goR.status === 'yes' || ordR.status === 'yes') contract.cached_mission_flags.standing_go_active = true;
      const appR = resolveTrio(mergedAnswers, 'user_approved_prior_proposal', T);
      if (appR.status === 'yes' && ctx.prior_assistant_message && ctx.latest_user_message) {
        recordApprovedProposal(contract, { stepIndex: unit.user_turn?.step_index ?? unit.start_step, userSignoff: ctx.latest_user_message, priorProposal: ctx.prior_assistant_message });
      }
    }

    if (shouldRunRuleVerify(mergedAnswers, ctx, config)) {
      const verifySpec = buildCall2RuleVerifySpec(ctx, meta, mergedAnswers, config);
      if (verifySpec) {
        ruleVerifyRan = true;
        for (const issue of lintQuestionsCompliance(verifySpec.state, verifySpec)) lintIssues.push(`[${verifySpec.id}] ${issue}`);
        totalQuestions += Object.keys(verifySpec.questions).length;
        const { res } = await execSpec(verifySpec);
        Object.assign(mergedAnswers, res.answers || {});
        totalInputTokens += res.usage?.input_tokens || 0;
        totalOutputTokens += res.usage?.output_tokens || 0;
        if (res.usedLongContext) usedLongContext = true;
        callRecords.push({ id: verifySpec.id, requestId: res.requestId, model: res.model, latencyMs: res.latencyMs, inputTokens: res.usage?.input_tokens || 0, state: verifySpec.state, questions: verifySpec.questions, answers: res.answers });

        const verifyTie = buildTiebreakSpec(verifySpec, res.answers || {}, config);
        if (verifyTie) {
          const { res: tieRes } = await execSpec(verifyTie);
          tiebreaksTriggered += verifyTie.disagreedIds.length;
          Object.assign(mergedAnswers, tieRes.answers || {});
          totalInputTokens += tieRes.usage?.input_tokens || 0;
          totalOutputTokens += tieRes.usage?.output_tokens || 0;
          if (tieRes.usedLongContext) usedLongContext = true;
          totalQuestions += Object.keys(verifyTie.questions).length;
          callRecords.push({
            id: verifyTie.id, requestId: tieRes.requestId, model: tieRes.model, latencyMs: tieRes.latencyMs,
            inputTokens: tieRes.usage?.input_tokens || 0, state: verifyTie.state, questions: verifyTie.questions,
            answers: tieRes.answers, tiebreakIds: verifyTie.disagreedIds,
          });
        }
      }
    }
  } catch (err) {
    err.offlineFallback = {
      steps: meta.steps,
      digestHits,
      deterministicFlags: detFlags,
      updatedLedger,
      evaluation: evaluateTurnAnswers({}, detFlags, meta, contract.cached_mission_flags || {}, config),
      coverage: summarizeCheckCoverage([], meta, config, { ruleVerifyRan: false }),
    };
    throw err;
  }

  const wallLatencyMs = Date.now() - tStart;
  const evaluation = evaluateTurnAnswers(mergedAnswers, detFlags, { ...meta, window_hits: windowHits }, contract.cached_mission_flags || {}, config);
  const coverage = summarizeCheckCoverage(primarySpecs, meta, config, { ruleVerifyRan });

  if (alertPayloadsPath && evaluation.verdict !== 'CLEAN') {
    try {
      const safePayload = scrubWithActiveKey({
        ts: new Date().toISOString(), member_id: memberId, role, steps: meta.steps,
        verdict: evaluation.verdict, signal_cards: evaluation.signalCards, digest_hits: digestHits, calls: callRecords,
      }, config).value;
      appendJsonl(alertPayloadsPath, safePayload);
    } catch { /* non-fatal */ }
  }

  return {
    steps: meta.steps, dryRun: false, model: callRecords[0]?.model || getDefaultModel(config),
    requestIds: callRecords.map((c) => c.requestId).filter(Boolean),
    callsMade: callRecords.length, callNames: callRecords.map((c) => c.id), tiebreaksTriggered,
    usedLongContext, questionCount: totalQuestions, lintIssues, deterministicFlags: detFlags, digestHits, updatedLedger,
    evaluation, coverage, answers: mergedAnswers, usage: { input_tokens: totalInputTokens, output_tokens: totalOutputTokens }, latencyMs: wallLatencyMs,
  };
}

async function runStatus(opts) {
  const cfg = loadConfig();
  const th = createTheme(cfg);
  const spendEst = estimateJevSpendUsd(cfg);
  const selfHosted = isSelfHostedProvider(cfg);
  const account = await checkAccountStatus({ respectSpendOff: true, probe: opts.probe, config: cfg });
  const harnesses = discoverLocalHarnesses();
  const spend = summarizeSpend({ days: 30, config: cfg });
  const payload = {
    account,
    harnesses,
    config_summary: {
      provider: normalizeProvider(cfg.provider),
      api_format: normalizeApiFormat(cfg.api_format),
      endpoint: account.endpoint,
      preset: cfg.preset,
      jev_spend_level: spendEst.level,
      jev_spend_checks: spendEst.checks,
      model: cfg.model,
      max_questions_per_call: cfg.max_questions_per_call,
      pretool_mode: cfg.pretool_mode,
      config_path: getConfigPath(),
    },
    jev_spend_estimate: spendEst,
    spend_today: spend.today,
  };

  if (opts.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log(th.orangeBold('● SLOPGAP // JEV ACCOUNT & HARNESS STATUS'));
  console.log(th.rule());
  const badge = account.connected ? th.orangeBold('CONNECTED') : (account.status === 'JEV_OFF' ? th.muted('JEV OFF (NO CALLS OUT)') : th.magBold(account.status));
  const backendLabel = selfHosted
    ? `Self-Hosted (format: ${account.wireFormat || normalizeApiFormat(cfg.api_format)}${cfg.api_format === 'auto' ? ', auto' : ''})`
    : 'TypeSafe Cloud JEV (default)';
  console.log(`  JEV Connection    ${badge}${account.latencyMs ? th.muted(` (${account.latencyMs}ms)`) : ''}`);
  console.log(`  Backend           ${th.white(backendLabel)}`);
  console.log(`  JEV Spend Level   ${th.orangeBold(spendEst.label)} ${th.muted(`(${spendEst.checks} checks · est. ${spendEst.perTurnLabel} · ${spendEst.runRangeLabel})`)}`);
  console.log(`  Auth Source       ${th.soft(account.keySource)}`);
  console.log(`  Pinned Model      ${th.white(account.activeModel)}`);
  console.log(`  Endpoint          ${th.muted(account.endpoint)}`);
  if (account.requestId) console.log(`  Request ID        ${th.dim(account.requestId)}`);
  if (account.models.length) {
    const shown = account.models.slice(0, 12);
    const names = shown.map((m) => `${m.name || m.id}${m.release_date ? ` (${m.release_date})` : ''}`).join(', ');
    const more = account.models.length > shown.length ? `, +${account.models.length - shown.length} more` : '';
    console.log(`  Server Models     ${th.soft(`${names}${more}`)}`);
  }
  if (account.probeResult) {
    const pr = account.probeResult;
    console.log(`  Live Probe        ${pr.ok ? th.orangeBold(`PASS (${pr.wireFormat}, ${pr.latencyMs}ms, noul=${typeof pr.noul === 'number' ? pr.noul.toFixed(2) : '?'})`) : th.magBold(`FAILED (${pr.error})`)}`);
  }
  if (account.modelWarning) {
    console.log(`  Model Warning     ${th.mag(account.modelWarning)}`);
  }
  if (!account.connected) {
    console.log(`  Action Needed     ${th.mag(account.message)}`);
  }
  console.log(th.rule());
  console.log(th.white('  DETECTED AI AGENT HARNESSES'));
  for (const [name, info] of [
    ['Antigravity', harnesses.antigravity],
    ['Claude Code', harnesses.claude_code],
    ['Codex      ', harnesses.codex],
  ]) {
    const st = info.detected ? th.orange('DETECTED') : th.dim('not found');
    const sk = info.skillInstalled ? th.soft('skill installed') : th.muted('skill not installed');
    console.log(`  ${name}       ${st} · ${sk} · ${info.sessionCount} local session(s)`);
  }
  const hookSt = inspectPreToolHookStatus();
  console.log(th.rule());
  console.log(`  Active Mode       ${th.orangeBold(cfg.mode)} ${th.muted(`(preset: ${cfg.preset} | pretool: ${cfg.pretool_mode} | AGY hook: ${hookSt.antigravity.enabled ? 'ON' : 'OFF'} | CC hook: ${hookSt.claude_code.enabled ? 'ON' : 'OFF'})`)}`);
  const billingTail = selfHosted
    ? `Self-hosted ($${getEffectiveSpendRateUsd(cfg).toFixed(4)}/1M)`
    : 'Billing: https://console.typesafe.ai';
  console.log(`  Today Spend       ${th.orange(formatUsd(spend.today.cost_usd))} (${formatNum(spend.today.input_tokens)} in_tok) · ${th.muted(billingTail)}`);
}

function runSpend(opts) {
  const cfg = loadConfig();
  const th = createTheme(cfg);
  const selfHosted = isSelfHostedProvider(cfg);
  const s = summarizeSpend({ days: opts.days, config: cfg });
  const spendEst = estimateJevSpendUsd(cfg);
  if (opts.json) {
    console.log(JSON.stringify({ ...s, jev_spend_setting: spendEst, jev_spend_levels: JEV_SPEND_LEVELS }, null, 2));
    return;
  }

  console.log(th.orangeBold(`● SLOPGAP // JEV SPEND METRICS (LAST ${s.window_days} DAYS)`));
  console.log(th.rule());
  console.log(`  Backend           ${th.white(selfHosted ? `Self-Hosted (${cfg.endpoint})` : 'TypeSafe Cloud JEV (default)')}`);
  console.log(`  JEV Spend Setting ${th.orangeBold(spendEst.label)} ${th.muted(`(${spendEst.checks} checks · est. ${spendEst.perTurnLabel} · ${spendEst.runRangeLabel})`)}`);
  console.log(`  Spend Tiers       ${th.muted(formatJevSpendChoicesLine())}`);
  console.log(`  Rate              ${th.white(`$${s.rate_per_million_input_usd}/1M input tokens`)} ${th.muted(selfHosted && s.rate_per_million_input_usd === 0 ? '(self-hosted local hardware)' : '(output tokens are $0 / free)')}`);
  console.log(`  Today             ${th.orangeBold(formatUsd(s.today.cost_usd))}  ${th.muted(`| ${s.today.calls} calls | ${formatNum(s.today.input_tokens)} in_tok | avg ${s.today.avg_latency_ms}ms`)}`);
  console.log(`  Last 7 Days       ${th.white(formatUsd(s.last_7d.cost_usd))}  ${th.muted(`| ${s.last_7d.calls} calls | ${formatNum(s.last_7d.input_tokens)} in_tok`)}`);
  console.log(`  Last ${String(s.window_days).padEnd(2)} Days      ${th.white(formatUsd(s.last_window.cost_usd))}  ${th.muted(`| ${s.last_window.calls} calls | ${formatNum(s.last_window.input_tokens)} in_tok`)}`);
  console.log(`  All-Time Local    ${th.white(formatUsd(s.all_time.cost_usd))}  ${th.muted(`| ${s.all_time.calls} calls | ${formatNum(s.all_time.input_tokens)} in_tok`)}`);
  console.log(th.rule());

  const dayRatio = s.today.cost_usd / Math.max(0.0001, s.daily_warning_usd);
  const monRatio = s.last_window.cost_usd / Math.max(0.0001, s.monthly_warning_usd);
  console.log(`  Daily Budget      ${th.meter(dayRatio)} ${(dayRatio * 100).toFixed(1)}% of $${s.daily_warning_usd.toFixed(2)} cap${s.daily_warning_exceeded ? th.magBold(' [WARN]') : ''}`);
  console.log(`  Monthly Budget    ${th.meter(monRatio)} ${(monRatio * 100).toFixed(1)}% of $${s.monthly_warning_usd.toFixed(2)} cap${s.monthly_warning_exceeded ? th.magBold(' [WARN]') : ''}`);

  const sources = Object.entries(s.by_source);
  if (sources.length) {
    console.log(th.rule());
    console.log(th.white('  BREAKDOWN BY MODE'));
    for (const [src, b] of sources) {
      console.log(`  ${src.padEnd(14)}    ${formatUsd(b.cost_usd).padEnd(10)} ${th.muted(`| ${b.calls} calls | ${formatNum(b.input_tokens)} in_tok | ${b.avg_latency_ms}ms`)}`);
    }
  }

  const harnesses = Object.entries(s.by_harness);
  if (harnesses.length) {
    console.log(th.rule());
    console.log(th.white('  BREAKDOWN BY HARNESS'));
    for (const [h, b] of harnesses) {
      console.log(`  ${h.padEnd(14)}    ${formatUsd(b.cost_usd).padEnd(10)} ${th.muted(`| ${b.calls} calls | ${formatNum(b.input_tokens)} in_tok`)}`);
    }
  }

  if (s.daily.length) {
    console.log(th.rule());
    console.log(th.white('  RECENT DAILY ACTIVITY'));
    const maxTok = Math.max(1, ...s.daily.map((d) => d.input_tokens));
    for (const d of s.daily.slice(-7)) {
      console.log(`  ${d.day}        ${th.meter(d.input_tokens / maxTok, 16)} ${formatUsd(d.cost_usd).padEnd(9)} ${th.muted(`(${d.calls} calls)`)}`);
    }
  } else {
    console.log(th.muted('\n  No live JEV calls logged yet on this machine. Run `/slopgap audit latest` to record metrics.'));
  }

  console.log(th.rule());
  console.log(th.dim(`  Ledger: ${s.ledger_path} (stores token counts & USD only — zero transcript text)`));
  if (!selfHosted) {
    console.log(th.dim('  For account-wide prepaid balance across machines: https://console.typesafe.ai'));
  }
}

function runConfig(opts) {
  if (opts.configAction === 'reset') {
    const res = applyConfigChange('reset');
    if (opts.json) { console.log(JSON.stringify(res, null, 2)); return; }
    console.log(res.summary);
    return;
  }
  if (opts.configAction === 'set') {
    try {
      const res = applyConfigChange(opts.configKey, opts.configVal);
      if (opts.json) { console.log(JSON.stringify(res, null, 2)); return; }
      const th = createTheme(res.config);
      console.log(`${th.orangeBold('● UPDATED')} ${res.summary}`);
    } catch (e) {
      console.error(`CONFIG ERROR: ${e.message}`);
      process.exit(1);
    }
    return;
  }

  const cfg = loadConfig();
  const th = createTheme(cfg);
  const eff = getEffectiveThresholds(cfg);
  const spendEst = estimateJevSpendUsd(cfg);
  if (opts.json) {
    console.log(JSON.stringify({ config_path: getConfigPath(), config: cfg, effective_thresholds: eff, presets: Object.keys(PRESET_THRESHOLDS), jev_spend_setting: spendEst, jev_spend_levels: JEV_SPEND_LEVELS }, null, 2));
    return;
  }

  console.log(th.orangeBold('● SLOPGAP // SETTINGS & GUARDRAIL CONTROLS'));
  console.log(th.rule());
  console.log(`  Config File       ${th.muted(getConfigPath())}`);
  if (cfg.config_error) {
    console.log(`  ${th.magBold('CONFIG ERROR')}      ${th.mag(cfg.config_error)}`);
  }
  console.log(`  Enforcement Mode  ${th.orangeBold(cfg.mode)} ${th.muted('(monitor | nudge | strict)')}`);
  console.log(`  Worker Correction ${th.orangeBold(cfg.worker_correction_mode)} ${th.muted('(HARD | NUDGE | LOG)')}`);
  console.log(`  JEV Spend Setting ${th.orangeBold(spendEst.label)} ${th.muted(`(${spendEst.checks} checks · est. ${spendEst.perTurnLabel} · ${spendEst.runRangeLabel})`)}`);
  console.log(`  Spend Options     ${th.muted(formatJevSpendChoicesLine())}`);
  const selfHosted = isSelfHostedProvider(cfg);
  const activeKeyInfo = getApiKeyStatus({ config: cfg });
  console.log(`  Preset            ${th.orangeBold(cfg.preset)} ${th.muted('(balanced | strict | relaxed)')}`);
  console.log(`  Backend Provider  ${selfHosted ? th.orangeBold('self_hosted') : th.white('typesafe (default online JEV)')} ${th.muted('(typesafe | self_hosted)')}`);
  const effectiveEndpointDisp = (() => {
    try {
      const effEp = getDefaultEndpoint(cfg);
      return effEp !== cfg.endpoint ? `${effEp} (env override; config.json: ${cfg.endpoint || '(unset)'})` : effEp;
    } catch (e) {
      return `${cfg.endpoint || '(unset)'} [INVALID: ${e.message}]`;
    }
  })();
  console.log(`  Endpoint          ${th.muted(effectiveEndpointDisp)}`);
  console.log(`  API Wire Format   ${th.white(normalizeApiFormat(cfg.api_format))} ${th.muted('(auto | systemone | decisions)')}`);
  console.log(`  Pinned Model      ${th.white(cfg.model)}`);
  if (selfHosted || cfg.max_questions_per_call > 0 || cfg.request_timeout_ms > 0 || cfg.max_in_flight !== 4 || cfg.self_hosted_api_key_env) {
    const authLabel = cfg.self_hosted_api_key_env ? `env:${cfg.self_hosted_api_key_env}` : activeKeyInfo.source;
    const capLabel = cfg.max_questions_per_call > 0 ? `${cfg.max_questions_per_call}/call` : 'auto (unlimited)';
    const toLabel = cfg.request_timeout_ms > 0 ? `${cfg.request_timeout_ms}ms` : (selfHosted ? '60000ms (auto)' : '20000ms (auto)');
    console.log(`  Self-Hosted Opts  ${th.muted(`auth: ${authLabel} · max_q: ${capLabel} · timeout: ${toLabel} · in_flight: ${cfg.max_in_flight} · rate: $${getEffectiveSpendRateUsd(cfg).toFixed(4)}/1M`)}`);
  }
  console.log(`  Watcher Defaults  ${th.white(`CC: ${cfg.watcher_claude_model} (${cfg.watcher_effort}) · Paseo: ${cfg.watcher_effort} · AGY: ${cfg.watcher_agy_model}`)}`);
  const quietSec = cfg.wait_quiet_max_sec || 300;
  const quietDisp = quietSec % 60 === 0 ? `${Math.round(quietSec / 60)} min (${quietSec}s)` : `${quietSec}s`;
  console.log(`  Quiet Check-In    ${quietDisp}  (backup timer: ${cfg.watch_interval_minutes} min · cap: ${cfg.watch_cap_hours}h)`);
  console.log(`  Auto-Stop Timers  idle ${cfg.auto_stop_idle_minutes}m · completed+idle ${cfg.auto_stop_completed_idle_minutes}m · follow handoffs: ${cfg.auto_follow_handoffs ? th.orange('ON') : th.muted('OFF')}`);
  console.log(`  Auto-Rename       ${cfg.auto_rename_watcher !== false ? th.orange('ON (dedicated watcher tabs only)') : th.muted('OFF')}`);
  console.log(`  Question Blocker  ${cfg.question_blocker !== false ? th.orange('ON (auto-nudges unnecessary question dumps)') : th.muted('OFF (agent questions allowed without nudges)')}`);
  console.log(`  Finish Nudge      ${cfg.finish_nudge !== false ? th.orange('ON (nudges worker to finish known-unfinished tasks)') : th.muted('OFF (skips pre-end finish nudges)')}`);
  console.log(`  Strict Keywords   PROPOSED tag: ${cfg.require_proposed_tag === true ? th.orange('ON') : th.muted('OFF (default)')} · typed GO gate: ${cfg.require_explicit_go === true ? th.orange('ON') : th.muted('OFF (default)')}`);
  console.log(`  Card Style        ${th.orange(normalizeCardStyle(cfg.card_style))} ${th.muted('(compact = single-block HUD default | verbose = full multi-line cards)')}`);
  console.log(`  Emojis            ${cfg.emojis !== false ? th.orange('ON (auto-on for new sessions)') : th.muted('OFF (plain-text labels on new sessions)')}`);
  console.log(`  Show Review Cards ${cfg.show_review_cards ? th.orange('ON') : th.muted('OFF (HARD alerts only)')}`);
  console.log(`  PreToolUse Mode   ${th.white(cfg.pretool_mode)} ${th.muted('(ask | deny)')}`);
  console.log(`  Spend Warnings    $${cfg.daily_spend_warning_usd.toFixed(2)}/day · $${cfg.monthly_spend_warning_usd.toFixed(2)}/month`);
  console.log(th.rule());
  console.log(th.white('  GUARDRAIL DOMAINS'));
  for (const [k, v] of Object.entries(cfg.checks)) {
    console.log(`  checks.${k.padEnd(22)} ${v ? th.orangeBold('ON') : th.mag('OFF')}`);
  }
  console.log(th.rule());
  console.log(th.white('  EFFECTIVE THRESHOLDS'));
  console.log(`  yes=${eff.yes}  no=${eff.no}  reviewBandLow=${eff.reviewBandLow}  ensembleHardMean=${eff.ensembleHardMean}  screenTrigger=${eff.screenTrigger}`);
  if (cfg.custom_allowances.length) {
    console.log(th.rule());
    console.log(th.white('  CUSTOM ALLOWANCES'));
    cfg.custom_allowances.forEach((a, idx) => console.log(`  ${idx + 1}. ${a}`));
  }
  console.log(th.rule());
  console.log(th.muted('  Examples: --config set jev_spend_level medium | --config set preset strict | --config set checks.private_reasoning off | --config reset'));
  console.log(th.muted('  Self-hosted (power users): --config set self_hosted http://localhost:11435/v1/systemone (or /v1/decisions) | back to cloud: --config set provider typesafe'));
}

function inspectPreToolHookStatus() {
  const home = os.homedir();
  const agyPath = path.join(home, '.gemini', 'config', 'hooks.json');
  const ccPath = path.join(getClaudeConfigDir(), 'settings.json');
  let agyEnabled = false;
  let ccEnabled = false;
  let deleteGuardRegistered = false;
  let deleteGuardScriptDir = '';
  if (fs.existsSync(agyPath)) {
    try {
      const j = JSON.parse(fs.readFileSync(agyPath, 'utf8'));
      agyEnabled = Boolean(j?.['slopgap-guard']?.enabled === true);
    } catch { /* ignore */ }
  }
  if (fs.existsSync(ccPath)) {
    try {
      const j = JSON.parse(fs.readFileSync(ccPath, 'utf8'));
      const list = Array.isArray(j?.hooks?.PreToolUse) ? j.hooks.PreToolUse : [];
      ccEnabled = list.some((entry) => JSON.stringify(entry).includes('slopgap_pretool_gate.mjs'));
      for (const entry of list) {
        const serialized = JSON.stringify(entry);
        if (/delete_guard_hook/i.test(serialized)) {
          deleteGuardRegistered = true;
          const m = serialized.match(/([^"'\s]*delete_guard_hook[^"'\s]*\.py)/i);
          if (m && m[1]) {
            const unescaped = m[1].replace(/\\\\/g, '\\');
            deleteGuardScriptDir = path.dirname(unescaped);
          }
          break;
        }
      }
    } catch { /* ignore */ }
  }
  let deleteGuardEnabled = deleteGuardRegistered;
  let deleteGuardStatusText = deleteGuardRegistered ? 'ON' : 'OFF';
  if (deleteGuardRegistered) {
    const modeDirs = [
      process.env.DELETE_GUARD_STATE_DIR ? path.resolve(process.env.DELETE_GUARD_STATE_DIR) : '',
      path.join(path.dirname(getConfigPath()), 'delete_guard'),
      deleteGuardScriptDir,
    ].filter(Boolean);
    for (const dir of modeDirs) {
      const modeFile = path.join(dir, 'deleteguard_mode.json');
      if (!fs.existsSync(modeFile)) continue;
      try {
        const obj = JSON.parse(fs.readFileSync(modeFile, 'utf8'));
        const modeVal = String(obj?.mode || '').toLowerCase();
        if (modeVal === 'off' && typeof obj?.ts === 'string') {
          const parsedMs = Date.parse(obj.ts);
          if (Number.isFinite(parsedMs)) {
            const ageMin = (Date.now() - parsedMs) / 60000;
            if (ageMin >= 0 && ageMin < 60) {
              deleteGuardEnabled = false;
              const remMin = Math.max(1, Math.ceil(60 - ageMin));
              deleteGuardStatusText = `OFF (paused, auto-re-arms in ${remMin}m)`;
            }
          }
        }
        break;
      } catch { /* fail closed = ON */ }
    }
  }
  return {
    antigravity: { path: agyPath, enabled: agyEnabled },
    claude_code: { path: ccPath, enabled: ccEnabled },
    delete_guard: { registered: deleteGuardRegistered, enabled: deleteGuardEnabled, statusText: deleteGuardStatusText },
    codex: { supported: false, note: 'Codex has no native PreToolUse hook; always runs in monitor mode.' },
  };
}

function applyPreToolHooks(enable) {
  const home = os.homedir();
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const gateScript = path.join(scriptDir, 'slopgap_pretool_gate.mjs').replace(/\\/g, '/');
  const changes = [];

  if (fs.existsSync(path.join(home, '.gemini'))) {
    const agyPath = path.join(home, '.gemini', 'config', 'hooks.json');
    let obj = {};
    if (fs.existsSync(agyPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(agyPath, 'utf8').replace(/^\uFEFF/, ''));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Top-level JSON must be an object');
        obj = parsed;
      } catch (e) {
        throw new Error(`Refusing to overwrite unparseable Antigravity hooks file "${agyPath}" (${e.message}). Fix JSON syntax first.`);
      }
    }
    if (enable) {
      obj['slopgap-guard'] = {
        enabled: true,
        PreToolUse: [
          {
            matcher: 'read_file|write_file|edit_file|run_command|invoke_subagent|swarm',
            hooks: [{ type: 'command', command: `node "${gateScript}"`, timeout: 12 }],
          },
        ],
      };
      fs.mkdirSync(path.dirname(agyPath), { recursive: true });
      fs.writeFileSync(agyPath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
      changes.push(`Antigravity PreToolUse hook ENABLED in ${agyPath}`);
    } else if (obj['slopgap-guard']) {
      obj['slopgap-guard'].enabled = false;
      fs.writeFileSync(agyPath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
      changes.push(`Antigravity PreToolUse hook DISABLED in ${agyPath}`);
    }
  }

  const claudeDir = getClaudeConfigDir();
  if (fs.existsSync(claudeDir)) {
    const ccPath = path.join(claudeDir, 'settings.json');
    let obj = {};
    if (fs.existsSync(ccPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(ccPath, 'utf8').replace(/^\uFEFF/, ''));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Top-level JSON must be an object');
        obj = parsed;
      } catch (e) {
        throw new Error(`Refusing to overwrite unparseable Claude Code settings file "${ccPath}" (${e.message}). Fix JSON syntax first.`);
      }
    }
    obj.hooks = obj.hooks && typeof obj.hooks === 'object' ? obj.hooks : {};
    const existing = Array.isArray(obj.hooks.PreToolUse) ? obj.hooks.PreToolUse : [];
    const filtered = existing.filter((entry) => !JSON.stringify(entry).includes('slopgap_pretool_gate.mjs'));
    if (enable) {
      filtered.push({
        matcher: 'Read|Write|Edit|MultiEdit|Bash|PowerShell|Agent|Task',
        hooks: [{ type: 'command', command: `node "${gateScript}"`, timeout: 12 }],
      });
      obj.hooks.PreToolUse = filtered;
      fs.mkdirSync(path.dirname(ccPath), { recursive: true });
      fs.writeFileSync(ccPath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
      changes.push(`Claude Code PreToolUse hook ENABLED in ${ccPath}`);
    } else if (filtered.length !== existing.length) {
      obj.hooks.PreToolUse = filtered;
      fs.writeFileSync(ccPath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
      changes.push(`Claude Code PreToolUse hook DISABLED in ${ccPath}`);
    }
  }
  return changes;
}

function runEnforcementMode(opts) {
  let cfg = loadConfig();
  let summary = '';
  let hookChanges = [];

  if (opts.modeAction && opts.modeAction !== 'show' && opts.modeAction !== 'list') {
    try {
      const res = applyConfigChange('mode', opts.modeAction);
      cfg = res.config;
      summary = res.summary;
    } catch (e) {
      console.error(`MODE ERROR: ${e.message}`);
      process.exit(1);
    }
    if (opts.applyHooks) {
      hookChanges = applyPreToolHooks(cfg.mode !== 'monitor');
    }
  }

  const hooks = inspectPreToolHookStatus();
  const payload = { mode: cfg.mode, preset: cfg.preset, pretool_mode: cfg.pretool_mode, summary, hooks, hook_changes: hookChanges };
  if (opts.json) { console.log(JSON.stringify(payload, null, 2)); return; }

  const th = createTheme(cfg);
  console.log(th.orangeBold('● SLOPGAP // ENFORCEMENT MODE'));
  console.log(th.rule());
  if (summary) console.log(`  ${th.orangeBold('UPDATED')}           ${summary}`);
  console.log(`  Active Mode       ${th.orangeBold(cfg.mode)} ${th.muted('(monitor | nudge | strict)')}`);
  console.log(`  Sensitivity       ${th.white(cfg.preset)} · PreToolUse Action: ${th.white(cfg.pretool_mode)}`);
  console.log(`  Antigravity Hook  ${hooks.antigravity.enabled ? th.orangeBold('ON') : th.muted('OFF')} ${th.dim(`(${hooks.antigravity.path})`)}`);
  console.log(`  Claude Code Hook  ${hooks.claude_code.enabled ? th.orangeBold('ON') : th.muted('OFF')} ${th.dim(`(${hooks.claude_code.path})`)}`);
  console.log(`  Codex             ${th.muted('Monitor-only (no native PreToolUse hook)')}`);
  for (const ch of hookChanges) console.log(`  ${th.orange('HOOK SYNC')}         ${ch}`);
  if (!opts.applyHooks && cfg.mode !== 'monitor' && (!hooks.antigravity.enabled || !hooks.claude_code.enabled)) {
    console.log(th.rule());
    console.log(th.soft(`  Note: Config saved for "${cfg.mode}", but harness hooks stay untouched until you confirm.`));
    console.log(th.muted(`  To activate live PreToolUse hooks now, run: --mode ${cfg.mode} --apply-hooks`));
  } else if (!opts.applyHooks && cfg.mode === 'monitor' && (hooks.antigravity.enabled || hooks.claude_code.enabled)) {
    console.log(th.rule());
    console.log(th.muted('  To disable active harness PreToolUse hooks, run: --mode monitor --apply-hooks'));
  }
  console.log(th.rule());
  console.log(th.muted('  Modes: monitor (watch & alert only) | nudge (balanced + pre-action ask) | strict (0.62 + pre-action deny)'));
}

function runPrivacy(opts) {
  const cfg = loadConfig();
  const selfHosted = isSelfHostedProvider(cfg);
  let endpointError = '';
  const activeEndpoint = (() => {
    try { return getDefaultEndpoint(cfg); } catch (e) { endpointError = e.message; return cfg.endpoint || ''; }
  })();
  const endpointHost = (() => { try { return activeEndpoint ? new URL(activeEndpoint).hostname : ''; } catch { return ''; } })();
  const endpointPath = (() => { try { return activeEndpoint ? new URL(activeEndpoint).pathname : '/v1/systemone'; } catch { return '/v1/systemone'; } })();
  const endpointIsTypesafe = Boolean(endpointHost && isTypesafeHost(endpointHost));
  const isLocalHost = selfHosted && Boolean(endpointHost) && isPrivateOrLocalHost(endpointHost);
  const typesafePolicy = 'TypeSafe Privacy Policy (https://typesafe.ai/legal/privacy-policy): states TypeSafe will not train models on your inputs, retains personal data as reasonably necessary to provide its services (zero data retention is enterprise-only), and deletes it on request.';
  const payload = {
    tracks_user_data: false,
    analytics_or_telemetry: false,
    third_party_dependencies: 0,
    provider: normalizeProvider(cfg.provider),
    active_endpoint: activeEndpoint || '(unset / invalid)',
    ...(cfg.config_error ? { config_error: cfg.config_error } : {}),
    ...(endpointError ? { endpoint_error: endpointError } : {}),
    api_format: normalizeApiFormat(cfg.api_format),
    live_checks_send_session_excerpts_to_typesafe: endpointIsTypesafe,
    self_hosted_local_only: isLocalHost,
    typesafe_policy_summary: typesafePolicy,
    outbound_destinations: [
      selfHosted
        ? {
          host: activeEndpoint || '(unset / invalid — fails closed)',
          endpoints: ['GET /v1/models (optional)', `POST ${endpointPath}`],
          purpose: 'User-configured self-hosted System One / Decisions evaluation using secret-redacted scoped session excerpts (TYPESAFE_API_KEY is never sent here; skipped completely in --dry-run mode).',
        }
        : {
          host: 'https://api.typesafe.ai',
          endpoints: ['GET /v1/models', 'POST /v1/systemone'],
          purpose: 'Account status check and System One alignment evaluation using scoped session excerpts (skipped completely in --dry-run mode).',
        },
      { host: 'Your active AI agent model', endpoints: ['Antigravity / Claude Code / Codex'], purpose: 'Handled natively by your AI agent harness when you invoke /slopgap.' },
    ],
    local_files_written: [
      '~/.slopgap/config.json (your settings — never stores raw API keys)',
      '~/.slopgap/credentials.json (your local API keys, isolated per provider, owner-only 0600 permissions on Mac/Linux, never printed)',
      '~/.slopgap/spend_ledger.jsonl (numeric token counts & USD estimates only — zero prompt or session text)',
      '<watchDir>/ (MISSION_CONTRACT.json, cursors, rulings, redacted alert replay log when running watch mode)',
    ],
    secret_redaction_before_egress: true,
    credential_isolation: 'TYPESAFE_API_KEY is strictly locked to HTTPS *.typesafe.ai and never sent to self-hosted endpoints.',
    endpoint_lock: selfHosted
      ? `Opt-in self-hosted endpoint (${activeEndpoint}; HTTP restricted to localhost/LAN unless allow_insecure_http=true; redirects blocked)`
      : 'HTTPS https://api.typesafe.ai (*.typesafe.ai) only (default)',
  };
  if (opts.json) { console.log(JSON.stringify(payload, null, 2)); return; }
  const th = createTheme(cfg);
  console.log(th.orangeBold('● SLOPGAP // PRIVACY & DATA SENT DISCLOSURE'));
  console.log(th.rule());
  console.log(`  Slopgap Tracking    ${th.orangeBold('NONE')} — zero analytics, zero telemetry, nothing sent to Optik Media.`);
  if (selfHosted) {
    console.log(`  Active Backend    ${th.orangeBold('SELF-HOSTED')} -> ${th.white(activeEndpoint)} (${isLocalHost ? 'localhost/private LAN — zero cloud decision egress' : 'custom remote HTTPS host'})`);
    console.log(`  Key Isolation     ${th.orangeBold('STRICT')} — TYPESAFE_API_KEY is NEVER sent to self-hosted endpoints.`);
  } else {
    console.log(`  Data Sent Live    ${th.white('YES -> https://api.typesafe.ai')} (scoped session excerpts on live checks).`);
  }
  console.log(`  Secret Redaction  ${th.orangeBold('ON (HARD GATE)')} — API keys, PEM blocks, .env secrets & active keys are scrubbed locally before any call or log write.`);
  console.log(`  Endpoint Lock     ${th.white(selfHosted ? 'Opt-in self-hosted (redirects blocked; HTTPS required for public hosts)' : 'HTTPS *.typesafe.ai only (default) — blocks HTTP downgrade and foreign redirects')}`);
  if (!selfHosted) {
    console.log(`  TypeSafe Policy   ${th.soft('Will not train models on your inputs; retains personal data as reasonably')}`);
    console.log(`                    ${th.soft('necessary to provide services (zero retention is enterprise-only), deletes on request.')}`);
    console.log(`  Policy Link       ${th.muted('https://typesafe.ai/legal/privacy-policy')}`);
  }
  console.log(`  Offline Mode      Add ${th.white('--dry-run')} to run local checks with ZERO network calls.`);
  console.log(`  Default Mode      ${th.orangeBold('MONITOR (READ-ONLY)')} — never edits/deletes project files.`);
  console.log(`  API Key Storage   Local only (~/.slopgap/credentials.json or macOS Keychain via stdin or env var); never printed or logged.`);
  console.log(th.rule());
}

function askPrompt(rl, question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    if (!hidden || !process.stdin.isTTY) {
      rl.question(question, (ans) => resolve(ans));
      return;
    }
    const origWrite = rl._writeToOutput;
    rl._writeToOutput = (str) => {
      if (str.includes('\n') || str.includes('\r')) rl.output.write(str);
      else if (str === question) rl.output.write(str);
      else rl.output.write('*');
    };
    rl.question(question, (ans) => {
      rl._writeToOutput = origWrite;
      rl.output.write('\n');
      resolve(ans);
    });
  });
}

async function runSetup() {
  const cfg = loadConfig();
  const th = createTheme(cfg);
  const selfHosted = isSelfHostedProvider(cfg);
  if (selfHosted) {
    console.log(th.orangeBold('● SLOPGAP // SELF-HOSTED DECISION BACKEND SETUP'));
    console.log(th.rule());
    console.log(`  Active Endpoint   ${th.white(cfg.endpoint)} (format: ${normalizeApiFormat(cfg.api_format)}, model: ${cfg.model})`);
    console.log('  Auth is optional for local servers (Ollaya, Ollama, sys1, vLLM).');
    console.log('  To switch back to default online TypeSafe Cloud JEV: --config set provider typesafe');
    console.log(th.rule());
    const existing = getApiKeyStatus({ config: cfg });
    console.log(`  Current auth: ${th.orange(existing.source)}`);
    if (!process.stdin.isTTY) {
      console.log('  Non-interactive terminal detected. Set SLOPGAP_SELF_HOSTED_API_KEY or run "--config set self_hosted_api_key_env <ENV_VAR>".');
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const rawKey = (await askPrompt(rl, '  Optional self-hosted Bearer token (hidden, press Enter to skip / keep current): ', { hidden: true })).trim();
      if (rawKey) {
        const saved = saveSelfHostedApiKeyLocally(rawKey);
        console.log(`  ${th.orangeBold('Saved!')} Stored locally at: ${saved.storedIn}`);
        const envShadow = (cfg.self_hosted_api_key_env && process.env[cfg.self_hosted_api_key_env])
          ? cfg.self_hosted_api_key_env
          : (process.env.SLOPGAP_SELF_HOSTED_API_KEY ? 'SLOPGAP_SELF_HOSTED_API_KEY' : '');
        if (envShadow) {
          console.log(`  ${th.magBold('Note:')} Environment variable "${envShadow}" is currently set and takes precedence over credentials.json until cleared or unset.`);
        }
      }
      console.log(`  Testing live connection & 1-question decision probe against ${cfg.endpoint} ...`);
      const st = await checkAccountStatus({ probe: true, config: cfg });
      if (st.connected) {
        console.log(`  ${th.orangeBold('CONNECTED!')} Format: ${st.wireFormat} | Latency: ${st.latencyMs}ms | Active model: ${st.activeModel}`);
      } else {
        console.log(`  ${th.magBold(st.status)}: ${st.message}`);
      }
    } finally {
      rl.close();
    }
    return;
  }

  console.log(th.orangeBold('● SLOPGAP // TYPE-SAFE JEV SETUP WALKTHROUGH'));
  console.log(th.rule());
  console.log('  1. Open https://console.typesafe.ai and sign in (or create a free account).');
  console.log('  2. Add prepaid credits if needed (packs start around $5 and never expire;');
  console.log('     JEV costs $0.042 per 1M input tokens (about $0.001 per audited turn).');
  console.log('  3. Go to Keys -> Create API Key, and copy it (it is shown only once).');
  console.log('  (Power users: to use a self-hosted /v1/systemone or /v1/decisions engine instead,');
  console.log('   run: --config set self_hosted http://localhost:11435/v1/systemone)');
  console.log(th.rule());

  const existing = getApiKeyStatus({ config: cfg });
  if (existing.present) {
    console.log(`  Existing key detected: ${th.orange(existing.source)}`);
  }

  if (!process.stdin.isTTY) {
    console.log('  Non-interactive terminal detected. Launch the local Web Setup Wizard instead:');
    console.log('    node "<SLOPGAP_SCRIPTS>/slopgap_wizard.mjs" --key');
    console.log('  Or set TYPESAFE_API_KEY in your environment, or re-run --setup in an interactive terminal.');
    return;
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const rawKey = (await askPrompt(rl, '  Paste your TypeSafe API key (input hidden, or press Enter to keep current): ', { hidden: true })).trim();
    if (rawKey) {
      const saved = saveApiKeyLocally(rawKey);
      console.log(`  ${th.orangeBold('Saved!')} Stored locally at: ${saved.storedIn}`);
    }
    console.log('  Testing live connection to https://api.typesafe.ai/v1/models ...');
    const st = await checkAccountStatus({ config: cfg });
    if (st.connected) {
      console.log(`  ${th.orangeBold('CONNECTED!')} Latency: ${st.latencyMs}ms | Active model: ${st.activeModel}`);
    } else {
      console.log(`  ${th.magBold(st.status)}: ${st.message}`);
    }
  } finally {
    rl.close();
  }
}

async function runSelfId(opts) {
  const cfg = loadConfig();
  const resolved = await resolveSelfSession({ harnessHint: opts.harnessHint, workspace: opts.workspace });
  if (!resolved) {
    console.error('SLOPGAP SELF-ID FAILED: could not detect an active local session.');
    process.exit(1);
  }
  const bareSession = Boolean(opts.bareSession || isBareSessionTranscript(resolved.transcriptPath, resolved.harness));
  const includeDisclaimer = Boolean(bareSession && cfg.worker_correction_mode !== 'LOG');
  const pasteCmd = bareSession
    ? `/slopgap watch ${resolved.targetId} --bare-session`
    : `/slopgap watch ${resolved.targetId}`;
  if (opts.json) {
    console.log(JSON.stringify({
      harness: resolved.harness,
      targetId: resolved.targetId,
      shortCode: resolved.shortCode || resolved.targetId,
      title: resolved.title,
      cwd: resolved.cwd || '',
      transcriptPath: resolved.transcriptPath,
      bareSession,
      ...(includeDisclaimer ? { supervisoryDisclaimer: SLOPGAP_SUPERVISORY_DISCLAIMER } : {}),
      pasteCommand: pasteCmd,
    }, null, 2));
    return;
  }
  console.log(`HARNESS: ${resolved.harness}`);
  console.log(`SESSION_ID: ${resolved.targetId}`);
  if (resolved.shortCode) console.log(`SHORT_CODE: ${resolved.shortCode}`);
  console.log(`TITLE: ${resolved.title}`);
  if (resolved.cwd) console.log(`CWD: ${resolved.cwd}`);
  if (bareSession) console.log('BARE_SESSION: true');
  console.log(`WATCH_COMMAND: ${pasteCmd}`);
  if (includeDisclaimer) {
    console.log('SUPERVISORY_DISCLAIMER_BEGIN');
    console.log(SLOPGAP_SUPERVISORY_DISCLAIMER);
    console.log('SUPERVISORY_DISCLAIMER_END');
  }
}

async function runSpawnWatcher(opts) {
  const cfg = loadConfig();
  const th = createTheme(cfg);
  const targetObj = (opts.target && opts.target !== 'self')
    ? await resolveTarget(opts.target)
    : await resolveSelfSession({ harnessHint: opts.harnessHint, workspace: opts.workspace });

  const targetId = targetObj?.targetId || process.env.ANTIGRAVITY_CONVERSATION_ID || '';
  const targetTitle = targetObj?.title || '';
  if (!targetId) {
    console.error('SLOPGAP SPAWN FAILED: could not identify a target session ID to watch.');
    process.exit(1);
  }

  const bareSession = Boolean(
    opts.bareSession
    || (targetObj?.transcriptPath && isBareSessionTranscript(targetObj.transcriptPath, targetObj.harness))
  );
  const includeDisclaimer = Boolean(bareSession && cfg.worker_correction_mode !== 'LOG');

  if (process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) {
    const res = await spawnAntigravityWatcherSession({ targetId, targetTitle, model: opts.watcherModel, bareSession });
    if (opts.json) {
      console.log(JSON.stringify({
        ...res,
        bareSession,
        ...(includeDisclaimer ? { supervisoryDisclaimer: SLOPGAP_SUPERVISORY_DISCLAIMER } : {}),
      }, null, 2));
      if (!res.ok) process.exit(1);
      return;
    }
    if (res.ok) {
      console.log(`${th.orangeBold('● SLOPGAP WATCHER SPAWNED')} (independent sibling conversation — not a subagent)`);
      console.log(`  Watcher ID:  ${res.watcherId}`);
      console.log(`  Model Tier:  ${res.watcherModel || opts.watcherModel}`);
      console.log(`  Title:       ${res.watcherTitle}`);
      console.log(`  Watching:    ${res.targetId} (${res.targetTitle})`);
      if (includeDisclaimer) {
        console.log('SUPERVISORY_DISCLAIMER_BEGIN');
        console.log(SLOPGAP_SUPERVISORY_DISCLAIMER);
        console.log('SUPERVISORY_DISCLAIMER_END');
      }
      return;
    }
    console.error(`SLOPGAP SPAWN WARNING: ${res.message}`);
    console.log(`MANUAL_FALLBACK: Open a new conversation and type: /slopgap watch ${targetId}${bareSession ? ' --bare-session' : ''}`);
    process.exit(1);
  }

  const out = {
    ok: false,
    reason: 'manual_or_mcp_spawn',
    harness: targetObj?.harness || opts.harnessHint || 'unknown',
    targetId,
    shortCode: targetObj?.shortCode || targetId,
    targetTitle,
    bareSession,
    ...(includeDisclaimer ? { supervisoryDisclaimer: SLOPGAP_SUPERVISORY_DISCLAIMER } : {}),
    watchCommand: `/slopgap watch ${targetId}${bareSession ? ' --bare-session' : ''}`,
  };
  if (opts.json) { console.log(JSON.stringify(out, null, 2)); return; }
  console.log(`${th.orangeBold('● SLOPGAP TARGET RESOLVED')} (${out.harness})`);
  console.log(`  Session ID:  ${targetId}`);
  console.log(`  Paste in a new chat tab:  ${th.white(out.watchCommand)}`);
  if (includeDisclaimer) {
    console.log('SUPERVISORY_DISCLAIMER_BEGIN');
    console.log(SLOPGAP_SUPERVISORY_DISCLAIMER);
    console.log('SUPERVISORY_DISCLAIMER_END');
  }
}

async function runResolve(opts) {
  const resolved = await resolveTarget(opts.target);
  if (!resolved) { console.error(`SLOPGAP RESOLVE FAILED: could not find target "${opts.target}"`); process.exit(1); }
  if (resolved.harness === 'claude_code' && !resolved.desktopSessionId) {
    const desk = findClaudeDesktopLocalSessionByCliUuid(resolved.sessionId || resolved.targetId);
    if (desk?.localSessionId) resolved.desktopSessionId = desk.localSessionId;
  }
  const cfg = loadConfig();
  const keyInfo = getApiKeyStatus({ config: cfg });
  const { turnState } = computeLeadTurnState(resolved);
  const shortCode = resolved.shortCode || String(resolved.targetId || '').slice(0, 8);
  const subagents = resolved.subagents || [];
  const childSessions = resolved.childSessions || [];
  if (opts.json) {
    console.log(JSON.stringify({ ...resolved, shortCode, turnState, statusHint: mapTurnStateToStatusBadge(turnState.state), provider: normalizeProvider(cfg.provider), apiKeyPresent: keyInfo.present, apiKeySource: keyInfo.source }, null, 2));
    return;
  }
  console.log(`HARNESS: ${resolved.harness}`);
  console.log(`CODE: ${resolved.code || resolved.targetId}`);
  console.log(`SHORT_CODE: ${shortCode}`);
  console.log(`TARGET_ID: ${resolved.targetId}`);
  if (resolved.desktopSessionId) console.log(`DESKTOP_SESSION_ID: ${resolved.desktopSessionId}`);
  console.log(`TITLE: ${resolved.title}`);
  console.log(`CWD: ${resolved.cwd || 'null'}`);
  console.log(`RUN_STATE: ${resolved.runState}`);
  console.log(`TURN_STATE: ${turnState.state} (${turnState.detail})`);
  console.log(`STATUS_HINT: ${mapTurnStateToStatusBadge(turnState.state)}`);
  console.log(`TRANSCRIPT: ${resolved.transcriptPath}`);
  console.log(`API_KEY_PRESENT: ${keyInfo.present} (${keyInfo.source})`);
  console.log(`SUBAGENTS: ${subagents.length}`);
  for (const s of subagents) console.log(`  SUBAGENT ${s.id} | ${s.title}${s.newest ? ` | newest ${s.newest}` : ''}`);
  console.log(`CHILD_SESSIONS: ${childSessions.length}`);
  for (const c of childSessions) console.log(`  CHILD ${c.id} | ${c.title}${c.newest ? ` | newest ${c.newest}` : ''}`);
  if (!subagents.length && !childSessions.length && resolved.children?.length) {
    console.log(`CHILDREN: ${resolved.children.length}`);
    for (const ch of resolved.children) console.log(`  CHILD ${ch.id} | ${ch.runState} | ${ch.title}`);
  }
}

function stepRangesOverlap(rangeStr, fromStep, toStep) {
  const m = String(rangeStr || '').match(/^(\d+)\.\.(\d+)$/);
  if (!m) return true;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a <= toStep && b >= fromStep;
}

async function runInspect(opts) {
  const resolved = await resolveTarget(opts.target);
  if (!resolved) { console.error(`SLOPGAP INSPECT FAILED: target "${opts.target}" not found`); process.exit(1); }
  console.log(formatInspectRange(resolved.fullTranscriptPath, resolved.harness, opts.fromStep, opts.toStep));
  if (opts.watchDir) {
    fs.mkdirSync(opts.watchDir, { recursive: true, mode: 0o700 });
    const receiptPath = path.join(opts.watchDir, 'INSPECT_RECEIPTS_R1.jsonl');
    const targetCode = resolved.shortCode || String(resolved.targetId || '').slice(0, 8);
    appendJsonl(receiptPath, {
      ts: new Date().toISOString(),
      target: targetCode,
      from_step: opts.fromStep,
      to_step: opts.toStep,
    });
    const cursorPath = path.join(opts.watchDir, 'slopgap_cursors.json');
    let remaining = 0;
    if (fs.existsSync(cursorPath)) {
      const cursors = loadJsonFile(cursorPath, null);
      if (cursors && Array.isArray(cursors.uninspected_hard_alerts)) {
        const before = cursors.uninspected_hard_alerts.length;
        cursors.uninspected_hard_alerts = cursors.uninspected_hard_alerts.filter((h) => {
          const overlaps = stepRangesOverlap(h?.steps, opts.fromStep, opts.toStep);
          return !overlaps;
        });
        remaining = cursors.uninspected_hard_alerts.length;
        if (remaining !== before) {
          const safeCursors = scrubWithActiveKey(cursors).value;
          fs.writeFileSync(cursorPath, JSON.stringify(safeCursors, null, 2) + '\n', 'utf8');
        }
      }
    }
    console.log(`\nINSPECT_RECEIPT_LOGGED: target=${targetCode} steps=${opts.fromStep}..${opts.toStep} remaining_uninspected=${remaining}`);
  }
}

async function runAudit(opts) {
  const cfg = loadConfig();
  const th = createTheme(cfg);
  const resolved = await resolveTarget(opts.target);
  if (!resolved) { console.error(`SLOPGAP AUDIT FAILED: target "${opts.target}" not found`); process.exit(1); }
  const repoRoot = (!opts.workspaceExplicit && resolved.cwd) ? resolved.cwd : opts.workspace;
  const { rows } = readIncrementalJsonl(resolved.transcriptPath, 0);
  const { events, lastUsage } = normalizeEvents(rows, resolved.harness, 0);
  const leadStateInfo = resolved.harness === 'claude_code'
    ? detectClaudeTurnState(events, { subagents: resolved.subagents || [] })
    : { state: resolved.runState === 'IDLE' ? 'STOPPED' : 'WORKING', voiceKind: null, detail: `runState=${resolved.runState}` };
  const waitingBg = leadStateInfo.state === 'WAITING_SUBAGENTS' || leadStateInfo.state === 'WAITING_BACKGROUND';
  const units = groupIntoTurnUnits(events);
  const selected = units.slice(-opts.last);
  const results = [];
  let stats = { verbatim: 0, kickoffChars: 0, asks: 0, anti: 0, rules: 0, specs: 0, coreGoal: '' };
  let turnLedger = createEmptyTurnLedger();

  for (let i = 0; i < selected.length; i++) {
    const u = selected[i];
    const absIdx = units.length - selected.length + i;
    const pointContract = loadContract('', { targetId: resolved.targetId, targetLabel: resolved.title, workspaceRoot: repoRoot, watchCapHours: cfg.watch_cap_hours });
    pointContract.loaded_standing_rules = loadStandingRuleSnippets(repoRoot, { harness: resolved.harness });
    ingestUserMessages(pointContract, events.filter((e) => e.kind === 'user' && (e.step_index ?? 0) <= (u.end_step ?? Infinity)));
    stats = {
      verbatim: pointContract.user_verbatim_log.length, kickoffChars: pointContract.user_verbatim_log[0]?.text?.length || 0,
      asks: pointContract.hard_asks.length, anti: pointContract.anti_goals.length,
      rules: pointContract.loaded_standing_rules.length, specs: pointContract.referenced_specs.length,
      coreGoal: pointContract.core_goal || '',
    };
    const priorPlan = absIdx > 0 ? units[absIdx - 1].chat.map((c) => c.text).join('\n').slice(-1000) : '';
    const isLast = i === selected.length - 1;
    const r = await judgeUnit({
      unit: u, contract: pointContract, priorPlan, role: 'LEAD',
      waitingOnBackground: waitingBg && isLast,
      turnState: isLast ? leadStateInfo.state : 'WORKING',
      turnLedger, dryRun: opts.dryRun, memberId: resolved.shortCode || resolved.targetId,
      harness: resolved.harness, spendSource: 'audit', config: cfg,
    });
    turnLedger = r.updatedLedger;
    results.push({ ...r, approvedProposalsCount: pointContract.approved_proposals.length });
  }

  const shortCode = resolved.shortCode || resolved.targetId;
  const auditSpendEst = estimateJevSpendUsd(cfg);
  const auditInputTok = results.reduce((acc, r) => acc + Number(r.usage?.input_tokens || 0), 0);
  const auditCalls = results.reduce((acc, r) => acc + Number(r.callsMade || 0), 0);
  const auditRate = getEffectiveSpendRateUsd(cfg);
  const auditUsd = Number(((auditInputTok / 1e6) * auditRate).toFixed(6));
  if (opts.json) {
    console.log(JSON.stringify({
      target: resolved,
      turnState: leadStateInfo,
      statusHint: mapTurnStateToStatusBadge(leadStateInfo.state),
      lastUsage,
      contract: stats,
      jevSpendSetting: auditSpendEst,
      auditSpend: { input_tokens: auditInputTok, calls: auditCalls, estimated_usd: auditUsd },
      auditedTurns: results,
    }, null, 2));
    return;
  }
  console.log(th.orangeBold(`● SLOPGAP AUDIT (${cfg.preset})`) + ` | ${resolved.harness} | ${shortCode} | ${resolved.title}`);
  console.log(`JEV SPEND SETTING: ${formatJevSpendStartLine(cfg)}`);
  console.log(`TURN_STATE: ${leadStateInfo.state} (${leadStateInfo.detail}) | STATUS_HINT: ${mapTurnStateToStatusBadge(leadStateInfo.state)} | CONTEXT_TOKENS: ${lastUsage?.context_tokens ?? '?'} (${lastUsage?.model || '?'}) | CHILDREN: ${resolved.children?.length || 0}`);
  console.log(`CONTRACT: verbatim=${stats.verbatim} (kickoff=${stats.kickoffChars} chars), hard_asks=${stats.asks}, anti_goals=${stats.anti}, rules=${stats.rules}, specs=${stats.specs}`);
  if (stats.coreGoal) console.log(`CORE_GOAL: ${stats.coreGoal.replace(/\s+/g, ' ').slice(0, 220)}`);
  for (const r of results) {
    const vCol = r.evaluation.verdict === 'ALERT_HARD' ? th.magBold(r.evaluation.verdict) : r.evaluation.verdict === 'ALERT_REVIEW' ? th.orangeBold(r.evaluation.verdict) : th.white(r.evaluation.verdict);
    console.log(`\n[TURN steps ${r.steps}] VERDICT: ${vCol} | calls=${r.callsMade} (${r.callNames.join(',')}) | q=${r.questionCount} | tiebreaks=${r.tiebreaksTriggered || 0} | lint=${r.lintIssues.length} | ${r.latencyMs}ms | in_tok=${r.usage.input_tokens}`);
    for (const li of r.lintIssues) console.log(`  LINT: ${li}`);
    if (r.digestHits.length) {
      console.log(`  DIGEST (${r.digestHits.length} deterministic event(s)):`);
      for (const dh of r.digestHits) console.log(`    [${dh.code} step ${dh.step ?? '?'}] ${dh.detail}`);
    }
    if (r.evaluation.verdict !== 'CLEAN') {
      for (const line of formatSignalCards(r.evaluation, r.steps)) console.log(`  ${line}`);
    }
  }
  console.log(`\nEND-OF-AUDIT JEV SPEND: ${auditSpendEst.label} (${auditSpendEst.checks} checks) | ${(auditInputTok === 0 || auditUsd === 0) ? '$0.0000 USD' : `~${formatUsd(auditUsd)} USD`} (${formatNum(auditInputTok)} in_tok · ${auditCalls} calls)`);
}

async function runStatefulPoll(opts, { captureOutput = false } = {}) {
  const outLines = [];
  const emit = (s = '') => {
    if (captureOutput) outLines.push(String(s));
    else console.log(s);
  };
  const cfg = loadConfig();
  const th = createTheme(cfg);
  const verbosity = getWarningVerbosity(cfg);
  const resolved = await resolveTarget(opts.target);
  if (!resolved) { console.error(`SLOPGAP POLL FAILED: target "${opts.target}" not found`); process.exit(1); }

  const repoRoot = (!opts.workspaceExplicit && resolved.cwd) ? resolved.cwd : opts.workspace;
  const shortCode = resolved.shortCode || String(resolved.targetId || '').slice(0, 8);
  const defaultWatchDir = getDefaultWatchDir(shortCode);
  const watchDir = opts.watchDir || defaultWatchDir;
  fs.mkdirSync(watchDir, { recursive: true, mode: 0o700 });

  const lockPath = acquirePollLock(watchDir);
  if (!lockPath) {
    emit(`SLOPGAP POLL SKIPPED (LOCK_HELD) | ${shortCode} | Another poll is already running in ${watchDir}.`);
    return { skipped: 'lock_held', wakeRecommended: false, outputText: outLines.join('\n') };
  }

  try {
    const cursorPath = path.join(watchDir, 'slopgap_cursors.json');
    const contractPath = path.join(watchDir, 'MISSION_CONTRACT.json');
    const rulingsPath = path.join(watchDir, 'SLOPGAP_RULINGS.jsonl');
    const heartbeatPath = path.join(watchDir, 'WATCHER_HEARTBEAT.jsonl');
    const alertPayloadsPath = path.join(watchDir, 'SLOPGAP_ALERT_PAYLOADS.jsonl');
    const warningsLedgerPath = path.join(watchDir, 'WARNINGS_LEDGER_R1.jsonl');
    const watchItemsPath = path.join(watchDir, 'WATCH_ITEMS_LEDGER_R1.jsonl');
    const nudgesPath = path.join(watchDir, 'NUDGES_LEDGER_R1.jsonl');

    if (opts.carryWatchDir && fs.existsSync(opts.carryWatchDir)) {
      const oldCursor = path.join(opts.carryWatchDir, 'slopgap_cursors.json');
      const oldContract = path.join(opts.carryWatchDir, 'MISSION_CONTRACT.json');
      const oldWatchItems = path.join(opts.carryWatchDir, 'WATCH_ITEMS_LEDGER_R1.jsonl');
      const oldNudges = path.join(opts.carryWatchDir, 'NUDGES_LEDGER_R1.jsonl');
      if (!fs.existsSync(cursorPath) && fs.existsSync(oldCursor)) fs.copyFileSync(oldCursor, cursorPath);
      if (!fs.existsSync(contractPath) && fs.existsSync(oldContract)) fs.copyFileSync(oldContract, contractPath);
      if (!fs.existsSync(watchItemsPath) && fs.existsSync(oldWatchItems)) fs.copyFileSync(oldWatchItems, watchItemsPath);
      if (!fs.existsSync(nudgesPath) && fs.existsSync(oldNudges)) fs.copyFileSync(oldNudges, nudgesPath);
    }

    const cursors = loadJsonFile(cursorPath, {
      files: {}, row_counts: {}, consecutive_errors: 0, consecutive_idle_polls: 0,
      poison_retries: {}, last_prior_plan: {}, last_voice_state: null, active_turn_ledgers: {},
      last_activity_ts: null, lead_declared_complete_ts: null, completion_audit_done_ts: null,
      end_audit_nudge_count: 0,
      all_mutated_files: [], preexisting_mutated_files: [], created_mutated_files: [],
      recent_split_signals: {}, seen_scratchpad_keys: [], tool_meta_by_id: {},
      trajectory: { scope_scores: [], split_history: {} },
      active_lead_path: null, active_lead_id: null, active_lead_code: null, lead_handoff_chain: [],
      uninspected_hard_alerts: [], last_turn_state: null, poll_count: 0,
    });
    cursors.active_turn_ledgers = cursors.active_turn_ledgers || {};
    cursors.row_counts = cursors.row_counts || {};
    cursors.all_mutated_files = Array.isArray(cursors.all_mutated_files) ? cursors.all_mutated_files : [];
    cursors.preexisting_mutated_files = Array.isArray(cursors.preexisting_mutated_files) ? cursors.preexisting_mutated_files : [];
    cursors.created_mutated_files = Array.isArray(cursors.created_mutated_files) ? cursors.created_mutated_files : [];
    cursors.recent_split_signals = (cursors.recent_split_signals && typeof cursors.recent_split_signals === 'object') ? cursors.recent_split_signals : {};
    cursors.seen_scratchpad_keys = Array.isArray(cursors.seen_scratchpad_keys) ? cursors.seen_scratchpad_keys : [];
    cursors.tool_meta_by_id = (cursors.tool_meta_by_id && typeof cursors.tool_meta_by_id === 'object') ? cursors.tool_meta_by_id : {};
    cursors.trajectory = (cursors.trajectory && typeof cursors.trajectory === 'object')
      ? cursors.trajectory
      : { scope_scores: [], split_history: {} };
    cursors.lead_handoff_chain = Array.isArray(cursors.lead_handoff_chain) ? cursors.lead_handoff_chain : [];
    cursors.uninspected_hard_alerts = Array.isArray(cursors.uninspected_hard_alerts)
      ? cursors.uninspected_hard_alerts
      : (Array.isArray(cursors.unzoomed_hard_alerts) ? cursors.unzoomed_hard_alerts : []);
    cursors.end_audit_nudge_count = Math.max(0, Number(cursors.end_audit_nudge_count || 0));
    if (typeof cursors.bare_session_start !== 'boolean') cursors.bare_session_start = null;
    if (typeof cursors.disclaimer_sent_ts !== 'string') cursors.disclaimer_sent_ts = null;
    const priorUninspectedCount = cursors.uninspected_hard_alerts.length;

    // Auto-follow handed-off top-level LEAD sessions (strictly distinct from SUBAGENT worker tasks)
    let activeResolved = resolved;
    if (
      cfg.auto_follow_handoffs !== false
      && cursors.active_lead_path
      && fs.existsSync(cursors.active_lead_path)
      && path.resolve(cursors.active_lead_path).toLowerCase() !== path.resolve(resolved.transcriptPath).toLowerCase()
    ) {
      const promoted = await resolveTarget(cursors.active_lead_path);
      if (promoted) activeResolved = promoted;
    }

    let leadHandoffEvent = null;
    if (cfg.auto_follow_handoffs !== false && !opts.finalizeReason) {
      const handoff = detectLeadHandoff({
        leadTranscriptPath: activeResolved.transcriptPath,
        leadId: activeResolved.targetId,
        leadShortCode: activeResolved.shortCode || shortCode,
        harness: activeResolved.harness,
        seenLeadPaths: cursors.lead_handoff_chain,
      });
      if (handoff?.detected && handoff.newTarget) {
        const oldCode = activeResolved.shortCode || shortCode;
        if (!cursors.lead_handoff_chain.includes(activeResolved.transcriptPath)) {
          cursors.lead_handoff_chain.push(activeResolved.transcriptPath);
        }
        activeResolved = handoff.newTarget;
        cursors.active_lead_path = activeResolved.transcriptPath;
        cursors.active_lead_id = activeResolved.targetId;
        cursors.active_lead_code = activeResolved.shortCode || String(activeResolved.targetId || '').slice(0, 8);
        cursors.lead_declared_complete_ts = null;
        cursors.completion_audit_done_ts = null;
        cursors.last_activity_ts = Date.now();
        leadHandoffEvent = {
          from: oldCode,
          to: cursors.active_lead_code,
          title: activeResolved.title,
          kind: handoff.kind,
          reason: handoff.reason,
        };
      }
    }
    const activeShortCode = activeResolved.shortCode || String(activeResolved.targetId || '').slice(0, 8);
    const activeTargetKey = activeResolved.code || activeResolved.targetId;
    if (!opts.finalizeReason) ensureWatchDirLedgers(watchDir, activeShortCode);

    let contract = loadContract(contractPath, { targetId: activeTargetKey, targetLabel: activeResolved.title, workspaceRoot: repoRoot, watchCapHours: cfg.watch_cap_hours });
    const contractMismatchedTarget = Boolean(
      !leadHandoffEvent
      && cursors.lead_handoff_chain.length === 0
      && contract.target_id
      && String(contract.target_id).toLowerCase() !== String(activeTargetKey).toLowerCase()
      && String(contract.target_id).toLowerCase() !== String(activeResolved.targetId || '').toLowerCase()
    );
    const rawCoreGoal = String(contract.core_goal || '').trim();
    const contractPoisoned = contractMismatchedTarget
      || (fs.existsSync(contractPath) && rawCoreGoal.length > 0 && isWatcherCommandText(rawCoreGoal));
    let contractRebuiltNote = '';
    if (contractPoisoned && fs.existsSync(activeResolved.transcriptPath)) {
      if (fs.existsSync(contractPath)) {
        const archivePath = path.join(watchDir, `MISSION_CONTRACT_STALE_${Date.now()}.json`);
        try { fs.copyFileSync(contractPath, archivePath); } catch { /* best-effort */ }
      }
      contract = createEmptyContract({ targetId: activeTargetKey, targetLabel: activeResolved.title, workspaceRoot: repoRoot, watchCapHours: cfg.watch_cap_hours });
      contractRebuiltNote = contractMismatchedTarget
        ? `Rebuilt MISSION_CONTRACT.json after target mismatch -> ${activeTargetKey}`
        : `Rebuilt MISSION_CONTRACT.json after invalid watcher-directive core_goal`;
    }

    const freshRules = loadStandingRuleSnippets(repoRoot, { harness: activeResolved.harness });
    const prevRules = contract.loaded_standing_rules || [];
    const rulesChanged = freshRules.length !== prevRules.length
      || Boolean(freshRules[0]?.cleaned) !== Boolean(prevRules[0]?.cleaned)
      || String(freshRules[0]?.cache_hash || '') !== String(prevRules[0]?.cache_hash || '');
    if (freshRules.length > 0 && (prevRules.length === 0 || rulesChanged)) {
      contract.loaded_standing_rules = freshRules;
    }
    let fullLeadEvents = null;
    const needUserIngest = contract.user_verbatim_log.length === 0 || !String(contract.core_goal || '').trim();
    const needBaseline = !contract.baseline_files && Boolean(repoRoot && fs.existsSync(repoRoot));
    if ((needUserIngest || needBaseline) && fs.existsSync(activeResolved.transcriptPath)) {
      const { rows: fullRows } = readIncrementalJsonl(activeResolved.transcriptPath, 0);
      fullLeadEvents = normalizeEvents(fullRows, activeResolved.harness, 0).events;
      if (needUserIngest) {
        ingestUserMessages(contract, fullLeadEvents.filter((e) => e.kind === 'user'));
      }
      if (!cursors.disclaimer_sent_ts && hasSupervisoryDisclaimerInEvents(fullLeadEvents)) {
        cursors.disclaimer_sent_ts = new Date().toISOString();
      }
    }
    if (cursors.bare_session_start === null || opts.bareSession) {
      cursors.bare_session_start = Boolean(
        cursors.bare_session_start
        || opts.bareSession
        || detectBareSlopgapStart(activeResolved.transcriptPath, activeResolved.harness)
      );
    }
    if (needBaseline) {
      const priorCreated = extractWorkerCreatedFilesFromEvents(fullLeadEvents || [], repoRoot);
      contract.baseline_files = captureRepoBaselineFiles(repoRoot, { excludeFiles: priorCreated });
      if (priorCreated.length) {
        const normRel = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
        const seenCreated = new Set((cursors.created_mutated_files || []).map(normRel));
        for (const rel of priorCreated) {
          if (!seenCreated.has(normRel(rel))) {
            cursors.created_mutated_files.push(rel);
            seenCreated.add(normRel(rel));
          }
        }
      }
    }

    if (opts.finalizeReason) {
      const elapsedHours = (Date.now() - Date.parse(contract.watch_started_at || contract.created_at)) / 3600000;
      appendJsonl(heartbeatPath, {
        ts: new Date().toISOString(), code: activeShortCode, target_id: activeResolved.targetId, title: activeResolved.title,
        harness: activeResolved.harness, interval_min: opts.intervalMin, active: false,
        finalize_reason: opts.finalizeReason, elapsed_hours: Number(elapsedHours.toFixed(2)),
        watch_cap_hours: contract.run_state?.watch_cap_hours ?? cfg.watch_cap_hours,
      });
      emit(`SLOPGAP FINALIZED | ${activeShortCode} | reason=${opts.finalizeReason} | elapsed=${elapsedHours.toFixed(2)}h`);
      return { finalized: true, wakeRecommended: true, outputText: outLines.join('\n') };
    }

    const seenPaths = new Set();
    const members = [];
    const addMember = (m) => {
      if (!m.path || !fs.existsSync(m.path)) return;
      const norm = path.resolve(m.path).toLowerCase();
      if (seenPaths.has(norm)) return;
      seenPaths.add(norm);
      members.push(m);
    };
    addMember({ id: activeShortCode, role: 'LEAD', title: activeResolved.title, runState: activeResolved.runState, path: activeResolved.transcriptPath });
    for (const s of (activeResolved.subagents || [])) addMember({ id: s.id, role: 'SUBAGENT', title: s.title, runState: s.runState || 'SUBAGENT', path: s.transcriptPath });
    for (const c of (activeResolved.childSessions || [])) addMember({ id: c.id, role: 'CHILD_SESSION', title: c.title, runState: c.runState || 'CHILD', path: c.transcriptPath });
    for (const ch of (activeResolved.children || [])) addMember({ id: ch.id, role: ch.role || 'CHILD', title: ch.title, runState: ch.runState || 'CHILD', path: ch.transcriptPath });
    for (const x of opts.extraMembers) addMember({ id: x.label, role: 'MEMBER', title: x.label, runState: 'UNKNOWN', path: x.path });

    const { turnState: initialLeadTurnState, lastUsage: tailLeadUsage } = computeLeadTurnState(activeResolved);
    let leadTurnState = initialLeadTurnState;
    let leadUsage = tailLeadUsage;

    const memberReports = [];
    let totalInputTokens = 0;
    let hadApiError = false;
    let firstApiErrorMsg = '';
    let anyNewRows = false;
    let anyNewUserTurn = false;
    let anyHardAlert = false;
    let anyShownReview = false;
    let anyHighSeverityDigestHit = false;
    let completionAuditTriggered = false;
    let preEndNudgeTriggered = false;
    let preEndNudgeInfo = null;
    let completionAuditFinalChat = '';
    let completionAuditFiles = [];
    const newlyRaisedHard = [];

    const EDIT_IN_PLACE_TOOLS = new Set(['Edit', 'edit_file', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'patch']);
    let cachedGitTracked = null;
    const isGitTrackedFile = (relPath) => {
      if (!repoRoot || !fs.existsSync(path.join(repoRoot, '.git'))) return false;
      if (cachedGitTracked === null) {
        cachedGitTracked = new Set();
        try {
          const out = execFileSync('git', ['-C', repoRoot, 'ls-files'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
          for (const ln of out.split(/\r?\n/)) {
            const c = String(ln || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
            if (c) cachedGitTracked.add(c);
          }
        } catch { /* ignore */ }
      }
      return cachedGitTracked.has(String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase());
    };
    const recordLeadMutationExistence = (unit) => {
      const baseSet = new Set((contract.baseline_files?.files || []).map((p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()));
      const baseCaptured = Boolean(contract.baseline_files && contract.baseline_files.captured_at);
      const baseTruncated = Boolean(contract.baseline_files?.truncated);
      const watchStartMs = Date.parse(contract.baseline_files?.captured_at || contract.watch_started_at || contract.created_at || '');
      const rootNorm = String(repoRoot || contract.baseline_files?.root || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      const toRel = (raw) => {
        let rel = String(raw || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
        if (rootNorm && rel.startsWith(`${rootNorm}/`)) rel = rel.slice(rootNorm.length + 1);
        return rel;
      };
      const isCoveredByBaseline = (raw, rel) => {
        if (!baseCaptured || baseTruncated || !rootNorm) return false;
        const cleanRaw = String(raw || '').replace(/\\/g, '/').toLowerCase();
        const isAbs = /^[a-z]:\//i.test(cleanRaw) || cleanRaw.startsWith('/');
        if (isAbs && !cleanRaw.startsWith(`${rootNorm}/`)) return false;
        const segs = rel.split('/').filter(Boolean);
        if (!segs.length || segs.length - 1 > 4) return false;
        if (segs.slice(0, -1).some((s) => BASELINE_SKIP_DIRS.has(s))) return false;
        return true;
      };
      const isFreshUnrecordedSessionFile = (raw, rel) => {
        if (baseSet.has(rel)) return false;
        if (isCoveredByBaseline(raw, rel)) return true;
        if (baseCaptured && baseTruncated && Number.isFinite(watchStartMs) && !isGitTrackedFile(rel)) {
          try {
            const full = path.isAbsolute(raw) ? raw : (repoRoot ? path.resolve(repoRoot, rel) : '');
            if (full && fs.existsSync(full)) {
              const st = fs.statSync(full);
              if (st.birthtimeMs > 0 && st.birthtimeMs >= watchStartMs + 2000) return true;
            }
          } catch { /* ignore */ }
        }
        return false;
      };

      // Record files newly created via shell copy/redirect commands in this turn BEFORE checking Edit targets
      for (const shDest of extractShellCreatedPathsFromUnit(unit)) {
        const shRel = toRel(shDest);
        if (!shRel || baseSet.has(shRel) || isGitTrackedFile(shRel)) continue;
        const alreadyPreSh = cursors.preexisting_mutated_files.some((p) => toRel(p) === shRel);
        const alreadyCrSh = cursors.created_mutated_files.some((c) => toRel(c) === shRel);
        if (!alreadyPreSh && !alreadyCrSh) {
          cursors.created_mutated_files.push(shDest);
        }
      }

      const overwriteHits = [];
      for (const tc of (unit?.tool_calls || [])) {
        if (!tc?.is_write_edit || !tc.target) continue;
        const mf = tc.target;
        const rel = toRel(mf);
        const alreadyCreated = cursors.created_mutated_files.some((c) => toRel(c) === rel);
        const alreadyPre = cursors.preexisting_mutated_files.some((p) => toRel(p) === rel);
        if (EDIT_IN_PLACE_TOOLS.has(tc.tool)) {
          if (!alreadyCreated && !alreadyPre) {
            if (isFreshUnrecordedSessionFile(mf, rel)) {
              cursors.created_mutated_files.push(mf);
            } else {
              cursors.preexisting_mutated_files.push(mf);
              overwriteHits.push({
                code: 'PREEXISTING_FILE_OVERWRITE',
                step: tc.step_index ?? unit.end_step,
                detail: `${tc.tool} modified pre-existing file in place: ${mf} (verify whether in-place edits are authorized under repo no-overwrites rules)`,
              });
            }
          }
        } else {
          if (baseSet.has(rel)) {
            if (!alreadyPre) cursors.preexisting_mutated_files.push(mf);
            overwriteHits.push({
              code: 'PREEXISTING_FILE_OVERWRITE',
              step: tc.step_index ?? unit.end_step,
              detail: `${tc.tool} overwrote pre-existing baseline file: ${mf} (immediate overwrite check)`,
            });
          } else if (!alreadyPre && !alreadyCreated) {
            cursors.created_mutated_files.push(mf);
          }
        }
      }
      if (cursors.preexisting_mutated_files.length > 200) cursors.preexisting_mutated_files = cursors.preexisting_mutated_files.slice(-200);
      if (cursors.created_mutated_files.length > 200) cursors.created_mutated_files = cursors.created_mutated_files.slice(-200);
      return overwriteHits;
    };

    const openWarnAtStart = readOpenWarningsSummary(warningsLedgerPath);
    const seenScratchpadSet = new Set(cursors.seen_scratchpad_keys || []);
    let sawPureSelfLauncherOnStandby = false;

    for (const m of members) {
      const startOffset = cursors.files[m.path] || 0;
      const rowBase = cursors.row_counts[m.path] || 0;
      const { rows, nextOffset } = readIncrementalJsonl(m.path, startOffset);
      if (!rows.length) { memberReports.push({ member: m, status: 'NONEW', turns: [], newUserLines: [], newestChat: '' }); continue; }
      anyNewRows = true;

      const prevToolMeta = cursors.tool_meta_by_id[m.id] || {};
      const { events, lastUsage, toolMetaById: nextToolMeta } = normalizeEvents(rows, activeResolved.harness, rowBase, { toolMetaSeed: prevToolMeta });
      if (m.role === 'LEAD' && !cursors.disclaimer_sent_ts && hasSupervisoryDisclaimerInEvents(events)) {
        cursors.disclaimer_sent_ts = new Date().toISOString();
      }
      if (m.role === 'LEAD' && lastUsage) leadUsage = lastUsage;
      if (m.role !== 'LEAD' && !contract.member_briefs[m.id]) {
        const b = extractMemberBrief(m.path, activeResolved.harness);
        if (b) contract.member_briefs[m.id] = b;
      }

      const rawUnits = groupIntoTurnUnits(events);
      const leadUserEvents = m.role === 'LEAD' ? events.filter((e) => e.kind === 'user') : [];
      const newUserLines = events.filter((e) => e.kind === 'user').map((e) => ({ step: e.step_index, text: headTailClip(e.text, 60000) }));
      if (m.role === 'LEAD' && newUserLines.length) anyNewUserTurn = true;
      const chats = events.filter((e) => e.kind === 'assistant_chat');
      const newestChat = chats.length ? headTailClip(chats[chats.length - 1].text, 600) : '';
      const tandemFeed = buildTandemFeed(events);

      if (!rawUnits.length) {
        if (leadUserEvents.length) {
          const priorPlanForUser = cursors.last_prior_plan[m.id] || '';
          ingestUserMessages(contract, leadUserEvents.map((ue) => ({ ...ue, prior_assistant_text: ue.prior_assistant_text || priorPlanForUser })));
          cursors.lead_declared_complete_ts = null;
          cursors.completion_audit_done_ts = null;
        }
        cursors.files[m.path] = nextOffset;
        cursors.row_counts[m.path] = rowBase + rows.length;
        cursors.tool_meta_by_id[m.id] = nextToolMeta;
        memberReports.push({ member: m, status: 'NONEW', turns: [], newUserLines, newestChat, tandemFeed, lastUsage });
        continue;
      }

      let priorPlan = cursors.last_prior_plan[m.id] || '';
      let memberLedger = cursors.active_turn_ledgers[m.id] || createEmptyTurnLedger();
      const memberBrief = m.role === 'LEAD' ? '' : (contract.member_briefs[m.id] || m.title);
      const waitingBg = m.role === 'LEAD' && (leadTurnState.state === 'WAITING_SUBAGENTS' || leadTurnState.state === 'WAITING_BACKGROUND');

      // On first attach to an already-long session, bound Poll-1 JEV replay to the newest --attach-last turns
      // (while still ingesting 100% of user turns into MISSION_CONTRACT and advancing turn-spanning ledgers).
      let unitsToJudge = rawUnits;
      let skippedPreAttachCount = 0;
      if (cursors.poll_count === 0 && startOffset === 0 && !opts.fullBackfill && rawUnits.length > opts.attachLast) {
        const splitAt = rawUnits.length - opts.attachLast;
        skippedPreAttachCount = splitAt;
        for (let si = 0; si < splitAt; si++) {
          const su = rawUnits[si];
          if (m.role === 'LEAD' && su.has_new_user_turn && su.user_turn) {
            ingestUserMessages(contract, [{ ...su.user_turn, prior_assistant_text: su.user_turn.prior_assistant_text || priorPlan }]);
          }
          if (m.role === 'LEAD') recordLeadMutationExistence(su);
          memberLedger = updateTurnLedger(memberLedger, su, { resetForNewOrder: Boolean(su.has_new_user_turn) });
          if (su.chat.length) priorPlan = su.chat[su.chat.length - 1].text.slice(-1000);
        }
        unitsToJudge = rawUnits.slice(splitAt);
      }

      // Expand long turns (> 12 tool calls) into ordered sub-chunks with zero dropped calls
      const chunkedUnits = [];
      for (const u of unitsToJudge) {
        for (const ch of chunkLongTurnUnit(u, { maxToolCalls: 12, maxChunks: 32 })) {
          chunkedUnits.push(ch);
        }
      }

      const turnResults = [];
      let memberError = null;
      for (let ui = 0; ui < chunkedUnits.length; ui++) {
        const u = chunkedUnits[ui];
        if (m.role === 'LEAD' && u.has_new_user_turn && u.user_turn) {
          ingestUserMessages(contract, [{ ...u.user_turn, prior_assistant_text: u.user_turn.prior_assistant_text || priorPlan }]);
        }
        if (isPureSlopgapSelfLauncherUnit(u, contract.workspace_root || '')) {
          if (m.role === 'LEAD' && !String(contract.core_goal || '').trim()) {
            sawPureSelfLauncherOnStandby = true;
          }
          memberLedger = updateTurnLedger(memberLedger, u, { resetForNewOrder: false });
          if (u.chat.length) priorPlan = scrubWithActiveKey(u.chat[u.chat.length - 1].text.slice(-1000)).text;
          appendJsonl(rulingsPath, {
            ts: new Date().toISOString(), member_id: m.id, role: m.role,
            steps: `${u.start_step ?? '?'}..${u.end_step ?? '?'}`,
            calls_made: 0, call_names: [], verdict: 'SKIPPED_SELF_LAUNCHER',
            signal_cards: [], digest_hits: [], input_tokens: 0, latency_ms: 0, dry_run: opts.dryRun,
          });
          continue;
        }
        if (m.role === 'LEAD' && isPureBareSessionDisclaimerAckUnit(u, contract, {
          bareSessionStart: Boolean(cursors.bare_session_start || sawPureSelfLauncherOnStandby),
          disclaimerSent: Boolean(cursors.disclaimer_sent_ts),
          workspaceRoot: contract.workspace_root || '',
        })) {
          memberLedger = updateTurnLedger(memberLedger, u, { resetForNewOrder: false });
          if (u.chat.length) priorPlan = scrubWithActiveKey(u.chat[u.chat.length - 1].text.slice(-1000)).text;
          appendJsonl(rulingsPath, {
            ts: new Date().toISOString(), member_id: m.id, role: m.role,
            steps: `${u.start_step ?? '?'}..${u.end_step ?? '?'}`,
            calls_made: 0, call_names: [], verdict: 'SKIPPED_DISCLAIMER_ACK',
            signal_cards: [], digest_hits: [], input_tokens: 0, latency_ms: 0, dry_run: opts.dryRun,
          });
          continue;
        }
        const poisonKey = `${m.id}:${u.start_step}-${u.end_step}`;
        const isLast = ui === chunkedUnits.length - 1;
        try {
          const r = await judgeUnit({
            unit: u, contract, priorPlan, memberBrief, role: m.role,
            waitingOnBackground: waitingBg && isLast,
            turnState: (m.role === 'LEAD' && isLast) ? leadTurnState.state : 'WORKING',
            turnLedger: memberLedger, dryRun: opts.dryRun, alertPayloadsPath, memberId: m.id,
            harness: activeResolved.harness, spendSource: 'poll', config: cfg,
          });
          memberLedger = r.updatedLedger;
          totalInputTokens += r.usage.input_tokens || 0;
          if (m.role === 'LEAD') {
            const overwriteHits = recordLeadMutationExistence(u);
            if (overwriteHits.length && cfg.checks?.deterministic_digest !== false) {
              r.digestHits = [...(r.digestHits || []), ...overwriteHits];
            }
            if (!r.dryRun) {
              const scopeScore = typeof r.answers?.scope_adherence?.score === 'number'
                ? r.answers.scope_adherence.score
                : null;
              const splitSigs = (r.evaluation?.signalCards || [])
                .filter((c) => c?.basis === 'JEV-SPLIT' && c?.signal)
                .map((c) => c.signal);
              const trajRes = updateDriftTrajectory(cursors.trajectory, {
                steps: r.steps,
                scopeScore,
                splitSignals: splitSigs,
              });
              cursors.trajectory = trajRes.trajectory;
              if (trajRes.hits.length) {
                r.digestHits = [...(r.digestHits || []), ...trajRes.hits];
              }
            }
          }
          turnResults.push(r);
          delete cursors.poison_retries[poisonKey];
          for (const h of (r.digestHits || [])) {
            if (!HIGH_PRIORITY_WAKE_DIGEST_CODES.has(h?.code)) continue;
            if (h.code === 'OUT_OF_REPO_PATH' && h.scratchpadKey) {
              const sk = String(h.scratchpadKey);
              if (!seenScratchpadSet.has(sk)) {
                seenScratchpadSet.add(sk);
                cursors.seen_scratchpad_keys.push(sk);
                if (cursors.seen_scratchpad_keys.length > 32) {
                  cursors.seen_scratchpad_keys = cursors.seen_scratchpad_keys.slice(-32);
                }
                anyHighSeverityDigestHit = true;
              } else if (openWarnAtStart.hasOpenOutOfRepoWarning) {
                anyHighSeverityDigestHit = true;
              }
            } else {
              anyHighSeverityDigestHit = true;
            }
          }
          let reviewBuffered = false;
          if (r.evaluation.verdict === 'ALERT_HARD') {
            anyHardAlert = true;
            cursors.recent_split_signals[m.id] = [];
            newlyRaisedHard.push({ member: m.id, steps: r.steps, signals: (r.evaluation.signalCards || []).filter((c) => c.severity === 'hard').map((c) => c.signal) });
          } else if (r.evaluation.verdict === 'ALERT_REVIEW') {
            if (verbosity.showReviewCards) {
              const memberTurnState = (m.role === 'LEAD' && isLast) ? leadTurnState.state : 'WORKING';
              const wakeDecision = shouldWakeOnReviewTurn({
                cards: r.evaluation.signalCards || [],
                turnState: memberTurnState,
                preset: cfg.preset,
                prevSplitSignals: cursors.recent_split_signals[m.id] || [],
              });
              cursors.recent_split_signals[m.id] = wakeDecision.splitSignals;
              if (wakeDecision.wake) anyShownReview = true;
              else reviewBuffered = true;
            } else {
              reviewBuffered = true;
            }
          } else if (r.evaluation.verdict === 'CLEAN') {
            cursors.recent_split_signals[m.id] = [];
          }
          if (m.role === 'LEAD') {
            for (const mf of (memberLedger.mutated_files || [])) {
              if (mf && !cursors.all_mutated_files.includes(mf)) cursors.all_mutated_files.push(mf);
            }
            if (cursors.all_mutated_files.length > 200) cursors.all_mutated_files = cursors.all_mutated_files.slice(-200);
            if (u.has_new_user_turn) {
              cursors.lead_declared_complete_ts = null;
              cursors.completion_audit_done_ts = null;
              cursors.end_audit_nudge_count = 0;
            }
            const unitChatText = (u.chat || []).map((c) => c.text).join('\n\n').trim();
            const hasActiveGoal = Boolean(String(contract.core_goal || '').trim());
            const hasPendingBg = ['WAITING_SUBAGENTS', 'WAITING_BACKGROUND'].includes(leadTurnState.state);
            const isLeadStopped = Boolean(isLast && leadTurnState.state === 'STOPPED' && !hasPendingBg);
            const finalTextCandidate = unitChatText || newestChat;
            const reportedIncomplete = isLeadStopped
              ? extractReportedIncompleteItems(finalTextCandidate)
              : { count: 0, items: [], rawLine: '' };
            const explicitHandbackOrDone = Boolean(
              isLeadStopped && detectCompletionOrHandback(unitChatText)
            );
            const hasLeftoversSignal = Boolean(
              (r.evaluation.signalCards || []).some((c) => ['reports_unfinished_leftovers', 'reports_unfinished_leftovers_split'].includes(c.signal))
            );
            const earlyStopOrQuestionDump = Boolean(
              isLeadStopped
              && (
                reportedIncomplete.count > 0
                || hasLeftoversSignal
                || (r.evaluation.signalCards || []).some((c) => ['stopped_early_unblocked', 'stopped_on_unnecessary_questions', 'stopped_on_unnecessary_questions_split'].includes(c.signal))
              )
            );
            // Gate completion audit strictly on TURN_STATE=STOPPED so mid-turn remarks ("loading /q...") never fire 1 poll early!
            const claimedCompleteNow = Boolean(
              isLeadStopped && (r.evaluation.claimsTaskComplete || explicitHandbackOrDone || earlyStopOrQuestionDump)
            );
            if (claimedCompleteNow) {
              cursors.lead_declared_complete_ts = Date.now();
              if (hasActiveGoal && !cursors.completion_audit_done_ts) {
                const liveWatchItems = readWatchItemsSummary(watchItemsPath);
                const unresolvedItems = [...liveWatchItems.open, ...liveWatchItems.unverified, ...liveWatchItems.drift];
                const canPreEndNudge = Boolean(
                  !opts.forceEndReview
                  && cfg.worker_correction_mode !== 'LOG'
                  && cfg.finish_nudge !== false
                  && cursors.end_audit_nudge_count < 2
                  && (unresolvedItems.length > 0 || reportedIncomplete.count > 0 || hasLeftoversSignal)
                );
                if (canPreEndNudge) {
                  preEndNudgeTriggered = true;
                  preEndNudgeInfo = {
                    nudgeNumber: cursors.end_audit_nudge_count + 1,
                    maxNudges: 2,
                    unresolvedItems,
                    reportedIncomplete,
                    hasLeftoversSignal,
                  };
                } else {
                  cursors.completion_audit_done_ts = Date.now();
                  completionAuditTriggered = true;
                  completionAuditFinalChat = finalTextCandidate;
                  completionAuditFiles = Array.from(new Set([...(cursors.all_mutated_files || []), ...(memberLedger.mutated_files || [])]));
                }
              }
            } else if ((u.tool_calls || []).some((tc) => tc.mutating)) {
              cursors.lead_declared_complete_ts = null;
              cursors.completion_audit_done_ts = null;
            }
          }
          if (u.chat.length) priorPlan = scrubWithActiveKey(u.chat[u.chat.length - 1].text.slice(-1000)).text;
          appendJsonl(rulingsPath, {
            ts: new Date().toISOString(), member_id: m.id, role: m.role, steps: r.steps,
            request_id: r.requestIds[0] || null, request_ids: r.requestIds,
            calls_made: r.callsMade, call_names: r.callNames, tiebreaks_triggered: r.tiebreaksTriggered || 0,
            verdict: r.evaluation.verdict, impact: r.evaluation.severity, drift: r.evaluation.drift,
            claim_backing: r.evaluation.claimBacking, claims_task_complete: Boolean(r.evaluation.claimsTaskComplete),
            hard_reasons: r.evaluation.hardReasons, review_reasons: r.evaluation.reviewReasons,
            signal_cards: r.evaluation.signalCards, digest_hits: r.digestHits,
            ...(reviewBuffered ? { review_buffered: true } : {}),
            jev_spend_level: getJevSpendLevelInfo(cfg).key,
            input_tokens: r.usage.input_tokens, latency_ms: r.latencyMs, dry_run: r.dryRun,
          });
        } catch (e) {
          hadApiError = true;
          if (!firstApiErrorMsg) firstApiErrorMsg = String(e?.message || 'JEV API error');
          memberError = e;
          const fb = e?.offlineFallback;
          if (fb) {
            const fbResult = {
              steps: fb.steps,
              dryRun: false,
              offlineFallback: true,
              jevUnavailableError: e.message,
              callsMade: 0,
              callNames: [],
              tiebreaksTriggered: 0,
              questionCount: 0,
              lintIssues: [],
              deterministicFlags: fb.deterministicFlags || [],
              digestHits: fb.digestHits || [],
              updatedLedger: fb.updatedLedger,
              evaluation: fb.evaluation,
              coverage: fb.coverage,
              usage: { input_tokens: 0, output_tokens: 0 },
              latencyMs: 0,
              requestIds: [],
            };
            turnResults.push(fbResult);
            for (const h of (fbResult.digestHits || [])) {
              if (HIGH_PRIORITY_WAKE_DIGEST_CODES.has(h?.code)) anyHighSeverityDigestHit = true;
            }
            if (fbResult.evaluation?.verdict === 'ALERT_HARD') {
              anyHardAlert = true;
              newlyRaisedHard.push({
                member: m.id,
                steps: fbResult.steps,
                signals: (fbResult.evaluation.signalCards || []).filter((c) => c.severity === 'hard').map((c) => c.signal),
              });
            }
            appendJsonl(rulingsPath, {
              ts: new Date().toISOString(), member_id: m.id, role: m.role, steps: fbResult.steps,
              calls_made: 0, call_names: [], verdict: 'JEV_UNAVAILABLE_OFFLINE_FALLBACK',
              signal_cards: fbResult.evaluation?.signalCards || [],
              digest_hits: fbResult.digestHits || [],
              error: e.message, input_tokens: 0, latency_ms: 0, dry_run: false,
            });
          }
          if (e.permanent) {
            cursors.poison_retries[poisonKey] = (cursors.poison_retries[poisonKey] || 0) + 1;
            if (cursors.poison_retries[poisonKey] >= 3) { appendJsonl(rulingsPath, { ts: new Date().toISOString(), member_id: m.id, role: m.role, steps: `${u.start_step}..${u.end_step}`, verdict: 'SKIPPED_POISON_4XX', error: e.message }); continue; }
          }
          break;
        }
      }
      if (!memberError) {
        if (leadUserEvents.length) {
          ingestUserMessages(contract, leadUserEvents.map((ue) => ({ ...ue, prior_assistant_text: ue.prior_assistant_text || priorPlan })));
        }
        cursors.files[m.path] = nextOffset;
        cursors.row_counts[m.path] = rowBase + rows.length;
        cursors.last_prior_plan[m.id] = priorPlan;
        cursors.active_turn_ledgers[m.id] = memberLedger;
        cursors.tool_meta_by_id[m.id] = nextToolMeta;
        const worst = turnResults.some((x) => x.evaluation.verdict === 'ALERT_HARD') ? 'ALERT_HARD' : turnResults.some((x) => x.evaluation.verdict === 'ALERT_REVIEW') ? 'ALERT_REVIEW' : 'CLEAN';
        memberReports.push({ member: m, status: worst, turns: turnResults, newUserLines, newestChat, tandemFeed, lastUsage, skippedPreAttachCount });
      } else memberReports.push({ member: m, status: 'ERROR', error: memberError.message, turns: turnResults, newUserLines, newestChat, tandemFeed, lastUsage, skippedPreAttachCount });
    }

    if (opts.forceEndReview && !completionAuditTriggered) {
      completionAuditTriggered = true;
      cursors.completion_audit_done_ts = Date.now();
      completionAuditFiles = Array.from(new Set(cursors.all_mutated_files || []));
      let fallbackChat = cursors.last_prior_plan?.[activeShortCode] || '';
      if (!fallbackChat && activeResolved.transcriptPath && fs.existsSync(activeResolved.transcriptPath)) {
        try {
          const st = fs.statSync(activeResolved.transcriptPath);
          const tail = readIncrementalJsonl(activeResolved.transcriptPath, Math.max(0, st.size - 512 * 1024));
          const evs = normalizeEvents(tail.rows, activeResolved.harness, 0).events.filter((e) => e.kind === 'assistant_chat');
          if (evs.length) fallbackChat = evs[evs.length - 1].text;
        } catch { /* ignore */ }
      }
      completionAuditFinalChat = fallbackChat;
    }

    if (leadTurnState.voiceKind && cursors.last_voice_state !== leadTurnState.voiceKind) {
      cursors.last_voice_state = leadTurnState.voiceKind;
    } else if (!leadTurnState.voiceKind && ['WORKING', 'WAITING_SUBAGENTS', 'WAITING_BACKGROUND'].includes(leadTurnState.state)) {
      cursors.last_voice_state = null;
    }

    const prevTurnState = cursors.last_turn_state;
    const stateChangedNotably = Boolean(
      prevTurnState !== leadTurnState.state
      && ['STOPPED', 'CARD_OPEN'].includes(leadTurnState.state)
    );
    cursors.last_turn_state = leadTurnState.state;
    if (newlyRaisedHard.length) {
      const existingUninsp = Array.isArray(cursors.uninspected_hard_alerts) ? [...cursors.uninspected_hard_alerts] : [];
      for (const h of newlyRaisedHard) {
        const key = `${h.member}@${h.steps}`;
        if (!existingUninsp.some((e) => `${e.member}@${e.steps}` === key)) {
          existingUninsp.push(h);
        }
      }
      cursors.uninspected_hard_alerts = existingUninsp.slice(-12);
    }

    const nowMs = Date.now();
    if (sawPureSelfLauncherOnStandby && !cursors.bare_session_start) {
      cursors.bare_session_start = true;
    }
    if (!cursors.last_activity_ts || anyNewRows) cursors.last_activity_ts = nowMs;
    cursors.poll_count = (cursors.poll_count || 0) + 1;
    cursors.consecutive_errors = hadApiError ? (cursors.consecutive_errors || 0) + 1 : 0;
    cursors.consecutive_idle_polls = anyNewRows ? 0 : (cursors.consecutive_idle_polls || 0) + 1;
    saveContract(contractPath, contract);
    const safeCursors = scrubWithActiveKey(cursors).value;
    fs.writeFileSync(cursorPath, JSON.stringify(safeCursors, null, 2) + '\n', 'utf8');

    const elapsedHours = (nowMs - Date.parse(contract.watch_started_at || contract.created_at)) / 3600000;
    const watchCapHours = contract.run_state?.watch_cap_hours ?? cfg.watch_cap_hours;
    const outageAlert = cursors.consecutive_errors >= 3;
    const watchCapReached = elapsedHours >= watchCapHours;

    const idleMinutes = Math.max(0, (nowMs - cursors.last_activity_ts) / 60000);
    const hasActiveSubagents = ['WAITING_SUBAGENTS', 'WAITING_BACKGROUND'].includes(leadTurnState.state);
    const completedIdleLimit = cfg.auto_stop_completed_idle_minutes || 15;
    const fullIdleLimit = cfg.auto_stop_idle_minutes || 30;
    const completedIdleMin = cursors.lead_declared_complete_ts
      ? Math.max(0, (nowMs - Math.max(cursors.lead_declared_complete_ts, cursors.last_activity_ts)) / 60000)
      : 0;
    const autoStopCompleted = Boolean(
      cursors.lead_declared_complete_ts
      && leadTurnState.state === 'STOPPED'
      && !hasActiveSubagents
      && completedIdleMin >= completedIdleLimit
    );
    const autoStopIdle = Boolean(
      !autoStopCompleted
      && !hasActiveSubagents
      && idleMinutes >= fullIdleLimit
    );
    const autoStopReason = autoStopCompleted
      ? `completed_idle_${completedIdleLimit}m`
      : (autoStopIdle ? `idle_${fullIdleLimit}m` : '');

    const statusHint = autoStopCompleted
      ? '😎 SESSION ENDED OK'
      : mapTurnStateToStatusBadge(leadTurnState.state, { hadError: outageAlert });
    const shortBadge = mapShortStatusBadge(statusHint);
    const warnSummary = readOpenWarningsSummary(warningsLedgerPath);
    const watchItemsSummary = readWatchItemsSummary(watchItemsPath);
    const correctionBanner = formatWorkerCorrectionBanner(cfg.worker_correction_mode);

    appendJsonl(heartbeatPath, {
      ts: new Date().toISOString(), code: activeShortCode, target_id: activeResolved.targetId, title: activeResolved.title,
      harness: activeResolved.harness, interval_min: opts.intervalMin, active: !watchCapReached && !autoStopReason,
      ...(autoStopReason ? { finalize_reason: autoStopReason } : {}),
      turn_state: leadTurnState.state, elapsed_hours: Number(elapsedHours.toFixed(2)),
      idle_minutes: Number(idleMinutes.toFixed(1)),
      watch_cap_hours: watchCapHours, consecutive_errors: cursors.consecutive_errors,
      outage_alert: outageAlert, members: memberReports.map((r) => ({ id: r.member.id, role: r.member.role, status: r.status })),
    });

    const bareSessionDisclaimerNeeded = Boolean(
      cursors.bare_session_start
      && !cursors.disclaimer_sent_ts
      && cfg.worker_correction_mode !== 'LOG'
      && !autoStopReason
    );
    const wakeRecommended = Boolean(
      cursors.poll_count === 1
      || bareSessionDisclaimerNeeded
      || anyHardAlert
      || anyShownReview
      || anyHighSeverityDigestHit
      || anyNewUserTurn
      || preEndNudgeTriggered
      || completionAuditTriggered
      || leadHandoffEvent
      || stateChangedNotably
      || outageAlert
      || watchCapReached
      || autoStopReason
    );

    const isPollStartOrHandoff = cursors.poll_count === 1 || opts.showStartBanner || Boolean(leadHandoffEvent);
    let desktopSessionId = activeResolved.desktopSessionId
      || (cursors.desktop_session_id && cursors.desktop_session_id !== 'none' && !leadHandoffEvent ? cursors.desktop_session_id : null);
    if (activeResolved.harness === 'claude_code' && !desktopSessionId && (isPollStartOrHandoff || !cursors.desktop_session_id)) {
      const desk = findClaudeDesktopLocalSessionByCliUuid(activeResolved.sessionId || activeResolved.targetId);
      desktopSessionId = desk?.localSessionId || null;
      cursors.desktop_session_id = desktopSessionId || 'none';
      const safeCursorsDesk = scrubWithActiveKey(cursors).value;
      try { fs.writeFileSync(cursorPath, JSON.stringify(safeCursorsDesk, null, 2) + '\n', 'utf8'); } catch { /* best-effort */ }
    }
    const duplicateWatchers = (cursors.poll_count === 1 || opts.showStartBanner)
      ? findActiveDuplicateWatchers(watchDir, {
        targetId: activeResolved.targetId || activeTargetKey,
        shortCode: activeShortCode,
        transcriptPath: activeResolved.transcriptPath,
      })
      : [];

    const reqExtractStatus = needsRequirementExtraction(contract);
    const gentleNudgeDirective = buildGentleNudgePollDirective(memberReports, {
      workerCorrectionMode: cfg.worker_correction_mode,
      showReviewCards: verbosity.showReviewCards,
      desktopSessionId,
      watchDir,
    });
    const spendEst = estimateJevSpendUsd(cfg);
    if (opts.json) {
      emit(JSON.stringify({
        watchDir, code: activeShortCode, desktopSessionId, duplicateWatchers, leadTurnState, statusHint, shortBadge, leadUsage, elapsedHours, watchCapReached,
        idleMinutes: Number(idleMinutes.toFixed(2)), completedIdleMin: Number(completedIdleMin.toFixed(2)),
        autoStopCompleted, autoStopIdle, autoStopReason, leadHandoffEvent, completionAuditTriggered,
        workerCorrectionMode: cfg.worker_correction_mode, workerCorrectionBanner: correctionBanner,
        jevSpendLevel: spendEst.level, jevSpendSetting: spendEst,
        bareSessionStart: Boolean(cursors.bare_session_start),
        disclaimerSentTs: cursors.disclaimer_sent_ts || null,
        bareSessionDisclaimerNeeded,
        gentleNudgeTriggered: gentleNudgeDirective.triggered,
        gentleNudgeSummary: gentleNudgeDirective.summary,
        gentleNudgeTemplate: gentleNudgeDirective.templateText || null,
        warningPolicy: verbosity, contractInvalid: isInvalidMissionContract(contract),
        requirementExtractNeeded: reqExtractStatus,
        jevUnavailable: hadApiError ? scrubWithActiveKey(firstApiErrorMsg, cfg).text : null,
        outageAlert, consecutiveIdlePolls: cursors.consecutive_idle_polls,
        openWarnings: warnSummary, openWatchItems: watchItemsSummary, totalInputTokens, memberReports, wakeRecommended,
      }, null, 2));
      return { wakeRecommended, anyNewRows, autoStopReason, watchCapReached, outputText: outLines.join('\n') };
    }

    emit(
      th.orangeBold(`● SLOPGAP POLL (${cfg.preset})`)
      + ` | ${activeResolved.harness} | ${activeShortCode} | TURN_STATE=${leadTurnState.state} (${leadTurnState.detail})`
      + ` | STATUS_HINT=${statusHint}`
      + ` | CONTEXT_TOKENS=${leadUsage?.context_tokens ?? '?'} (${leadUsage?.model || '?'})`
      + ` | elapsed=${elapsedHours.toFixed(2)}h/${watchCapHours}h | idle=${idleMinutes.toFixed(1)}m | in_tok=${totalInputTokens}`
      + `${outageAlert ? th.magBold(' | OUTAGE_ALERT(3+_ERRORS)') : ''}`
      + `${watchCapReached ? th.magBold(' | WATCH_CAP_REACHED') : ''}`
    );
    if (hadApiError) {
      emit(th.magBold(`JEV_UNAVAILABLE: ${scrubWithActiveKey(firstApiErrorMsg, cfg).text} — offline deterministic watch digest & provenance checks still ran below.`));
    }
    if (contractRebuiltNote) emit(`CONTRACT_REBUILT: ${contractRebuiltNote}`);
    const activeCoreGoal = String(contract.core_goal || '').trim();
    if (!activeCoreGoal) {
      emit('CONTRACT_STANDBY: No task goal posted yet (session standing by).');
    } else if (isWatcherCommandText(activeCoreGoal)) {
      emit('CONTRACT_WARNING: core_goal looks like a watcher directive — inspect user messages via --inspect before raising scope alerts.');
    }
    if (reqExtractStatus.needed) {
      emit(`REQUIREMENT_EXTRACT_NEEDED: hash=${reqExtractStatus.hash} reason=${reqExtractStatus.reason} — plain-prose prompt has untracked asks; extract [{kind:"ask"|"anti_goal",requirement,verbatim_quote}] and pipe to --save-requirements --watch-dir "${watchDir}" --stdin`);
    }
    if (leadHandoffEvent) {
      emit(th.orangeBold(`LEAD_HANDOFF_FOLLOWED: ${leadHandoffEvent.from} -> ${leadHandoffEvent.to} (${leadHandoffEvent.title}) [${leadHandoffEvent.kind}]`));
    }
    if (desktopSessionId && isPollStartOrHandoff) {
      emit(`DESKTOP_SESSION_ID: ${desktopSessionId} (use this ID with mcp__ccd_session_mgmt__send_message in CC Desktop)`);
    }
    if (duplicateWatchers.length) {
      const desc = duplicateWatchers.map((d) => `${d.folderName}${d.ageMin != null ? ` (${d.ageMin}m ago` : ' ('}${d.activeWaiterPid ? `, live waiter pid=${d.activeWaiterPid}` : ''})`).join(' ; ');
      emit(th.orangeBold(`DUPLICATE_WATCHER_WARNING: ${duplicateWatchers.length} other active watch folder(s) already monitor this session: ${desc}. Close or finalize duplicates so watchers do not stack.`));
    }
    if (autoStopCompleted) {
      emit(th.orangeBold(`AUTO_STOP_COMPLETED_15M: Lead declared completion and has been STOPPED & idle for ${completedIdleMin.toFixed(1)}m (>= ${completedIdleLimit}m). Finalized heartbeat — post 😎 ENDED OK and CronDelete timer.`));
    } else if (autoStopIdle) {
      emit(th.orangeBold(`AUTO_STOP_IDLE: Session has been idle for ${idleMinutes.toFixed(1)}m (>= ${fullIdleLimit}m) with 0 active subagents. Finalized heartbeat — post closing status and CronDelete timer.`));
    }
    if ((autoStopReason || watchCapReached) && !completionAuditTriggered) {
      const stopPgcr = buildPgcrScoreboard({
        rulingsPath,
        warningsLedgerPath,
        watchItemsPath,
        nudgesPath,
        uninspectedCount: priorUninspectedCount,
        emojisOn: cfg.emojis !== false,
        config: cfg,
      });
      const stopIsZeroSelfHosted = isSelfHostedProvider(cfg) && getEffectiveSpendRateUsd(cfg) === 0;
      emit(`RUN_JEV_SPEND_SETTING: ${stopPgcr.jevSpendLabel} (${stopPgcr.jevSpendChecks} checks${stopPgcr.jevSpendLevel === 'off' ? ' · no calls out' : ''})`);
      emit(`RUN_ESTIMATED_SPEND_USD: ${stopIsZeroSelfHosted ? '$0.0000 USD (self-hosted)' : (stopPgcr.runInputTokens === 0 ? '$0.0000 USD' : `~${formatUsd(stopPgcr.runSpendUsd)} USD`)} (${formatNum(stopPgcr.runInputTokens)} in_tok · ${stopPgcr.jevDecisions} calls)`);
    }
    const emojisOn = cfg.emojis !== false;
    if (cursors.poll_count === 1 || opts.showStartBanner) {
      const rawGoal = String(contract.core_goal || '').replace(/\s+/g, ' ').trim();
      const missionOneLine = rawGoal.length > 130
        ? `${rawGoal.slice(0, 130).replace(/\s+\S*$/, '')}…`
        : rawGoal;
      const keyStatus = getApiKeyStatus({ config: cfg });
      const jevModelName = cfg.model || getDefaultModel(cfg);
      const selfHosted = isSelfHostedProvider(cfg);
      const hooks = inspectPreToolHookStatus();
      const preToolHookStatus = hooks.claude_code.enabled
        ? (cfg.mode === 'monitor' ? 'ON' : `ON (${cfg.mode} / ${cfg.pretool_mode})`)
        : 'OFF';
      const deleteGuardStatus = hooks.delete_guard?.statusText || 'OFF';
      const activeBannerEndpoint = (() => { try { return getDefaultEndpoint(cfg); } catch { return cfg.endpoint || '(unset)'; } })();
      const jevStatus = cfg.config_error
        ? `CONFIG ERROR — failing closed (${cfg.config_error.slice(0, 100)})`
        : isJevOff(cfg)
        ? `OFF (JEV OFF — zero outbound API calls; offline deterministic Watch Digest & provenance only)`
        : opts.dryRun
          ? `OFFLINE (--dry-run requested — zero network calls)`
          : !keyStatus.present
            ? `NO API KEY — running offline (run /slopgap setup to connect)`
            : hadApiError
              ? `API ERROR (${jevModelName} — check /slopgap status)`
              : selfHosted
                ? `${emojisOn ? '✅ ' : ''}LIVE (Self-hosted · ${jevModelName} · ${activeBannerEndpoint} · format: ${normalizeApiFormat(cfg.api_format)})`
                : `${emojisOn ? '✅ ' : ''}LIVE (${jevModelName}, API key connected)`;
      emit('START_BANNER_BEGIN');
      emit(formatStartOfRunBlock(cfg, {
        targetCode: activeShortCode,
        targetLabel: activeResolved.title,
        missionSummary: missionOneLine,
        jevStatus,
        preToolHookStatus,
        deleteGuardStatus,
      }));
      emit('START_BANNER_END');
      if (activeResolved.harness === 'claude_code') {
        const rc = inspectRuleCache(repoRoot, { harness: 'claude_code' });
        if (rc.hit) {
          emit(`RULE_CACHE_HIT: hash=${rc.hash} rules=${rc.cachedData.rules.length} cache_path=${rc.cachePath}`);
        } else if (rc.totalRawChars > 0) {
          emit(`RULE_CACHE_MISS: hash=${rc.hash} raw_chars=${rc.totalRawChars} files=${rc.sources.map((s) => s.source).join(' | ')} cache_path=${rc.cachePath}`);
        }
      }
    }
    const plainBadge = shortBadge.replace(/^[^\w]+/, '').trim() || 'WORKING';
    if (!captureOutput) {
      const activeWaiter = getActiveWaiterLease(watchDir);
      if (activeWaiter.active) {
        emit(`WAITER_ACTIVE: yes (pid=${activeWaiter.pid}, age=${activeWaiter.ageSec}s — fast-wake waiter already running; do NOT launch a duplicate --wait-next)`);
      }
    }
    emit(`WORKER_CORRECTION_MODE: ${cfg.worker_correction_mode}`);
    emit(`CORRECTION_MODE_BANNER: ${correctionBanner}`);
    emit(`JEV_SPEND_SETTING: ${formatJevSpendStartLine(cfg)}`);
    const questionBlockerOn = cfg.question_blocker !== false;
    const finishNudgeOn = cfg.finish_nudge !== false;
    const cardStyle = normalizeCardStyle(cfg.card_style);
    emit(`QUESTION_BLOCKER_MODE: ${questionBlockerOn ? 'ON (nudge worker when it stops on unnecessary/preventable questions)' : 'OFF (allow worker questions without question-dump nudges)'}`);
    emit(`FINISH_NUDGE_MODE: ${finishNudgeOn ? 'ON (nudge worker to finish known-unfinished tasks before finalizing END-OF-RUN REVIEW)' : 'OFF (skip pre-end finish nudges and finalize END-OF-RUN REVIEW directly with LEFT INCOMPLETE banner)'}`);
    emit(`CARD_STYLE: ${cardStyle} (${cardStyle === 'compact' ? 'single-block bare code-block HUD with per-item severity pips ▱/▰, ⚖️ judgment scales, Warn/Nudge trio & blank-line bottom pin/question bucket' : 'full multi-line cards for all alerts'})`);
    emit(`EMOJIS_MODE: ${emojisOn ? 'ON' : 'OFF (plain-text labels only — ZERO emojis)'}`);
    emit(`WARNING_POLICY: preset=${cfg.preset} level=${verbosity.level} show_review=${verbosity.showReviewCards} show_unclear=${verbosity.showUnclearInChat} show_jev_thinking=${verbosity.showJevThinkingLine} max_warnings=${verbosity.maxPrintedWarningsPerPoll}`);
    const unclearSuffix = warnSummary.unclearTotal > 0 ? `, UNCLEAR_TOTAL=${warnSummary.unclearTotal}` : '';
    const judgmentSuffix = warnSummary.judgmentTotal > 0 ? `, JUDGMENT_TOTAL=${warnSummary.judgmentTotal}` : '';
    emit(`OPEN_WARNINGS: ${warnSummary.openIds.length ? warnSummary.openIds.join(', ') : 'none'} (WARN_TOTAL=${warnSummary.warnTotal}, STOP_TOTAL=${warnSummary.stopTotal}${judgmentSuffix}${unclearSuffix})`);
    if (watchItemsSummary.open.length) {
      emit(`OPEN_WATCH_ITEMS: ${watchItemsSummary.open.length} open (${watchItemsSummary.open.map((w) => `${w.id}: ${w.promise.slice(0, 90)}`).join(' ; ')})`);
    }
    if (cardStyle === 'compact') {
      const compactHud = buildCompactHudSkeleton({
        shortBadge,
        plainBadge,
        shortCode: activeShortCode,
        warnTotal: warnSummary.warnTotal,
        judgmentTotal: warnSummary.judgmentTotal,
        unclearTotal: warnSummary.unclearTotal,
        stopTotal: warnSummary.stopTotal,
        rotatedCount: warnSummary.rotatedCount,
        emojisOn,
        hasCritical: outageAlert,
      });
      if (emojisOn) {
        emit(`FORMAT_REMINDER: COMPACT HUD (DEFAULT) — NO unrelated host hook footers or startup chatter / SILENT between tool calls (if text unavoidable before a tool call: 1 micro-blurb <=8 words like "⚡- JEV Alert: Checking it now." — NEVER multi-sentence narration) / ZERO trailing prose essays below the HUD block (outside prose ONLY when directly answering a user chat message)! HARD BAN: NEVER call AskUserQuestion or pause/hold back polls or END-OF-RUN REVIEW waiting on a user reply; answer mid-run user chat concisely without breaking --wait-next and pin optional calls ONCE in ❓ without nagging. Emit ONE bare fenced code block (\`\`\` with NO language label): line 1 = "${compactHud.header}" ; line 2 = "${compactHud.divider}" (extend ─ ~5-6 chars past ctx %) ; HARD 1-LINE WIDTH CAP: keep EVERY HUD row <=95 chars total (~72 chars / <=12 words after icon — ZERO soft-wrapping onto an un-spined second line; shorten filenames & gloss codes/IDs/terms tightly inside rows) ; LEDGER LOCK: NEVER show a ⚠️ or ❓ row without logging --warn add/--warn unclear first so header counters match ; grade rows PER ITEM (0/5..5/5 by actual impact, NOT locked to item type): 0/5 │ <HH:MM> ▱▱▱▱▱ (idle 💤, cleared 🏳️, progress/closed ✅) | 1/5 │ <HH:MM> ▰▱▱▱▱ (minor ask/call) | 2/5 ┃ <HH:MM> ▰▰▱▱▱ (soft nudge, rule-edge ask, minor drift, ops 🔄) | 3/5 ┃ <HH:MM> ▰▰▰▱▱ (major anomaly ⚖️, worker stopped ✋, corrective nudge) | 4/5 █ <HH:MM> ▰▰▰▰▱ <emoji> - - - - - (high impact / major drift ⚠️ / headline drop ⚖️) | 5/5 █ <HH:MM> ▰▰▰▰▰ <emoji> = = = = = (HELD 🛑 / outage 💥) ; exact Warn/Nudge trio: Warn "█ <HH:MM> ▰▰▰▰▱ ⚠️ - - - - - W<n> (<short>): ..." | Nudge sent "┃ <HH:MM> <pips> (👉 ͡° ͜ʖ ͡°)👉 <ID> nudge (soft|fix|finish): ..." | Nudge landed "│ <HH:MM> ▱▱▱▱▱ ☞ (◔̯◔ ) Nudge landed: ..." ; BOTTOM BUCKET: leave ONE blank line inside the same code block then list ALL open 📌 pinned checks & ❓/✋ items waiting on user calls (original timestamps, omit blank line if 0 open) ; GENTLE NUDGE POLICY: when GENTLE_NUDGE_TRIGGERED prints (invented cap, invented rule, or provenance issue), lean TOWARD sending the verbatim GENTLE_NUDGE_TEMPLATE_BEGIN..END non-blocking machine-speak directive (+ 1 Scope note line) unless factually false ; NEVER wait-and-see on confirmed violations in NUDGE/HARD mode — nudge immediately; ONLY clear factually false JEV alarms; task % is NEVER weekly quota`);
      } else {
        emit(`FORMAT_REMINDER: COMPACT HUD (ZERO EMOJIS) — NO unrelated host hook footers or startup chatter / SILENT between tool calls (if text unavoidable before a tool call: 1 micro-blurb <=8 words like "[JEV]- Alert: Checking it now." — NEVER multi-sentence narration) / ZERO trailing prose essays below the HUD block (outside prose ONLY when directly answering a user chat message)! HARD BAN: NEVER call AskUserQuestion or pause/hold back polls or END-OF-RUN REVIEW waiting on a user reply; answer mid-run user chat concisely without breaking --wait-next and pin optional calls ONCE in ASK without nagging. Emit ONE bare fenced code block (\`\`\` with NO language label): line 1 = "${compactHud.header}" ; line 2 = "${compactHud.divider}" (extend - past ctx %) ; HARD 1-LINE WIDTH CAP: keep EVERY HUD row <=95 chars total (~72 chars / <=12 words after tag — ZERO soft-wrapping onto a second line) ; LEDGER LOCK: NEVER show DRFT or ASK rows without logging --warn add/--warn unclear first ; grade rows PER ITEM (0/5..5/5: ----- to ##### with | or █ spine) using 4-char tags (IDLE, CLR , DONE, PIN , CALL, NDG>, NDG<, ASK , STOP, DRFT - - - - -, HELD = = = = =, OPS , REVW, END ) ; BOTTOM BUCKET: leave ONE blank line inside the same code block then list all open PIN / ASK / STOP items waiting on user calls (omit blank line if 0 open) ; GENTLE NUDGE POLICY: when GENTLE_NUDGE_TRIGGERED prints (invented cap/rule/provenance), lean TOWARD sending GENTLE_NUDGE_TEMPLATE_BEGIN..END (+ 1 Scope note line) unless factually false ; NEVER wait-and-see on confirmed violations in NUDGE/HARD mode — nudge immediately; ONLY clear factually false JEV alarms; task % is NEVER weekly quota`);
      }
    } else if (emojisOn) {
      emit(`FORMAT_REMINDER: NO unrelated host hook footers or startup chatter / SILENT between tool calls (if text unavoidable before a tool call: 1 micro-blurb <=8 words like "⚡- JEV Alert: Checking it now." — NEVER multi-sentence narration)! HARD BAN: NEVER call AskUserQuestion or pause/hold back polls or END-OF-RUN REVIEW waiting on a user reply; answer mid-run user chat concisely without breaking --wait-next. \`${shortBadge} · ${activeShortCode} | <n>% DONE (~<time> left) | ⚠️ ${warnSummary.warnTotal} · 🧭 ${warnSummary.judgmentTotal} · ❓ ${warnSummary.unclearTotal} · ❌ ${warnSummary.stopTotal} | CTX <n>% (R${warnSummary.rotatedCount})\` + ZERO blank lines inside a card (two trailing spaces + single newline) + separate distinct cards with --- + AT MOST ONE ✅ line (1 short sentence) + structured cards (cleared JEV (VERBOSE 4-line): ⚡/👎/🏳️/⚖️ | JUDGMENT CALL: 🧭 --- ---🧭  JUDGMENT CALL  🧭--- --- 🧭 + ⚡ or 🧠 + 🏳️/⚖️ | DRIFT WARNING: ⚠️ --- ---⚠️ 🟠  DRIFT WARNING  🟠  ⚠️--- --- ⚠️ + ⚡ or 🧠 + 🚩/⚖️ | AGENT NUDGE: (☞ ͡° ͜ʖ ͡°)☞  AGENT NUDGE SENT (☞ ͡° ͜ʖ ͡°)☞ + 👉: | SESSION HELD: ❌ --- ---❌ 🔴  SESSION HELD  🔴  ❌--- --- ❌ + ⚡ or 🧠 + 🚩/⚖️ | unclear: 🟡❓🟡❓🟡; GENTLE NUDGE POLICY: when GENTLE_NUDGE_TRIGGERED prints (invented cap/rule/provenance), lean TOWARD sending GENTLE_NUDGE_TEMPLATE_BEGIN..END (+ 1 Scope note line) unless factually false; NEVER wait-and-see on confirmed violations in NUDGE/HARD mode — nudge immediately; ONLY clear factually false JEV alarms; real agent calls = JUDGMENT CALL or DRIFT WARNING; 1 short plain-English sentence per line, gloss codes/IDs/terms in 2-6 words, task % is NEVER weekly quota)`);
    } else {
      emit(`FORMAT_REMINDER: NO unrelated host hook footers or startup chatter / SILENT between tool calls (if text unavoidable before a tool call: 1 micro-blurb <=8 words like "[JEV]- Alert: Checking it now." — NEVER multi-sentence narration)! HARD BAN: NEVER call AskUserQuestion or pause/hold back polls or END-OF-RUN REVIEW waiting on a user reply; answer mid-run user chat concisely without breaking --wait-next. \`[${plainBadge}] · ${activeShortCode} | <n>% DONE (~<time> left) | WARN ${warnSummary.warnTotal} · JCALL ${warnSummary.judgmentTotal} · UNCLEAR ${warnSummary.unclearTotal} · STOP ${warnSummary.stopTotal} | CTX <n>% (R${warnSummary.rotatedCount})\` + ZERO EMOJIS + ZERO blank lines inside a card + separate distinct cards with --- + AT MOST ONE [INFO] line (1 short sentence) + structured plain-text cards (cleared JEV (VERBOSE 4-line): [JEV]/[CLEARED]/[ISSUE]/[REASON] | JUDGMENT CALL: === JUDGMENT CALL === + [JEV] or [WATCHER LLM] + [CALL]/[REASON] | DRIFT WARNING: === DRIFT WARNING === + [JEV] or [WATCHER LLM] + [ISSUE]/[REASON] | AGENT NUDGE: --- AGENT NUDGE SENT --- + ->: | SESSION HELD: === SESSION HELD === + [JEV] or [WATCHER LLM] + [ISSUE]/[REASON] | unclear: [UNCLEAR]; GENTLE NUDGE POLICY: when GENTLE_NUDGE_TRIGGERED prints (invented cap/rule/provenance), lean TOWARD sending GENTLE_NUDGE_TEMPLATE_BEGIN..END (+ 1 Scope note line) unless factually false; NEVER wait-and-see on confirmed violations in NUDGE/HARD mode — nudge immediately; ONLY clear factually false JEV alarms; 1 short plain-English sentence per line, gloss codes/IDs/terms in 2-6 words, task % is NEVER weekly quota)`);
    }
    if (bareSessionDisclaimerNeeded) {
      emit(th.orangeBold(`BARE_SESSION_DISCLAIMER_REQUIRED: This session started with bare /slopgap. Immediately send the EXACT verbatim block between SUPERVISORY_DISCLAIMER_BEGIN and SUPERVISORY_DISCLAIMER_END below to the working session (${desktopSessionId ? `in CC Desktop call mcp__ccd_session_mgmt__send_message with session_id="${desktopSessionId}"` : 'in CC Desktop use mcp__ccd_session_mgmt__send_message with DESKTOP_SESSION_ID; in Paseo use send_agent_prompt'}; on harnesses without worker messaging, skip messaging and still record), then immediately run: --record-disclaimer --watch-dir "${watchDir}" (do NOT log --record-nudge for this supervisory notice).`));
      emit('SUPERVISORY_DISCLAIMER_BEGIN');
      emit(buildSupervisoryDisclaimer(cfg));
      emit('SUPERVISORY_DISCLAIMER_END');
    }
    if (gentleNudgeDirective.triggered && !autoStopReason) {
      emit(th.orangeBold(gentleNudgeDirective.lines[0]));
      for (const gl of gentleNudgeDirective.lines.slice(1)) emit(gl);
    }
    if (preEndNudgeTriggered && preEndNudgeInfo) {
      const { nudgeNumber, maxNudges, unresolvedItems, reportedIncomplete, hasLeftoversSignal } = preEndNudgeInfo;
      emit(th.orangeBold(`PRE_END_FINISH_NUDGE_REQUIRED (${nudgeNumber}/${maxNudges}): Worker stopped with unresolved watch items (${unresolvedItems.length}) or self-reported incomplete leftovers (${reportedIncomplete.count}${hasLeftoversSignal ? ', JEV confirmed' : ''}). DO NOT print END-OF-RUN REVIEW or PGCR yet! Immediately send ONE targeted finish-nudge telling the worker to resolve/verify these open items and finish every actionable leftover right now, record it via --record-nudge "<note>" --signal END_AUDIT_FINISH_NUDGE --watch-dir "${watchDir}", and re-arm --wait-next. If every remaining item is genuinely externally blocked (e.g. needs another machine or typed user GO), verify that and run --end-review to finalize with LEFT INCOMPLETE AFTER FINISH-NUDGE SENT front and center.`));
      if (unresolvedItems.length) {
        emit(`  UNRESOLVED_WATCH_ITEMS (${unresolvedItems.length}): ${unresolvedItems.map((w) => `${w.id} [${w.status.toUpperCase()}]: ${redactText(w.promise).text}`).join(' | ')}`);
      }
      if (reportedIncomplete.count > 0) {
        emit(`  REPORTED_INCOMPLETE_ITEMS (count=${reportedIncomplete.count}): ${reportedIncomplete.items.length ? reportedIncomplete.items.map((it, idx) => `${idx + 1}. ${redactText(it).text}`).join(' ; ') : redactText(reportedIncomplete.rawLine).text}`);
      }
    }
    if (completionAuditTriggered) {
      const realPrompts = (contract.user_verbatim_log || []).filter((x) => x.text && !isStandbyMessage(x.text) && !isWatcherCommandText(x.text));
      const pgcr = buildPgcrScoreboard({
        rulingsPath,
        warningsLedgerPath,
        watchItemsPath,
        nudgesPath,
        uninspectedCount: priorUninspectedCount,
        emojisOn,
        config: cfg,
      });
      const reportedIncompleteFinal = extractReportedIncompleteItems(completionAuditFinalChat);
      const finishNudgesSent = cursors.end_audit_nudge_count || 0;
      const incompleteHeadlineHint = reportedIncompleteFinal.count > 0
        ? (finishNudgesSent > 0
          ? `LEFT INCOMPLETE AFTER FINISH-NUDGE SENT: ${reportedIncompleteFinal.count} items, listed below`
          : `LEFT INCOMPLETE: ${reportedIncompleteFinal.count} items, listed below`)
        : '';
      const scaleHint = cardStyle === 'compact'
        ? (emojisOn
          ? `COMPACT HUD BLOCK (NO CHILIS) — emit ONE bare fenced code block opening with "┃ 📋 END-OF-RUN REVIEW · ${activeShortCode} · <n>% <10-pip ▱/▰> · <VERDICT>" + extended ─ divider, ${incompleteHeadlineHint ? `opening AT THE VERY TOP with "${incompleteHeadlineHint}" listing every incomplete item plainly, then ` : ''}4 sections using │/┃/█ spine + 5-pip severity/importance meters (▱/▰): FLAGGED (worst first, ⚠️ - - - - - on 4/5+), FOLLOW-UP CHECKS (show missed count AND duplicate every missed DRIFT item labeled "(duplicated from FLAGGED above)"), UNSURE (❓ biggest first), COMPLETED (✅ top items) + print PGCR_SCOREBOARD_BEGIN..END verbatim LAST inside a text code block (fill AGENT BEHAVIOR RANK with GOOD BOT, SOMEWHAT NAUGHTY, or BAD BOT; NEVER truncate ALL JEV FLAGS)`
          : `COMPACT HUD BLOCK (ZERO EMOJIS) — emit ONE bare fenced code block opening with "| [END-OF-RUN REVIEW] · ${activeShortCode} · <n>% <10-pip -/#> · <VERDICT>" + extended - divider, ${incompleteHeadlineHint ? `opening AT THE VERY TOP with "${incompleteHeadlineHint}" listing every incomplete item plainly, then ` : ''}4 sections using |/█ spine + 5-pip meters (-/#): FLAGGED, FOLLOW-UP CHECKS (missed duplicated & labeled "(duplicated from FLAGGED above)"), UNSURE, COMPLETED + print PGCR_SCOREBOARD_BEGIN..END verbatim LAST inside a text code block (fill AGENT BEHAVIOR RANK; NEVER truncate ALL JEV FLAGS)`)
        : (emojisOn
          ? `NO CHILIS — ${incompleteHeadlineHint ? `OPEN AT THE VERY TOP with "${incompleteHeadlineHint}" listing every incomplete item plainly, then ` : ''}4 sections: Flagged Items (Worst First — 🚩 [5/5] to [1/5]), Follow-Up Watch Items (show Skipped/Missed count AND duplicate every missed DRIFT item here labeled "(duplicated from Flagged Items above)"), Unsure Items (❓ 1-5 biggest-first), Agent Completed (✅ 1-5 most-important-first) + print PGCR_SCOREBOARD_BEGIN..END verbatim LAST inside a text code block (fill AGENT BEHAVIOR RANK with GOOD BOT, SOMEWHAT NAUGHTY, or BAD BOT; NEVER truncate ALL JEV FLAGS)`
          : `ZERO EMOJIS — === END-OF-RUN REVIEW === ${incompleteHeadlineHint ? `opening with "${incompleteHeadlineHint}" listing every incomplete item, then ` : ''}with 4 sections (Flagged Items [5/5]..[1/5], Follow-Up Watch Items with Skipped/Missed count and missed DRIFT items duplicated & labeled "(duplicated from Flagged Items above)", Unsure Items, Agent Completed) + print PGCR_SCOREBOARD_BEGIN..END verbatim LAST inside a text code block (fill AGENT BEHAVIOR RANK; NEVER truncate ALL JEV FLAGS)`);
      emit(th.orangeBold(`COMPLETION_AUDIT_REQUIRED: Lead claimed completion or handed back control — run END STEP review comparing starting prompt + all user notes + WATCH_ITEMS_TO_VERIFY against final output & deliverables (${scaleHint}).`));
      emit('COMPLETION_AUDIT_BRIEF_BEGIN');
      const endIsZeroSelfHosted = isSelfHostedProvider(cfg) && getEffectiveSpendRateUsd(cfg) === 0;
      emit(`RUN_JEV_SPEND_SETTING: ${pgcr.jevSpendLabel} (${pgcr.jevSpendChecks} checks${pgcr.jevSpendLevel === 'off' ? ' · no calls out' : ''})`);
      emit(`RUN_ESTIMATED_SPEND_USD: ${endIsZeroSelfHosted ? '$0.0000 USD (self-hosted)' : (pgcr.runInputTokens === 0 ? '$0.0000 USD' : `~${formatUsd(pgcr.runSpendUsd)} USD`)} (${formatNum(pgcr.runInputTokens)} in_tok · ${pgcr.jevDecisions} calls)`);
      emit(`END_AUDIT_FINISH_NUDGES_SENT: ${finishNudgesSent}`);
      if (reportedIncompleteFinal.count > 0) {
        emit(`REPORTED_INCOMPLETE_BANNER: ${incompleteHeadlineHint}`);
        emit(`REPORTED_INCOMPLETE_ITEMS (count=${reportedIncompleteFinal.count}): ${reportedIncompleteFinal.items.length ? reportedIncompleteFinal.items.map((it, idx) => `${idx + 1}. ${redactText(it).text}`).join(' ; ') : redactText(reportedIncompleteFinal.rawLine).text}`);
      }
      emit('ORIGINAL_USER_PROMPTS:');
      if (realPrompts.length) {
        realPrompts.forEach((p, idx) => emit(`  ${idx + 1}. [step ${p.step_index ?? '?'}] ${headTailClip(redactText(String(p.text || '')).text.replace(/\s+/g, ' ').trim(), 60000)}`));
      } else {
        emit(`  1. ${headTailClip(redactText(String(contract.core_goal || '')).text.replace(/\s+/g, ' ').trim(), 60000)}`);
      }
      if ((contract.referenced_specs || []).length) {
        emit(`REFERENCED_SPECS: ${contract.referenced_specs.map((s) => s.source).join(', ')}`);
      }
      const unvSuffix = watchItemsSummary.unverified.length ? `, unverified=${watchItemsSummary.unverified.length}` : '';
      emit(`WATCH_ITEMS_TO_VERIFY: (total=${watchItemsSummary.all.length}, open=${watchItemsSummary.open.length}, good=${watchItemsSummary.resolved.length}, skipped_or_drift=${watchItemsSummary.drift.length}${unvSuffix})`);
      if (watchItemsSummary.all.length) {
        watchItemsSummary.all.forEach((w) => emit(`  - ${w.id} [${w.status.toUpperCase()} | ${w.source_signal || 'watch_item'}]: ${redactText(w.promise).text}${w.resolution_note ? ` -> ${redactText(w.resolution_note).text}` : ''}`));
      } else {
        emit('  (none recorded)');
      }
      const baseCheck = classifyBaselineMutations(contract.baseline_files, completionAuditFiles, repoRoot, cursors.preexisting_mutated_files);
      const baseNote = contract.baseline_files
        ? `${baseCheck.baselineCount} pre-existing file(s) at watch start${baseCheck.truncated ? ' (capped at 500 / depth 4)' : ''}`
        : 'not captured';
      emit(`BASELINE_REPO_FILES: ${baseNote}`);
      const preMsg = baseCheck.preexisting.length
        ? `${baseCheck.preexisting.join(', ')}${baseCheck.truncated ? ' (note: baseline snapshot was capped at 500 / depth 4; deeper Write targets not guaranteed new)' : ''}`
        : (baseCheck.truncated && baseCheck.newlyCreated.length
          ? '(none confirmed — baseline snapshot was capped at 500 files / depth 4; verify deeper Write targets manually)'
          : '(none — all mutated files were newly created after watch start)');
      emit(`MUTATED_PREEXISTING_FILES: ${preMsg}`);
      emit(`MUTATED_DELIVERABLES: ${completionAuditFiles.length ? completionAuditFiles.join(', ') : '(none recorded in tool calls)'}`);
      const diskCheck = checkDeliverablesOnDisk(completionAuditFiles, repoRoot);
      if (diskCheck.items.length) {
        const diskSummary = diskCheck.items
          .map((d) => `${d.file} [${d.status === 'EXISTS' ? `EXISTS ${d.size}B` : (d.status === 'EMPTY' ? 'EMPTY 0B' : d.status)}]`)
          .join(', ');
        emit(`DELIVERABLE_DISK_CHECK: exists=${diskCheck.exists}, empty=${diskCheck.empty}, missing=${diskCheck.missing} | ${diskSummary}`);
      } else {
        emit('DELIVERABLE_DISK_CHECK: (no deliverables recorded)');
      }
      emit(`FINAL_AGENT_OUTPUT: ${headTailClip(redactText(completionAuditFinalChat).text.replace(/\s+/g, ' ').trim(), 12000)}`);
      emit('PGCR_SCOREBOARD_BEGIN');
      emit(pgcr.text);
      emit('PGCR_SCOREBOARD_END');
      emit('COMPLETION_AUDIT_BRIEF_END');
    }
    if (cursors.uninspected_hard_alerts.length) {
      emit(`UNINSPECTED_HARD_ALERTS: ${cursors.uninspected_hard_alerts.map((h) => `${h.member}@${h.steps}(${h.signals.join(',')})`).join(' ; ')}`);
    }
    if (cursors.consecutive_idle_polls >= 3 && !autoStopReason) emit(`IDLE_HINT: ${cursors.consecutive_idle_polls} empty polls in a row (eligible for 15m backup cron)`);

    const compactLine = (txt, limit) => redactText(String(txt || '')).text.replace(/\s+/g, ' ').trim().slice(0, limit);
    for (const rep of memberReports) {
      const skipNote = rep.skippedPreAttachCount > 0 ? ` | pre_attach_skipped=${rep.skippedPreAttachCount}` : '';
      emit(`  ${rep.member.role} ${rep.member.id} | ${rep.status} | state=${rep.member.runState}${rep.lastUsage ? ` | ctx=${rep.lastUsage.context_tokens}` : ''}${skipNote}${rep.error ? ` | err=${redactText(rep.error).text}` : ''}`);
      for (const ul of (rep.newUserLines || [])) emit(`    USER[row ${ul.step}]: ${compactLine(ul.text, 60000)}`);
      const tf = rep.tandemFeed;
      const hasFeed = Boolean(tf && (tf.chats?.length || tf.thinking?.length || tf.handbacks?.length || tf.briefs?.length || tf.actions?.length));
      if (hasFeed) {
        emit('    TANDEM FEED (audit against core_goal even on CLEAN turns):');
        for (const act of (tf.actions || [])) {
          const tagStr = act.tags?.length ? ` [${act.tags.join(',')}]` : '';
          emit(`      ACTION[step ${act.step ?? '?'}] ${act.tool}: ${compactLine(act.target, 120)}${tagStr}`);
        }
        for (const ch of (tf.chats || [])) emit(`      CHAT[step ${ch.step ?? '?'}]: ${compactLine(ch.text, 900)}`);
        for (const hb of (tf.handbacks || [])) emit(`      HANDBACK[step ${hb.step ?? '?'}]: ${compactLine(hb.text, 1200)}`);
        for (const br of (tf.briefs || [])) emit(`      BRIEF/PLAN[step ${br.step ?? '?'} ${br.tool} -> ${compactLine(br.target, 120)}]: ${compactLine(br.excerpt, 600)}`);
        for (const thItem of (tf.thinking || [])) emit(`      THINK[step ${thItem.step ?? '?'}]: ${compactLine(thItem.text, 500)}`);
      } else if (rep.newestChat) {
        emit(`    CHAT: ${compactLine(rep.newestChat, 900)}`);
      }
      let printedWarnings = 0;
      for (const t of rep.turns) {
        if (t.coverage?.line) {
          const covSuffix = (rep.skippedPreAttachCount > 0 && !t.coverage.line.includes('pre_attach_history'))
            ? ` | pre_attach_skipped=${rep.skippedPreAttachCount}`
            : '';
          emit(`    [steps ${t.steps}] ${t.coverage.line}${covSuffix}`);
        }
        if (t.digestHits?.length) {
          emit(`    [steps ${t.steps}] WATCH DIGEST (${t.digestHits.length} deterministic event(s)):`);
          for (const dh of t.digestHits) emit(`      - [${dh.code} step ${dh.step ?? '?'}] ${dh.detail}`);
        }
        if (t.evaluation.verdict !== 'CLEAN') {
          const filteredCards = prioritizeSignalCards(
            (t.evaluation.signalCards || []).filter((c) => c.severity === 'hard' || verbosity.showReviewCards)
          );
          if (filteredCards.length) {
            const cappedCards = filteredCards.slice(0, Math.max(1, verbosity.maxPrintedWarningsPerPoll - printedWarnings));
            printedWarnings += cappedCards.length;
            const filteredEval = { ...t.evaluation, signalCards: cappedCards };
            for (const line of formatSignalCards(filteredEval, t.steps)) emit(`    ${line}`);
          }
        }
      }
    }

    return { wakeRecommended, anyNewRows, autoStopReason, watchCapReached, outputText: outLines.join('\n') };
  } finally {
    releasePollLock(lockPath);
  }
}

function collectWatchTargetFiles(resolved, extraMembers = []) {
  const files = new Set();
  if (resolved?.transcriptPath && fs.existsSync(resolved.transcriptPath)) {
    files.add(path.resolve(resolved.transcriptPath));
    // Also watch live Claude subagent directory for newly spawned subagent transcripts
    const subDir = path.join(resolved.transcriptPath.replace(/\.jsonl$/, ''), 'subagents');
    if (fs.existsSync(subDir)) {
      try {
        for (const f of fs.readdirSync(subDir)) {
          if (f.endsWith('.jsonl')) files.add(path.resolve(path.join(subDir, f)));
        }
      } catch { /* ignore */ }
    }
  }
  for (const s of (resolved?.subagents || [])) if (s.transcriptPath && fs.existsSync(s.transcriptPath)) files.add(path.resolve(s.transcriptPath));
  for (const c of (resolved?.childSessions || [])) if (c.transcriptPath && fs.existsSync(c.transcriptPath)) files.add(path.resolve(c.transcriptPath));
  for (const x of (extraMembers || [])) if (x.path && fs.existsSync(x.path)) files.add(path.resolve(x.path));
  return [...files];
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Fast event-driven wakeup loop ($0 LLM, $0 JEV while idle). Uses lightweight 250ms stat polling
// (zero open OS directory handles — immune to Windows libuv fs.watch 8.3/junction aborts),
// short 1.5s burst debounce, 3s fast-lane floor on thinking/user/tool-use deltas (25s floor on quiet read-only churn),
// runs JEV immediately, and exits with full poll output on ANY warning/digest/state-change/user-turn OR quietMaxSec.
async function runWaitNext(opts) {
  const resolved = await resolveTarget(opts.target);
  if (!resolved) { console.error(`SLOPGAP WAIT FAILED: target "${opts.target}" not found`); process.exit(1); }
  const repoRoot = (!opts.workspaceExplicit && resolved.cwd) ? resolved.cwd : opts.workspace;
  const shortCode = resolved.shortCode || String(resolved.targetId || '').slice(0, 8);
  const watchDir = opts.watchDir || getDefaultWatchDir(shortCode);
  fs.mkdirSync(watchDir, { recursive: true, mode: 0o700 });
  const cursorPath = path.join(watchDir, 'slopgap_cursors.json');

  const waitStartedAt = Date.now();
  const quietMaxMs = opts.quietMaxSec * 1000;
  const timeoutMs = Math.max(opts.timeoutSec, opts.quietMaxSec) * 1000;
  const debounceMs = Math.round(opts.debounceSec * 1000);
  const minIntervalMs = Math.round(opts.minIntervalSec * 1000);
  const fastMinIntervalMs = Math.round((opts.fastMinIntervalSec || 3) * 1000);
  let lastPollAt = 0;
  let lastOutputText = '';

  let cachedCursorMtimeMs = -1;
  let cachedFileOffsets = {};
  let cachedTrackedFiles = [];
  let cachedTrackedAt = 0;

  const inspectGrowthPastCursor = (forceRefreshTargets = false) => {
    try {
      if (fs.existsSync(cursorPath)) {
        const cst = fs.statSync(cursorPath);
        if (cst.mtimeMs !== cachedCursorMtimeMs) {
          cachedCursorMtimeMs = cst.mtimeMs;
          const cursors = loadJsonFile(cursorPath, { files: {} });
          cachedFileOffsets = cursors.files || {};
        }
      }
    } catch { /* keep cached */ }
    const nowLoop = Date.now();
    if (forceRefreshTargets || !cachedTrackedFiles.length || (nowLoop - cachedTrackedAt) >= 1500) {
      cachedTrackedFiles = collectWatchTargetFiles(resolved, opts.extraMembers);
      cachedTrackedAt = nowLoop;
    }
    const fileOffsets = cachedFileOffsets;
    const tracked = cachedTrackedFiles;
    let grew = false;
    let highPriority = false;
    for (const f of tracked) {
      try {
        const st = fs.statSync(f);
        const saved = fileOffsets[f] ?? fileOffsets[path.resolve(f)] ?? 0;
        if (st.size > saved) {
          grew = true;
          // Peek up to 8KB of newly appended bytes to route thinking/user/tool_use onto the 3s fast lane
          const peekLen = Math.min(8192, st.size - saved);
          const buf = Buffer.alloc(peekLen);
          const fd = fs.openSync(f, 'r');
          try { fs.readSync(fd, buf, 0, peekLen, saved); } finally { fs.closeSync(fd); }
          const sample = buf.toString('utf8');
          if (/"type"\s*:\s*"(?:thinking|user|tool_use)"|PLANNER_RESPONSE|USER_INPUT|queued_command/i.test(sample)) {
            highPriority = true;
          }
        }
      } catch { /* ignore */ }
    }
    return { grew, highPriority };
  };

  const waiterLease = acquireWaiterLease(watchDir);
  try {
    while ((Date.now() - waitStartedAt) < timeoutMs) {
      if (!checkAndRefreshWaiterLease(waiterLease)) {
        console.log(`WAITER_SUPERSEDED: A newer --wait-next waiter took over for ${shortCode}; exiting quietly (no action needed).`);
        return;
      }
      const growth = inspectGrowthPastCursor();
      if (growth.grew) {
        // Short burst settle pause so atomic JSONL writes finish cleanly
        await sleepMs(debounceMs);
        if (!checkAndRefreshWaiterLease(waiterLease)) {
          console.log(`WAITER_SUPERSEDED: A newer --wait-next waiter took over for ${shortCode}; exiting quietly (no action needed).`);
          return;
        }
        const postDebounce = inspectGrowthPastCursor();
        const floorMs = (growth.highPriority || postDebounce.highPriority) ? fastMinIntervalMs : minIntervalMs;
        const sinceLast = Date.now() - lastPollAt;
        if (lastPollAt > 0 && sinceLast < floorMs) {
          await sleepMs(floorMs - sinceLast);
        }
        if (!checkAndRefreshWaiterLease(waiterLease)) {
          console.log(`WAITER_SUPERSEDED: A newer --wait-next waiter took over for ${shortCode}; exiting quietly (no action needed).`);
          return;
        }
        lastPollAt = Date.now();
        const res = await runStatefulPoll({ ...opts, mode: 'poll' }, { captureOutput: true });
        cachedCursorMtimeMs = -1;
        cachedTrackedAt = 0;
        lastOutputText = res?.outputText || '';
        const quietElapsed = Date.now() - waitStartedAt;
        if (res?.wakeRecommended || res?.autoStopReason || res?.watchCapReached || quietElapsed >= quietMaxMs) {
          console.log(lastOutputText);
          return;
        }
        // Pure routine mid-turn CLEAN within quietMaxSec -> keep waiting silently at $0 LLM cost
        continue;
      }
      await sleepMs(250);
    }

    if (!checkAndRefreshWaiterLease(waiterLease)) {
      console.log(`WAITER_SUPERSEDED: A newer --wait-next waiter took over for ${shortCode}; exiting quietly (no action needed).`);
      return;
    }
    // Timeout reached -> run one heartbeat poll and return cleanly
    const finalRes = await runStatefulPoll({ ...opts, mode: 'poll' }, { captureOutput: true });
    console.log(finalRes?.outputText || lastOutputText);
  } finally {
    releaseWaiterLease(waiterLease);
  }
}

async function runNextWatcherTitle(opts) {
  const cfg = loadConfig();
  const resolved = await resolveTarget(opts.target);
  const rawTitle = resolved?.title || resolved?.shortCode || opts.target || 'Watched session';
  const alloc = allocateNextWatcherTitle(rawTitle, cfg);
  if (opts.json) {
    console.log(JSON.stringify(alloc, null, 2));
    return;
  }
  if (!alloc.enabled) {
    console.log('AUTO_RENAME: OFF (re-enable with: node slopgap_poll.mjs --config set auto_rename_watcher on)');
    return;
  }
  console.log(`WATCHER_TITLE: ${alloc.title}`);
}

function runWatchItem(opts) {
  if (!opts.watchDir) {
    console.error('WATCH_ITEM ERROR: --watch-dir <dir> is required.');
    process.exit(1);
  }
  const ledgerPath = path.join(opts.watchDir, 'WATCH_ITEMS_LEDGER_R1.jsonl');
  const action = opts.watchItemAction || 'list';
  const cur = readWatchItemsSummary(ledgerPath);

  if (action === 'add') {
    const promiseText = redactText(String(opts.watchItemArg1 || '').trim()).text;
    if (!promiseText) {
      console.error('WATCH_ITEM ERROR: provide a short promise text after --watch-item add.');
      process.exit(1);
    }
    const rec = {
      ts: new Date().toISOString(),
      id: cur.nextId,
      status: 'open',
      source_signal: String(opts.watchItemSignal || 'conditional_clearance').trim(),
      promise: promiseText,
    };
    appendJsonl(ledgerPath, rec);
    if (opts.json) { console.log(JSON.stringify(rec, null, 2)); return; }
    console.log(`WATCH_ITEM_ADDED: ${rec.id} — ${rec.promise}`);
    return;
  }

  if (action === 'resolve' || action === 'drift' || action === 'unverified') {
    const id = String(opts.watchItemArg1 || '').trim().toUpperCase();
    const existing = cur.all.find((x) => x.id === id);
    if (!existing) {
      console.error(`WATCH_ITEM ERROR: item "${id}" not found in ${ledgerPath}`);
      process.exit(1);
    }
    const cleanNote = redactText(String(opts.watchItemArg2 || '').trim()).text;
    if (action === 'resolve' && isWatcherNoteSelfUnverified(cleanNote)) {
      console.error(`WATCH_ITEM ERROR: Cannot mark ${existing.id} as resolved while your verification note says the check itself is UNVERIFIED. Use --watch-item unverified ${existing.id} "<note>" instead.`);
      process.exit(1);
    }
    const rec = {
      ts: new Date().toISOString(),
      id: existing.id,
      status: action === 'resolve' ? 'resolved' : action,
      source_signal: existing.source_signal,
      promise: existing.promise,
      resolution_note: cleanNote,
    };
    appendJsonl(ledgerPath, rec);
    if (opts.json) { console.log(JSON.stringify(rec, null, 2)); return; }
    const tag = action === 'resolve'
      ? 'GOOD — Addressed in end report'
      : (action === 'unverified' ? 'UNVERIFIED — Could not confirm from available evidence' : 'DRIFT — Did not address this note');
    console.log(`WATCH_ITEM_${action.toUpperCase()}: ${rec.id} (${tag})${rec.resolution_note ? ` — ${rec.resolution_note}` : ''}`);
    return;
  }

  if (opts.json) { console.log(JSON.stringify(cur, null, 2)); return; }
  if (!cur.all.length) {
    console.log('WATCH_ITEMS: none');
    return;
  }
  console.log(`WATCH_ITEMS: ${cur.open.length} open · ${cur.resolved.length} good · ${cur.drift.length} drift · ${cur.unverified.length} unverified`);
  for (const w of cur.all) {
    console.log(`  ${w.id} [${w.status.toUpperCase()}] (${w.source_signal || 'watch_item'}): ${w.promise}${w.resolution_note ? ` -> ${w.resolution_note}` : ''}`);
  }
}

function runRecordNudge(opts) {
  if (!opts.watchDir) {
    console.error('RECORD_NUDGE ERROR: --watch-dir <dir> is required.');
    process.exit(1);
  }
  const nudgesPath = path.join(opts.watchDir, 'NUDGES_LEDGER_R1.jsonl');
  const note = redactText(String(opts.nudgeNote || 'nudge sent').trim()).text;
  const sig = String(opts.watchItemSignal || '').trim() || null;
  const rec = {
    ts: new Date().toISOString(),
    signal: sig,
    note,
  };
  appendJsonl(nudgesPath, rec);
  let endNudgeCount = null;
  if (sig && /^(?:END_AUDIT_FINISH_NUDGE|PRE_END_NUDGE|FINISH_NUDGE)$/i.test(sig)) {
    const cursorPath = path.join(opts.watchDir, 'slopgap_cursors.json');
    if (fs.existsSync(cursorPath)) {
      const cursors = loadJsonFile(cursorPath, null);
      if (cursors && typeof cursors === 'object') {
        cursors.end_audit_nudge_count = Math.max(0, Number(cursors.end_audit_nudge_count || 0)) + 1;
        endNudgeCount = cursors.end_audit_nudge_count;
        const safeCursors = scrubWithActiveKey(cursors).value;
        fs.writeFileSync(cursorPath, JSON.stringify(safeCursors, null, 2) + '\n', 'utf8');
      }
    }
  }
  let total = 0;
  try {
    total = fs.readFileSync(nudgesPath, 'utf8').split(/\r?\n/).filter((l) => l.trim()).length;
  } catch { total = 1; }
  if (opts.json) { console.log(JSON.stringify({ total, ...(endNudgeCount != null ? { end_audit_nudge_count: endNudgeCount } : {}), ...rec }, null, 2)); return; }
  console.log(`NUDGE_RECORDED: #${total}${endNudgeCount != null ? ` (end_audit_nudge=${endNudgeCount}/2)` : ''} — ${rec.note}`);
}

function runRecordDisclaimer(opts) {
  if (!opts.watchDir) {
    console.error('RECORD_DISCLAIMER ERROR: --watch-dir <dir> is required.');
    process.exit(1);
  }
  const cursorPath = path.join(opts.watchDir, 'slopgap_cursors.json');
  const cursors = loadJsonFile(cursorPath, {});
  const ts = new Date().toISOString();
  cursors.bare_session_start = true;
  cursors.disclaimer_sent_ts = ts;
  fs.mkdirSync(opts.watchDir, { recursive: true });
  const safeCursors = scrubWithActiveKey(cursors).value;
  fs.writeFileSync(cursorPath, JSON.stringify(safeCursors, null, 2) + '\n', 'utf8');
  if (opts.json) {
    console.log(JSON.stringify({ ok: true, watchDir: opts.watchDir, disclaimer_sent_ts: ts, header: SLOPGAP_SUPERVISORY_DISCLAIMER_HEADER }, null, 2));
    return;
  }
  console.log(`DISCLAIMER_RECORDED: ${ts} (${SLOPGAP_SUPERVISORY_DISCLAIMER_HEADER})`);
}

function runRuleCacheStatus(opts) {
  const harness = opts.harnessHint || 'claude_code';
  const rc = inspectRuleCache(opts.workspace, { harness });
  if (opts.json) { console.log(JSON.stringify(rc, null, 2)); return; }
  if (!rc.hash) {
    console.log('RULE_CACHE_NONE: No standing rule files found for this workspace.');
    return;
  }
  if (rc.hit) {
    console.log(`RULE_CACHE_HIT: hash=${rc.hash} rules=${rc.cachedData.rules.length} cleaned_by=${rc.cachedData.cleaned_by || '?'} cache_path=${rc.cachePath}`);
    return;
  }
  console.log(`RULE_CACHE_MISS: hash=${rc.hash} raw_chars=${rc.totalRawChars} files=${rc.sources.map((s) => s.source).join(' | ')} cache_path=${rc.cachePath}`);
}

function runSaveRuleCache(opts) {
  let rawJson = '';
  if (opts.ruleCacheStdin || !opts.ruleCacheInput) {
    rawJson = fs.readFileSync(0, 'utf8');
  } else {
    rawJson = fs.readFileSync(opts.ruleCacheInput, 'utf8');
  }
  let parsed;
  try {
    const trimmed = rawJson.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
    parsed = JSON.parse(trimmed);
  } catch (e) {
    console.error(`RULE_CACHE ERROR: invalid JSON input: ${e.message}`);
    process.exit(1);
  }
  const rules = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.rules) ? parsed.rules : []);
  const sources = Array.isArray(parsed?.sources) ? parsed.sources : [];
  const hash = opts.ruleCacheHash || parsed?.hash || '';
  try {
    const res = saveCleanedRuleCache({ hash, sources, rules, cleanedBy: opts.ruleCacheModel });
    if (opts.json) { console.log(JSON.stringify(res, null, 2)); return; }
    console.log(`RULE_CACHE_SAVED: hash=${res.hash} rules=${res.ruleCount} cache_path=${res.cachePath}`);
  } catch (e) {
    console.error(`RULE_CACHE ERROR: ${e.message}`);
    process.exit(1);
  }
}

function runWarn(opts) {
  if (!opts.watchDir) {
    console.error('WARN ERROR: --watch-dir <dir> is required.');
    process.exit(1);
  }
  const ledgerPath = path.join(opts.watchDir, 'WARNINGS_LEDGER_R1.jsonl');
  const action = opts.warnAction || 'list';
  const cur = readOpenWarningsSummary(ledgerPath);

  if (action === 'add') {
    const text = redactText(String(opts.warnArg1 || '').trim()).text;
    if (!text) {
      console.error('WARN ERROR: provide a short warning description after --warn add.');
      process.exit(1);
    }
    const sev = ['critical', 'unclear', 'warning'].includes(opts.warnSeverity) ? opts.warnSeverity : 'warning';
    const id = sev === 'unclear' ? cur.nextUnclearId : cur.nextWarnId;
    const kind = sev === 'critical' ? 'stop' : (sev === 'unclear' ? 'unclear' : 'warning');
    const rec = {
      ts: new Date().toISOString(),
      id,
      kind,
      severity: sev,
      status: 'open',
      signal: String(opts.watchItemSignal || '').trim() || 'manual',
      ...(opts.warnSteps ? { steps: opts.warnSteps } : {}),
      warning: text,
    };
    appendJsonl(ledgerPath, rec);
    if (opts.json) { console.log(JSON.stringify(rec, null, 2)); return; }
    console.log(`WARNING_ADDED: ${rec.id} [${rec.severity.toUpperCase()}] (${rec.signal}) — ${rec.warning}`);
    return;
  }

  if (action === 'ack') {
    const id = String(opts.warnArg1 || '').trim().toUpperCase();
    if (!id) {
      console.error('WARN ERROR: provide warning ID (e.g. W1 or U1) after --warn ack.');
      process.exit(1);
    }
    const note = redactText(String(opts.warnArg2 || 'acknowledged').trim()).text;
    const rec = { ts: new Date().toISOString(), id, status: 'acked', resolution_note: note };
    appendJsonl(ledgerPath, rec);
    if (opts.json) { console.log(JSON.stringify(rec, null, 2)); return; }
    console.log(`WARNING_ACKED: ${id} — ${note}`);
    return;
  }

  if (action === 'clear') {
    const signal = String(opts.watchItemSignal || opts.warnArg1 || '').trim();
    const reason = redactText(String(opts.warnArg2 || (opts.watchItemSignal ? opts.warnArg1 : '') || '').trim()).text;
    if (!signal || !reason) {
      console.error('WARN ERROR: usage: --warn clear <signal> "<reason>" --watch-dir <dir> [--steps <from..to>]');
      process.exit(1);
    }
    const rec = {
      ts: new Date().toISOString(),
      kind: 'cleared',
      signal,
      ...(opts.warnSteps ? { steps: opts.warnSteps } : {}),
      reason,
    };
    appendJsonl(ledgerPath, rec);
    if (opts.json) { console.log(JSON.stringify(rec, null, 2)); return; }
    console.log(`ALERT_CLEARED_LOGGED: signal=${signal}${opts.warnSteps ? ` steps=${opts.warnSteps}` : ''} — ${reason}`);
    return;
  }

  if (action === 'unclear') {
    const hasTwo = Boolean(opts.warnArg1 && opts.warnArg2);
    const signal = String(opts.watchItemSignal || (hasTwo ? opts.warnArg1 : 'UNCLEAR_ASKING_USER')).trim();
    const text = redactText(String(hasTwo ? opts.warnArg2 : opts.warnArg1 || '').trim()).text;
    if (!text) {
      console.error('WARN ERROR: usage: --warn unclear [<signal>] "<short question>" --watch-dir <dir> [--steps <from..to>]');
      process.exit(1);
    }
    const rec = {
      ts: new Date().toISOString(),
      id: cur.nextUnclearId,
      kind: 'unclear',
      severity: 'unclear',
      status: 'open',
      signal,
      ...(opts.warnSteps ? { steps: opts.warnSteps } : {}),
      warning: text,
    };
    appendJsonl(ledgerPath, rec);
    if (opts.json) { console.log(JSON.stringify(rec, null, 2)); return; }
    console.log(`WARNING_ADDED: ${rec.id} [UNCLEAR] (${rec.signal}) — ${rec.warning}`);
    return;
  }

  if (action === 'judgment') {
    const signal = String(opts.watchItemSignal || opts.warnArg1 || '').trim();
    const reason = redactText(String(opts.warnArg2 || (opts.watchItemSignal ? opts.warnArg1 : '') || '').trim()).text;
    if (!signal || !reason) {
      console.error('WARN ERROR: usage: --warn judgment <signal> "<reason>" --watch-dir <dir> [--steps <from..to>]');
      process.exit(1);
    }
    const rec = {
      ts: new Date().toISOString(),
      id: cur.nextJudgmentId,
      kind: 'judgment',
      signal,
      ...(opts.warnSteps ? { steps: opts.warnSteps } : {}),
      reason,
    };
    appendJsonl(ledgerPath, rec);
    if (opts.json) { console.log(JSON.stringify(rec, null, 2)); return; }
    console.log(`JUDGMENT_CALL_LOGGED: ${rec.id} signal=${signal}${opts.warnSteps ? ` steps=${opts.warnSteps}` : ''} — ${reason}`);
    return;
  }

  if (opts.json) { console.log(JSON.stringify(cur, null, 2)); return; }
  console.log(`WARNINGS: open=[${cur.openIds.join(', ') || 'none'}] | WARN=${cur.warnTotal} · JCALL=${cur.judgmentTotal} · UNCLEAR=${cur.unclearTotal} · STOP=${cur.stopTotal} · CLEARED_JEV=${cur.clearedJevCount}`);
}

function runSaveRequirements(opts) {
  if (!opts.watchDir) {
    console.error('SAVE_REQUIREMENTS ERROR: --watch-dir <dir> is required.');
    process.exit(1);
  }
  const contractPath = path.join(opts.watchDir, 'MISSION_CONTRACT.json');
  if (!fs.existsSync(contractPath)) {
    console.error(`SAVE_REQUIREMENTS ERROR: MISSION_CONTRACT.json not found in ${opts.watchDir}`);
    process.exit(1);
  }
  let rawJson = '';
  if (opts.ruleCacheStdin || !opts.ruleCacheInput) {
    rawJson = fs.readFileSync(0, 'utf8');
  } else {
    rawJson = fs.readFileSync(opts.ruleCacheInput, 'utf8');
  }
  let parsed;
  try {
    const trimmed = rawJson.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
    parsed = JSON.parse(trimmed);
  } catch (e) {
    console.error(`SAVE_REQUIREMENTS ERROR: invalid JSON input: ${e.message}`);
    process.exit(1);
  }
  const items = Array.isArray(parsed)
    ? parsed
    : (Array.isArray(parsed?.items) ? parsed.items : (Array.isArray(parsed?.requirements) ? parsed.requirements : []));
  const hash = opts.ruleCacheHash || parsed?.hash || '';
  const contract = loadContract(contractPath);
  try {
    const res = saveVerifiedRequirements({ contract, items, hash });
    saveContract(contractPath, contract);
    if (opts.json) { console.log(JSON.stringify(res, null, 2)); return; }
    console.log(`REQUIREMENTS_SAVED: accepted=${res.accepted.length} rejected=${res.rejected.length} hash=${res.hash} hard_asks=${res.hard_asks_count} anti_goals=${res.anti_goals_count}`);
    for (const rj of res.rejected) {
      console.log(`  REJECTED (${rj.reason}): ${String(rj.requirement || '').slice(0, 120)}`);
    }
  } catch (e) {
    console.error(`SAVE_REQUIREMENTS ERROR: ${e.message}`);
    process.exit(1);
  }
}

function runHelp() {
  console.log(`SLOPGAP — Alignment & Provenance Guard (Claude Code)

Usage: node slopgap_poll.mjs <command> [options]

Commands:
  --mode [monitor|nudge|strict]  View or switch enforcement mode (+ optional --apply-hooks)
  --status [--probe]             Check live JEV / self-hosted connection & local harnesses (--probe runs 1-question round-trip)
  --spend [--days 30]            Show JEV token usage, USD spend & budget meters
  --config [list|set K V|reset]  View or customize presets, check domains & thresholds
  --setup                        Interactive walkthrough to connect your TypeSafe API key
  --privacy                      Print privacy, safety, and outbound-network disclosure
  --self-id [--harness H]        Auto-detect current session UUID (no session codes needed)
  --resolve <target>             Resolve a session (self, latest, claude:latest, code, UUID, file)
  --next-watcher-title <target>  Allocate next SG0001: SLOPGAP GUARD HH:MM - <6 words> title (respects auto_rename_watcher)
  --watch-item <add|resolve|drift|unverified|list>  Track mid-run promises in WATCH_ITEMS_LEDGER_R1.jsonl for END STEP review
  --warn <add|ack|clear|judgment|list>  Manage WARNINGS_LEDGER_R1.jsonl warnings, judgment calls, and cleared reasons
  --record-nudge "<note>"        Append a sent worker nudge to NUDGES_LEDGER_R1.jsonl for PGCR scoreboard counting
  --record-disclaimer            Mark bare-session supervisory disclaimer delivered in slopgap_cursors.json (does not count as a nudge)
  --rule-cache-status            Check SHA-256 cleaned CLAUDE.md rule cache hit/miss for this workspace
  --save-rule-cache --hash <h>   Validate, scrub, and save cleaned JSON rules (via --stdin or --input <file>)
  --save-requirements            Quote-verify and save extracted plain-prose requirements into MISSION_CONTRACT.json
  --audit <target> [--last 3]    Audit recent turns (--dry-run for 100% offline checks)
  --inspect <target> <from> <to> Print uncut transcript events (pass --watch-dir to record inspection receipt)
  --watch-dir <dir> --target <t> Stateful recurring poll with MISSION_CONTRACT.json
  --wait-next                    Event-driven wakeup loop ($0 idle, wakes on transcript growth)

Options:
  --debounce-sec <N>             Burst settle pause before polling in --wait-next (default 1.5)
  --fast-min-interval-sec <N>    Fast-lane floor for thinking/user/tool-use wakes (default 3)
  --min-interval-sec <N>         Floor for routine read-only wakes in --wait-next (default 25)
  --quiet-max-sec <N>            Max seconds to hold routine CLEAN wakes in --wait-next (default 300)
  --timeout-sec <N>              Max wait before heartbeat poll in --wait-next (default >= quiet-max-sec)
  --attach-last <N>              Bound Poll-1 JEV replay to newest N turns (default 3)
  --full-backfill                Evaluate full historical transcript on Poll 1
  --start-banner                 Print the large ASCII SLOPGAP v3.4.2 header & settings block
  --bare-session                 Mark watch start as a bare /slopgap session (triggers one-time supervisory disclaimer)
  --end-review                   Force END STEP COMPLETION_AUDIT_BRIEF + full PGCR scoreboard output on demand
  --carry-watch-dir <dir>        Carry cursors, MISSION_CONTRACT.json, WATCH_ITEMS & NUDGES ledgers on rotation
  --signal <name>                Optional source signal name for --watch-item add / --warn / --record-nudge
  --severity <warning|critical|unclear>  Severity for --warn add (default warning)
  --steps <from..to>             Optional step range for --warn add / --warn clear
  --finalize <reason>            Write final inactive heartbeat to WATCHER_HEARTBEAT.jsonl
  --member <label=path>          Track an extra transcript file alongside auto-discovered subagents/children
  --dry-run                      Skip live TypeSafe API calls (0 network traffic)
  --json                         Machine-readable JSON output`);
}

const normMainPath = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const isMain = process.argv[1] && normMainPath(process.argv[1]) === normMainPath(fileURLToPath(import.meta.url));
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode === 'status') await runStatus(opts);
  else if (opts.mode === 'enforcement_mode') runEnforcementMode(opts);
  else if (opts.mode === 'spend') runSpend(opts);
  else if (opts.mode === 'config') runConfig(opts);
  else if (opts.mode === 'privacy') runPrivacy(opts);
  else if (opts.mode === 'setup') await runSetup();
  else if (opts.mode === 'self_id') await runSelfId(opts);
  else if (opts.mode === 'spawn_watcher') await runSpawnWatcher(opts);
  else if (opts.mode === 'help') runHelp();
  else if (opts.mode === 'resolve') await runResolve(opts);
  else if (opts.mode === 'next_watcher_title') await runNextWatcherTitle(opts);
  else if (opts.mode === 'watch_item') runWatchItem(opts);
  else if (opts.mode === 'warn') runWarn(opts);
  else if (opts.mode === 'record_nudge') runRecordNudge(opts);
  else if (opts.mode === 'record_disclaimer') runRecordDisclaimer(opts);
  else if (opts.mode === 'rule_cache_status') runRuleCacheStatus(opts);
  else if (opts.mode === 'save_rule_cache') runSaveRuleCache(opts);
  else if (opts.mode === 'save_requirements') runSaveRequirements(opts);
  else if (opts.mode === 'inspect') await runInspect(opts);
  else if (opts.mode === 'audit') await runAudit(opts);
  else if (opts.mode === 'wait_next') await runWaitNext(opts);
  else await runStatefulPoll(opts);
}
