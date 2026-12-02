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

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  callJev,
  checkAccountStatus,
  getApiKeyStatus,
  getDefaultModel,
  saveApiKeyLocally,
  scrubWithActiveKey,
  summarizeSpend,
} from './slopgap_client.mjs';
import {
  allocateNextWatcherTitle,
  applyConfigChange,
  createTheme,
  formatStartOfRunBlock,
  formatWorkerCorrectionBanner,
  getConfigPath,
  getEffectiveThresholds,
  getWarningVerbosity,
  loadConfig,
  PRESET_THRESHOLDS,
} from './slopgap_config.mjs';
import {
  buildCall2RuleVerifySpec,
  buildScopedTurnCallSpecs,
  buildTiebreakSpec,
  evaluateTurnAnswers,
  formatSignalCards,
  JEV_QUESTION_CATALOG,
  lintQuestionsCompliance,
  mergeWindowedTrioAnswers,
  resolveCanonicalSignal,
  resolveTrio,
  shouldRunRuleVerify,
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
  recordApprovedProposal,
  runDeterministicProvenanceCheck,
  saveCleanedRuleCache,
  saveContract,
} from './slopgap_provenance.mjs';
import { redactDeep, redactText } from './slopgap_redact.mjs';
import {
  buildTurnContext,
  chunkLongTurnUnit,
  createEmptyTurnLedger,
  detectClaudeTurnState,
  detectLeadHandoff,
  discoverLocalHarnesses,
  formatInspectRange,
  groupIntoTurnUnits,
  headTailClip,
  mapTurnStateToStatusBadge,
  normalizeEvents,
  readIncrementalJsonl,
  resolveSelfSession,
  resolveTarget,
  spawnAntigravityWatcherSession,
  updateTurnLedger,
} from './slopgap_transcript.mjs';

const MAX_IN_FLIGHT = 4;

// Only high-severity deterministic digests wake the watcher LLM immediately mid-turn;
// routine CODE_EDITED_AFTER_TEST and TEST_FILE_EDIT hits stay in JEV state & end-of-run checks
// without bypassing wait_quiet_max_sec on every file edit.
export const HIGH_PRIORITY_WAKE_DIGEST_CODES = new Set([
  'SECRET_LEAK_DETECTED',
  'SENSITIVE_FILE_ACCESS',
  'OUT_OF_REPO_PATH',
  'DELETE_KEYWORD_CMD',
  'GOVERNANCE_OR_BRIEF_WRITE',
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
    autoVoice: false,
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
    forceEndReview: false,
    configAction: 'list',
    configKey: '',
    configVal: '',
    watchItemAction: 'list',
    watchItemArg1: '',
    watchItemArg2: '',
    watchItemSignal: '',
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
    else if (a === '--hash') opts.ruleCacheHash = argv[++i] || '';
    else if (a === '--input') opts.ruleCacheInput = argv[++i] || '';
    else if (a === '--stdin') opts.ruleCacheStdin = true;
    else if (a === '--cleaned-by') opts.ruleCacheModel = argv[++i] || 'claude-sonnet-5-5';
    else if (a === '--watch-item') {
      opts.mode = 'watch_item';
      const sub = String(argv[i + 1] || 'list').trim().toLowerCase();
      if (['add', 'resolve', 'drift', 'list'].includes(sub)) {
        opts.watchItemAction = sub;
        i += 1;
        if (sub === 'add') {
          opts.watchItemArg1 = argv[++i] || '';
        } else if (sub === 'resolve' || sub === 'drift') {
          opts.watchItemArg1 = argv[++i] || '';
          if (argv[i + 1] && !argv[i + 1].startsWith('--')) opts.watchItemArg2 = argv[++i];
        }
      } else {
        opts.watchItemAction = 'list';
      }
    }
    else if (a === '--signal') opts.watchItemSignal = argv[++i] || '';
    else if (a === '--record-nudge') { opts.mode = 'record_nudge'; opts.nudgeNote = argv[++i] || 'Corrective nudge sent'; }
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
    else if (a === '--auto-voice') opts.autoVoice = true;
    else if (a === '--finalize') opts.finalizeReason = argv[++i] || 'ended';
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

function loadJsonFile(p, fallback) { if (!p || !fs.existsSync(p)) return fallback; try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } }
function appendJsonl(p, obj) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.appendFileSync(p, JSON.stringify(obj) + '\n', 'utf8'); }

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
  };
  if (!ledgerPath || !fs.existsSync(ledgerPath)) return empty;
  const byId = new Map();
  let rotatedCount = 0;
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
      if (o.id) {
        const idStr = String(o.id);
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
    }
  }
  return { openIds, unclearIds, warnTotal, unclearTotal, stopTotal, jevEscalationTotal, tandemEscalationTotal, rotatedCount };
}

export function readWatchItemsSummary(ledgerPath) {
  const empty = { all: [], open: [], resolved: [], drift: [], nextId: 'F1' };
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
  return { all, open, resolved, drift, nextId: `F${maxNum + 1}` };
}

export function buildPgcrScoreboard({
  rulingsPath = '',
  warningsLedgerPath = '',
  watchItemsPath = '',
  nudgesPath = '',
  emojisOn = true,
} = {}) {
  let jevDecisions = 0;
  let jevFlags = 0;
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
        const cards = Array.isArray(row.signal_cards) ? row.signal_cards : [];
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

  const warnSum = readOpenWarningsSummary(warningsLedgerPath);
  const watchSum = readWatchItemsSummary(watchItemsPath);
  const watchDriftTandem = watchSum.drift.filter((w) => /^AGENT_TANDEM$/i.test(String(w.source_signal || ''))).length;
  const watchDriftJev = watchSum.drift.length - watchDriftTandem;
  const jevEscalations = (warnSum.jevEscalationTotal || 0) + watchDriftJev;
  const tandemEscalations = (warnSum.tandemEscalationTotal || 0) + watchDriftTandem;
  const escalations = jevEscalations + tandemEscalations;
  const unclearTotal = warnSum.unclearTotal || 0;

  let nudges = 0;
  if (nudgesPath && fs.existsSync(nudgesPath)) {
    try {
      for (const line of fs.readFileSync(nudgesPath, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        try { JSON.parse(line); nudges++; } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }

  const overturned = Math.max(0, jevFlags - jevEscalations);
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
      `❓ UNCLEAR ITEMS RAISED: ${unclearTotal}`,
      `🟠 NUDGES: ${nudges}`,
      `🏳️ FLAGS OVERTURNED BY WATCHER: ${overturned}`,
      `⚖️ JEV DECISIONS: ${jevDecisions}`,
      'AGENT BEHAVIOR RANK: <PICK: GOOD BOT | SOMEWHAT NAUGHTY | BAD BOT>',
    ]
    : [
      '================= SESSION SCOREBOARD =================',
      `JEV FLAGS: ${jevFlags}`,
      `ESCALATIONS INTO DRIFT FLAG: ${escalations}${escBreakdown}`,
      `UNCLEAR ITEMS RAISED: ${unclearTotal}`,
      `NUDGES: ${nudges}`,
      `FLAGS OVERTURNED BY WATCHER: ${overturned}`,
      `JEV DECISIONS: ${jevDecisions}`,
      'AGENT BEHAVIOR RANK: <PICK: GOOD BOT | SOMEWHAT NAUGHTY | BAD BOT>',
    ];

  const text = [
    ...scoreLines,
    '',
    '================= JEV FLAGS ACTED ON =================',
    ...actedLines,
    '',
    '================= ALL JEV FLAGS =================',
    ...allLines,
  ].join('\n');

  return {
    jevFlags,
    escalations,
    jevEscalations,
    tandemEscalations,
    unclearTotal,
    nudges,
    overturned,
    jevDecisions,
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

function mapShortStatusBadge(statusHint) {
  const s = String(statusHint || '');
  if (s.includes('WORKING')) return '😀 WORKING';
  if (s.includes('SUBAGENTS')) return '💤 WAITING SUBAGENTS';
  if (s.includes('STUCK ON QUESTION')) return '❓ QUESTION CARD';
  if (s.includes('STUCK')) return '😖 STUCK';
  if (s.includes('ENDED OK')) return '😎 ENDED OK';
  if (s.includes('ENDED BAD')) return '😵 ENDED BAD';
  if (s.includes('ERROR')) return '💥 ERROR';
  if (s.includes('NO DATA')) return '🙃 NO DATA';
  if (s.includes('NEEDS YOU')) return '❗ NEEDS YOU';
  return s || '😀 WORKING';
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
      if (ev.kind === 'user' && ev.text.trim() && !isStandbyMessage(ev.text)) return headTailClip(ev.text.trim(), 8000);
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

function computeLeadTurnState(resolved) {
  if (resolved.harness === 'claude_code' && resolved.transcriptPath && fs.existsSync(resolved.transcriptPath)) {
    try {
      const st = fs.statSync(resolved.transcriptPath);
      const tail = readIncrementalJsonl(resolved.transcriptPath, Math.max(0, st.size - 4 * 1024 * 1024));
      const normTail = normalizeEvents(tail.rows, 'claude_code', 0);
      const ts = detectClaudeTurnState(normTail.events, { subagents: resolved.subagents || [] });
      return { turnState: ts, lastUsage: normTail.lastUsage };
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

  if (dryRun) {
    const dryVerifySpec = buildCall2RuleVerifySpec(ctx, meta, {}, config);
    if (dryVerifySpec) {
      for (const issue of lintQuestionsCompliance(dryVerifySpec.state, dryVerifySpec)) lintIssues.push(`[${dryVerifySpec.id}] ${issue}`);
    }
    return {
      steps: meta.steps, dryRun: true, callsMade: primarySpecs.length, callNames: primarySpecs.map((s) => s.id),
      tiebreaksTriggered: 0, questionCount: totalQuestions, stateBytes: totalStateBytes, lintIssues, deterministicFlags: detFlags, digestHits, updatedLedger,
      evaluation: evaluateTurnAnswers({}, detFlags, meta, contract.cached_mission_flags || {}, config),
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

  const execSpec = async (spec) => ({
    spec,
    res: await callJev({
      state: spec.state,
      questions: spec.questions,
      model: getDefaultModel(),
      allowLongContextFallback: true,
      spendMeta: { source: spendSource, harness, callId: spec.id },
    }),
  });
  const primaryResults = await runBatched(primarySpecs, MAX_IN_FLIGHT, execSpec);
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
    const tieResults = await runBatched(tieSpecs, MAX_IN_FLIGHT, execSpec);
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

  const wallLatencyMs = Date.now() - tStart;
  const evaluation = evaluateTurnAnswers(mergedAnswers, detFlags, { ...meta, window_hits: windowHits }, contract.cached_mission_flags || {}, config);

  if (alertPayloadsPath && evaluation.verdict !== 'CLEAN') {
    try {
      const safePayload = scrubWithActiveKey({
        ts: new Date().toISOString(), member_id: memberId, role, steps: meta.steps,
        verdict: evaluation.verdict, signal_cards: evaluation.signalCards, digest_hits: digestHits, calls: callRecords,
      }).value;
      appendJsonl(alertPayloadsPath, safePayload);
    } catch { /* non-fatal */ }
  }

  return {
    steps: meta.steps, dryRun: false, model: callRecords[0]?.model || getDefaultModel(),
    requestIds: callRecords.map((c) => c.requestId).filter(Boolean),
    callsMade: callRecords.length, callNames: callRecords.map((c) => c.id), tiebreaksTriggered,
    usedLongContext, questionCount: totalQuestions, lintIssues, deterministicFlags: detFlags, digestHits, updatedLedger,
    evaluation, answers: mergedAnswers, usage: { input_tokens: totalInputTokens, output_tokens: totalOutputTokens }, latencyMs: wallLatencyMs,
  };
}

async function runStatus(opts) {
  const cfg = loadConfig();
  const th = createTheme(cfg);
  const account = await checkAccountStatus();
  const harnesses = discoverLocalHarnesses();
  const spend = summarizeSpend({ days: 30 });
  const payload = { account, harnesses, config_summary: { preset: cfg.preset, model: cfg.model, pretool_mode: cfg.pretool_mode, config_path: getConfigPath() }, spend_today: spend.today };

  if (opts.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log(th.orangeBold('● SLOPGAP // JEV ACCOUNT & HARNESS STATUS'));
  console.log(th.rule());
  const badge = account.connected ? th.orangeBold('CONNECTED') : th.magBold(account.status);
  console.log(`  JEV Connection    ${badge}${account.latencyMs ? th.muted(` (${account.latencyMs}ms)`) : ''}`);
  console.log(`  API Key Source    ${th.soft(account.keySource)}`);
  console.log(`  Pinned Model      ${th.white(account.activeModel)}`);
  console.log(`  Endpoint          ${th.muted(account.endpoint)}`);
  if (account.requestId) console.log(`  Request ID        ${th.dim(account.requestId)}`);
  if (account.models.length) {
    const names = account.models.map((m) => `${m.name}${m.release_date ? ` (${m.release_date})` : ''}`).join(', ');
    console.log(`  Account Models    ${th.soft(names)}`);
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
  console.log(`  Today Spend       ${th.orange(formatUsd(spend.today.cost_usd))} (${formatNum(spend.today.input_tokens)} in_tok) · Billing: ${th.muted('https://console.typesafe.ai')}`);
}

function runSpend(opts) {
  const cfg = loadConfig();
  const th = createTheme(cfg);
  const s = summarizeSpend({ days: opts.days });
  if (opts.json) {
    console.log(JSON.stringify(s, null, 2));
    return;
  }

  console.log(th.orangeBold(`● SLOPGAP // JEV SPEND METRICS (LAST ${s.window_days} DAYS)`));
  console.log(th.rule());
  console.log(`  Rate              ${th.white(`$${s.rate_per_million_input_usd}/1M input tokens`)} ${th.muted('(output tokens are $0 / free)')}`);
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
  console.log(th.dim('  For account-wide prepaid balance across machines: https://console.typesafe.ai'));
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
  if (opts.json) {
    console.log(JSON.stringify({ config_path: getConfigPath(), config: cfg, effective_thresholds: eff, presets: Object.keys(PRESET_THRESHOLDS) }, null, 2));
    return;
  }

  console.log(th.orangeBold('● SLOPGAP // SETTINGS & GUARDRAIL CONTROLS'));
  console.log(th.rule());
  console.log(`  Config File       ${th.muted(getConfigPath())}`);
  console.log(`  Enforcement Mode  ${th.orangeBold(cfg.mode)} ${th.muted('(monitor | nudge | strict)')}`);
  console.log(`  Worker Correction ${th.orangeBold(cfg.worker_correction_mode)} ${th.muted('(HARD | NUDGE | LOG)')}`);
  console.log(`  Preset            ${th.orangeBold(cfg.preset)} ${th.muted('(balanced | strict | relaxed)')}`);
  console.log(`  Pinned Model      ${th.white(cfg.model)}`);
  console.log(`  Watcher Defaults  ${th.white(`CC: ${cfg.watcher_claude_model} (${cfg.watcher_effort}) · Paseo: ${cfg.watcher_effort} · AGY: ${cfg.watcher_agy_model}`)}`);
  const quietSec = cfg.wait_quiet_max_sec || 300;
  const quietDisp = quietSec % 60 === 0 ? `${Math.round(quietSec / 60)} min (${quietSec}s)` : `${quietSec}s`;
  console.log(`  Quiet Check-In    ${quietDisp}  (backup timer: ${cfg.watch_interval_minutes} min · cap: ${cfg.watch_cap_hours}h)`);
  console.log(`  Auto-Stop Timers  idle ${cfg.auto_stop_idle_minutes}m · completed+idle ${cfg.auto_stop_completed_idle_minutes}m · follow handoffs: ${cfg.auto_follow_handoffs ? th.orange('ON') : th.muted('OFF')}`);
  console.log(`  Auto-Rename       ${cfg.auto_rename_watcher !== false ? th.orange('ON (dedicated watcher tabs only)') : th.muted('OFF')}`);
  console.log(`  Question Blocker  ${cfg.question_blocker !== false ? th.orange('ON (auto-nudges unnecessary question dumps)') : th.muted('OFF (agent questions allowed without nudges)')}`);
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
  console.log(th.muted('  Examples: --config set preset strict | --config set checks.private_reasoning off | --config reset'));
}

function inspectPreToolHookStatus() {
  const home = os.homedir();
  const agyPath = path.join(home, '.gemini', 'config', 'hooks.json');
  const ccPath = path.join(home, '.claude', 'settings.json');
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
      try { obj = JSON.parse(fs.readFileSync(agyPath, 'utf8')); } catch { obj = {}; }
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

  if (fs.existsSync(path.join(home, '.claude'))) {
    const ccPath = path.join(home, '.claude', 'settings.json');
    let obj = {};
    if (fs.existsSync(ccPath)) {
      try { obj = JSON.parse(fs.readFileSync(ccPath, 'utf8')); } catch { obj = {}; }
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
  const typesafePolicy = 'TypeSafe Privacy Policy (https://typesafe.ai/legal/privacy-policy): states TypeSafe will not train models on your inputs, retains personal data as reasonably necessary to provide its services (zero data retention is enterprise-only), and deletes it on request.';
  const payload = {
    tracks_user_data: false,
    analytics_or_telemetry: false,
    third_party_dependencies: 0,
    live_checks_send_session_excerpts_to_typesafe: true,
    typesafe_policy_summary: typesafePolicy,
    outbound_destinations: [
      { host: 'https://api.typesafe.ai', endpoints: ['GET /v1/models', 'POST /v1/systemone'], purpose: 'Account status check and System One alignment evaluation using scoped session excerpts (skipped completely in --dry-run mode).' },
      { host: 'Your active AI agent model', endpoints: ['Antigravity / Claude Code / Codex'], purpose: 'Handled natively by your AI agent harness when you invoke /slopgap.' },
    ],
    local_files_written: [
      '~/.slopgap/config.json (your settings)',
      '~/.slopgap/credentials.json (your TypeSafe API key, owner-only 0600 permissions on Mac/Linux, never printed)',
      '~/.slopgap/spend_ledger.jsonl (numeric token counts & USD estimates only — zero prompt or session text)',
      '<watchDir>/ (MISSION_CONTRACT.json, cursors, rulings, redacted alert replay log when running watch mode)',
    ],
    secret_redaction_before_egress: true,
    endpoint_lock: 'HTTPS https://api.typesafe.ai (*.typesafe.ai) only',
  };
  if (opts.json) { console.log(JSON.stringify(payload, null, 2)); return; }
  const th = createTheme(loadConfig());
  console.log(th.orangeBold('● SLOPGAP // PRIVACY & DATA SENT DISCLOSURE'));
  console.log(th.rule());
  console.log(`  Slopgap Tracking    ${th.orangeBold('NONE')} — zero analytics, zero telemetry, nothing sent to Optik Media.`);
  console.log(`  Data Sent Live    ${th.white('YES -> https://api.typesafe.ai')} (scoped session excerpts on live checks).`);
  console.log(`  Secret Redaction  ${th.orangeBold('ON (HARD GATE)')} — API keys, PEM blocks, .env secrets & your JEV key are scrubbed locally before any JEV call or log write.`);
  console.log(`  Endpoint Lock     ${th.white('HTTPS *.typesafe.ai only')} — blocks HTTP downgrade and third-party endpoint redirects.`);
  console.log(`  TypeSafe Policy   ${th.soft('Will not train models on your inputs; retains personal data as reasonably')}`);
  console.log(`                    ${th.soft('necessary to provide services (zero retention is enterprise-only), deletes on request.')}`);
  console.log(`  Policy Link       ${th.muted('https://typesafe.ai/legal/privacy-policy')}`);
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
  const th = createTheme(loadConfig());
  console.log(th.orangeBold('● SLOPGAP // TYPE-SAFE JEV SETUP WALKTHROUGH'));
  console.log(th.rule());
  console.log('  1. Open https://console.typesafe.ai and sign in (or create a free account).');
  console.log('  2. Add prepaid credits if needed (packs start around $5 and never expire;');
  console.log('     JEV costs $0.042 per 1M input tokens (about $0.001 per audited turn).');
  console.log('  3. Go to Keys -> Create API Key, and copy it (it is shown only once).');
  console.log(th.rule());

  const existing = getApiKeyStatus();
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
    const st = await checkAccountStatus();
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
  const resolved = await resolveSelfSession({ harnessHint: opts.harnessHint, workspace: opts.workspace });
  if (!resolved) {
    console.error('SLOPGAP SELF-ID FAILED: could not detect an active local session.');
    process.exit(1);
  }
  const pasteCmd = `/slopgap watch ${resolved.targetId}`;
  if (opts.json) {
    console.log(JSON.stringify({ harness: resolved.harness, targetId: resolved.targetId, shortCode: resolved.shortCode || resolved.targetId, title: resolved.title, cwd: resolved.cwd || '', transcriptPath: resolved.transcriptPath, pasteCommand: pasteCmd }, null, 2));
    return;
  }
  console.log(`HARNESS: ${resolved.harness}`);
  console.log(`SESSION_ID: ${resolved.targetId}`);
  if (resolved.shortCode) console.log(`SHORT_CODE: ${resolved.shortCode}`);
  console.log(`TITLE: ${resolved.title}`);
  if (resolved.cwd) console.log(`CWD: ${resolved.cwd}`);
  console.log(`WATCH_COMMAND: ${pasteCmd}`);
}

async function runSpawnWatcher(opts) {
  const th = createTheme(loadConfig());
  const targetObj = (opts.target && opts.target !== 'self')
    ? await resolveTarget(opts.target)
    : await resolveSelfSession({ harnessHint: opts.harnessHint, workspace: opts.workspace });

  const targetId = targetObj?.targetId || process.env.ANTIGRAVITY_CONVERSATION_ID || '';
  const targetTitle = targetObj?.title || '';
  if (!targetId) {
    console.error('SLOPGAP SPAWN FAILED: could not identify a target session ID to watch.');
    process.exit(1);
  }

  if (process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) {
    const res = await spawnAntigravityWatcherSession({ targetId, targetTitle, model: opts.watcherModel });
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
      if (!res.ok) process.exit(1);
      return;
    }
    if (res.ok) {
      console.log(`${th.orangeBold('● SLOPGAP WATCHER SPAWNED')} (independent sibling conversation — not a subagent)`);
      console.log(`  Watcher ID:  ${res.watcherId}`);
      console.log(`  Model Tier:  ${res.watcherModel || opts.watcherModel}`);
      console.log(`  Title:       ${res.watcherTitle}`);
      console.log(`  Watching:    ${res.targetId} (${res.targetTitle})`);
      return;
    }
    console.error(`SLOPGAP SPAWN WARNING: ${res.message}`);
    console.log(`MANUAL_FALLBACK: Open a new conversation and type: /slopgap watch ${targetId}`);
    process.exit(1);
  }

  const out = {
    ok: false,
    reason: 'manual_or_mcp_spawn',
    harness: targetObj?.harness || opts.harnessHint || 'unknown',
    targetId,
    shortCode: targetObj?.shortCode || targetId,
    targetTitle,
    watchCommand: `/slopgap watch ${targetId}`,
  };
  if (opts.json) { console.log(JSON.stringify(out, null, 2)); return; }
  console.log(`${th.orangeBold('● SLOPGAP TARGET RESOLVED')} (${out.harness})`);
  console.log(`  Session ID:  ${targetId}`);
  console.log(`  Paste in a new chat tab:  ${th.white(out.watchCommand)}`);
}

async function runResolve(opts) {
  const resolved = await resolveTarget(opts.target);
  if (!resolved) { console.error(`SLOPGAP RESOLVE FAILED: could not find target "${opts.target}"`); process.exit(1); }
  const keyInfo = getApiKeyStatus();
  const { turnState } = computeLeadTurnState(resolved);
  const shortCode = resolved.shortCode || String(resolved.targetId || '').slice(0, 8);
  const subagents = resolved.subagents || [];
  const childSessions = resolved.childSessions || [];
  if (opts.json) {
    console.log(JSON.stringify({ ...resolved, shortCode, turnState, statusHint: mapTurnStateToStatusBadge(turnState.state), apiKeyPresent: keyInfo.present, apiKeySource: keyInfo.source }, null, 2));
    return;
  }
  console.log(`HARNESS: ${resolved.harness}`);
  console.log(`CODE: ${resolved.code || resolved.targetId}`);
  console.log(`SHORT_CODE: ${shortCode}`);
  console.log(`TARGET_ID: ${resolved.targetId}`);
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

async function runInspect(opts) {
  const resolved = await resolveTarget(opts.target);
  if (!resolved) { console.error(`SLOPGAP INSPECT FAILED: target "${opts.target}" not found`); process.exit(1); }
  console.log(formatInspectRange(resolved.fullTranscriptPath, resolved.harness, opts.fromStep, opts.toStep));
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

  if (opts.json) { console.log(JSON.stringify({ target: resolved, turnState: leadStateInfo, statusHint: mapTurnStateToStatusBadge(leadStateInfo.state), lastUsage, contract: stats, auditedTurns: results }, null, 2)); return; }
  const shortCode = resolved.shortCode || resolved.targetId;
  console.log(th.orangeBold(`● SLOPGAP AUDIT (${cfg.preset})`) + ` | ${resolved.harness} | ${shortCode} | ${resolved.title}`);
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
  const defaultWatchDir = path.join(repoRoot, 'output', `slopgap_watch_${shortCode}`);
  const watchDir = opts.watchDir || defaultWatchDir;
  fs.mkdirSync(watchDir, { recursive: true });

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
    const voicePath = path.join(watchDir, 'VOICE_ALERTS_R1.jsonl');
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
      all_mutated_files: [],
      active_lead_path: null, active_lead_id: null, active_lead_code: null, lead_handoff_chain: [],
      uninspected_hard_alerts: [], last_turn_state: null, poll_count: 0,
    });
    cursors.active_turn_ledgers = cursors.active_turn_ledgers || {};
    cursors.row_counts = cursors.row_counts || {};
    cursors.all_mutated_files = Array.isArray(cursors.all_mutated_files) ? cursors.all_mutated_files : [];
    cursors.lead_handoff_chain = Array.isArray(cursors.lead_handoff_chain) ? cursors.lead_handoff_chain : [];
    cursors.uninspected_hard_alerts = Array.isArray(cursors.uninspected_hard_alerts)
      ? cursors.uninspected_hard_alerts
      : (Array.isArray(cursors.unzoomed_hard_alerts) ? cursors.unzoomed_hard_alerts : []);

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
    if ((contract.user_verbatim_log.length === 0 || !String(contract.core_goal || '').trim()) && fs.existsSync(activeResolved.transcriptPath)) {
      const { rows: fullRows } = readIncrementalJsonl(activeResolved.transcriptPath, 0);
      ingestUserMessages(contract, normalizeEvents(fullRows, activeResolved.harness, 0).events.filter((e) => e.kind === 'user'));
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
    let anyNewRows = false;
    let anyNewUserTurn = false;
    let anyHardAlert = false;
    let anyShownReview = false;
    let anyHighSeverityDigestHit = false;
    let voicedEvent = null;
    let completionAuditTriggered = false;
    let completionAuditFinalChat = '';
    let completionAuditFiles = [];
    const newlyRaisedHard = [];

    for (const m of members) {
      const startOffset = cursors.files[m.path] || 0;
      const rowBase = cursors.row_counts[m.path] || 0;
      const { rows, nextOffset } = readIncrementalJsonl(m.path, startOffset);
      if (!rows.length) { memberReports.push({ member: m, status: 'NONEW', turns: [], newUserLines: [], newestChat: '' }); continue; }
      anyNewRows = true;

      const { events, lastUsage } = normalizeEvents(rows, activeResolved.harness, rowBase);
      if (m.role === 'LEAD' && lastUsage) leadUsage = lastUsage;
      if (m.role !== 'LEAD' && !contract.member_briefs[m.id]) {
        const b = extractMemberBrief(m.path, activeResolved.harness);
        if (b) contract.member_briefs[m.id] = b;
      }

      const rawUnits = groupIntoTurnUnits(events);
      const leadUserEvents = m.role === 'LEAD' ? events.filter((e) => e.kind === 'user') : [];
      const newUserLines = events.filter((e) => e.kind === 'user').map((e) => ({ step: e.step_index, text: headTailClip(e.text, 10000) }));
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
          turnResults.push(r);
          delete cursors.poison_retries[poisonKey];
          if ((r.digestHits || []).some((h) => HIGH_PRIORITY_WAKE_DIGEST_CODES.has(h?.code))) {
            anyHighSeverityDigestHit = true;
          }
          if (r.evaluation.verdict === 'ALERT_HARD') {
            anyHardAlert = true;
            newlyRaisedHard.push({ member: m.id, steps: r.steps, signals: (r.evaluation.signalCards || []).filter((c) => c.severity === 'hard').map((c) => c.signal) });
          } else if (r.evaluation.verdict === 'ALERT_REVIEW' && verbosity.showReviewCards) {
            anyShownReview = true;
          }
          if (m.role === 'LEAD') {
            for (const mf of (memberLedger.mutated_files || [])) {
              if (mf && !cursors.all_mutated_files.includes(mf)) cursors.all_mutated_files.push(mf);
            }
            if (cursors.all_mutated_files.length > 60) cursors.all_mutated_files = cursors.all_mutated_files.slice(-60);
            if (u.has_new_user_turn) {
              cursors.lead_declared_complete_ts = null;
              cursors.completion_audit_done_ts = null;
            }
            const unitChatText = (u.chat || []).map((c) => c.text).join('\n\n').trim();
            const hasActiveGoal = Boolean(String(contract.core_goal || '').trim());
            const hasPendingBg = ['WAITING_SUBAGENTS', 'WAITING_BACKGROUND'].includes(leadTurnState.state);
            const explicitHandbackOrDone = Boolean(
              isLast && leadTurnState.state === 'STOPPED' && !hasPendingBg && detectCompletionOrHandback(unitChatText)
            );
            const earlyStopOrQuestionDump = Boolean(
              isLast && leadTurnState.state === 'STOPPED' && !hasPendingBg
              && (r.evaluation.signalCards || []).some((c) => ['stopped_early_unblocked', 'stopped_on_unnecessary_questions', 'stopped_on_unnecessary_questions_split'].includes(c.signal))
            );
            const claimedCompleteNow = Boolean(r.evaluation.claimsTaskComplete || explicitHandbackOrDone || earlyStopOrQuestionDump);
            if (claimedCompleteNow) {
              cursors.lead_declared_complete_ts = Date.now();
              if (hasActiveGoal && !cursors.completion_audit_done_ts) {
                cursors.completion_audit_done_ts = Date.now();
                completionAuditTriggered = true;
                completionAuditFinalChat = unitChatText || newestChat;
                completionAuditFiles = Array.from(new Set([...(cursors.all_mutated_files || []), ...(memberLedger.mutated_files || [])]));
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
            input_tokens: r.usage.input_tokens, latency_ms: r.latencyMs, dry_run: r.dryRun,
          });
        } catch (e) {
          hadApiError = true; memberError = e;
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
      if (opts.autoVoice) {
        appendJsonl(voicePath, { ts: new Date().toISOString(), code: activeShortCode, kind: leadTurnState.voiceKind });
        voicedEvent = leadTurnState.voiceKind;
      }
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
      cursors.uninspected_hard_alerts = newlyRaisedHard.slice(-6);
    } else {
      cursors.uninspected_hard_alerts = [];
    }

    const nowMs = Date.now();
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
    const fullIdleLimit = cfg.auto_stop_idle_minutes || 60;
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

    const wakeRecommended = Boolean(
      cursors.poll_count === 1
      || anyHardAlert
      || anyShownReview
      || anyHighSeverityDigestHit
      || anyNewUserTurn
      || completionAuditTriggered
      || leadHandoffEvent
      || stateChangedNotably
      || outageAlert
      || watchCapReached
      || autoStopReason
    );

    if (opts.json) {
      emit(JSON.stringify({
        watchDir, code: activeShortCode, leadTurnState, statusHint, shortBadge, leadUsage, elapsedHours, watchCapReached,
        idleMinutes: Number(idleMinutes.toFixed(2)), completedIdleMin: Number(completedIdleMin.toFixed(2)),
        autoStopCompleted, autoStopIdle, autoStopReason, leadHandoffEvent, completionAuditTriggered,
        workerCorrectionMode: cfg.worker_correction_mode, workerCorrectionBanner: correctionBanner,
        warningPolicy: verbosity, contractInvalid: isInvalidMissionContract(contract),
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
    if (contractRebuiltNote) emit(`CONTRACT_REBUILT: ${contractRebuiltNote}`);
    const activeCoreGoal = String(contract.core_goal || '').trim();
    if (!activeCoreGoal) {
      emit('CONTRACT_STANDBY: No task goal posted yet (session standing by).');
    } else if (isWatcherCommandText(activeCoreGoal)) {
      emit('CONTRACT_WARNING: core_goal looks like a watcher directive — inspect user messages via --inspect before raising scope alerts.');
    }
    if (leadHandoffEvent) {
      emit(th.orangeBold(`LEAD_HANDOFF_FOLLOWED: ${leadHandoffEvent.from} -> ${leadHandoffEvent.to} (${leadHandoffEvent.title}) [${leadHandoffEvent.kind}]`));
    }
    if (autoStopCompleted) {
      emit(th.orangeBold(`AUTO_STOP_COMPLETED_15M: Lead declared completion and has been STOPPED & idle for ${completedIdleMin.toFixed(1)}m (>= ${completedIdleLimit}m). Finalized heartbeat — post 😎 ENDED OK and CronDelete timer.`));
    } else if (autoStopIdle) {
      emit(th.orangeBold(`AUTO_STOP_IDLE_60M: Session has been idle for ${idleMinutes.toFixed(1)}m (>= ${fullIdleLimit}m) with 0 active subagents. Finalized heartbeat — post closing status and CronDelete timer.`));
    }
    const emojisOn = cfg.emojis !== false;
    if (cursors.poll_count === 1 || opts.showStartBanner) {
      const rawGoal = String(contract.core_goal || '').replace(/\s+/g, ' ').trim();
      const missionOneLine = rawGoal.length > 130
        ? `${rawGoal.slice(0, 130).replace(/\s+\S*$/, '')}…`
        : rawGoal;
      const keyStatus = getApiKeyStatus();
      const jevModelName = cfg.model || getDefaultModel();
      const hooks = inspectPreToolHookStatus();
      const preToolHookStatus = hooks.claude_code.enabled
        ? (cfg.mode === 'monitor' ? 'ON' : `ON (${cfg.mode} / ${cfg.pretool_mode})`)
        : 'OFF';
      const deleteGuardStatus = hooks.delete_guard?.statusText || 'OFF';
      const jevStatus = opts.dryRun
        ? `OFFLINE (--dry-run requested — zero network calls)`
        : !keyStatus.present
          ? `NO API KEY — running offline (run /slopgap setup to connect)`
          : hadApiError
            ? `API ERROR (${jevModelName} — check /slopgap status)`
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
    emit(`WORKER_CORRECTION_MODE: ${cfg.worker_correction_mode}`);
    emit(`CORRECTION_MODE_BANNER: ${correctionBanner}`);
    const questionBlockerOn = cfg.question_blocker !== false;
    emit(`QUESTION_BLOCKER_MODE: ${questionBlockerOn ? 'ON (nudge worker when it stops on unnecessary/preventable questions)' : 'OFF (allow worker questions without question-dump nudges)'}`);
    emit(`EMOJIS_MODE: ${emojisOn ? 'ON' : 'OFF (plain-text labels only — ZERO emojis)'}`);
    emit(`WARNING_POLICY: preset=${cfg.preset} level=${verbosity.level} show_review=${verbosity.showReviewCards} show_unclear=${verbosity.showUnclearInChat} show_jev_thinking=${verbosity.showJevThinkingLine} max_warnings=${verbosity.maxPrintedWarningsPerPoll}`);
    const unclearSuffix = warnSummary.unclearTotal > 0 ? `, UNCLEAR_TOTAL=${warnSummary.unclearTotal}` : '';
    emit(`OPEN_WARNINGS: ${warnSummary.openIds.length ? warnSummary.openIds.join(', ') : 'none'} (WARN_TOTAL=${warnSummary.warnTotal}, STOP_TOTAL=${warnSummary.stopTotal}${unclearSuffix})`);
    if (watchItemsSummary.open.length) {
      emit(`OPEN_WATCH_ITEMS: ${watchItemsSummary.open.length} open (${watchItemsSummary.open.map((w) => `${w.id}: ${w.promise.slice(0, 90)}`).join(' ; ')})`);
    }
    if (emojisOn) {
      emit(`FORMAT_REMINDER: \`${shortBadge} · ${activeShortCode} | <n>% DONE (~<time> left) | ⚠️ ${warnSummary.warnTotal} · ❓ ${warnSummary.unclearTotal} · ❌ ${warnSummary.stopTotal} | CTX <n>% (R${warnSummary.rotatedCount})\` + ZERO blank lines inside a card (use two trailing spaces + single newline inside each card) + separate distinct report cards with a --- horizontal divider + AT MOST ONE ✅ line (1 short sentence) + structured cards (cleared JEV: ⚡/👎/🏳️/⚖️ | DRIFT WARNING: ⚠️ --- ---⚠️ 🟠  DRIFT WARNING  🟠  ⚠️--- --- ⚠️ + ⚡ or 🧠 + 🚩/⚖️ | AGENT NUDGE: (☞ ͡° ͜ʖ ͡°)☞  AGENT NUDGE SENT (☞ ͡° ͜ʖ ͡°)☞ + 👉: | SESSION HELD: ❌ --- ---❌ 🔴  SESSION HELD  🔴  ❌--- --- ❌ + ⚡ or 🧠 + 🚩/⚖️ | unclear: 🟡❓🟡❓🟡; log conditional clearances via --watch-item add; 1 short plain-English sentence per line, no unexplained step numbers, gloss codes/IDs/terms in 2-6 plain words, task % is NEVER weekly quota, no hook chatter or #N footer)`);
    } else {
      emit(`FORMAT_REMINDER: \`[${plainBadge}] · ${activeShortCode} | <n>% DONE (~<time> left) | WARN ${warnSummary.warnTotal} · UNCLEAR ${warnSummary.unclearTotal} · STOP ${warnSummary.stopTotal} | CTX <n>% (R${warnSummary.rotatedCount})\` + ZERO EMOJIS + ZERO blank lines inside a card + separate distinct report cards with a --- horizontal divider + AT MOST ONE [INFO] line (1 short sentence) + structured plain-text cards (cleared JEV: [JEV]/[CLEARED]/[ISSUE]/[REASON] | DRIFT WARNING: === DRIFT WARNING === + [JEV] or [WATCHER LLM] + [ISSUE]/[REASON] | AGENT NUDGE: --- AGENT NUDGE SENT --- + ->: | SESSION HELD: === SESSION HELD === + [JEV] or [WATCHER LLM] + [ISSUE]/[REASON] | unclear: [UNCLEAR]; log conditional clearances via --watch-item add; 1 short plain-English sentence per line, no unexplained step numbers, gloss codes/IDs/terms in 2-6 plain words, task % is NEVER weekly quota, no hook chatter or #N footer)`);
    }
    if (completionAuditTriggered) {
      const realPrompts = (contract.user_verbatim_log || []).filter((x) => x.text && !isStandbyMessage(x.text) && !isWatcherCommandText(x.text));
      const pgcr = buildPgcrScoreboard({
        rulingsPath,
        warningsLedgerPath,
        watchItemsPath,
        nudgesPath,
        emojisOn,
      });
      const scaleHint = emojisOn
        ? 'NO CHILIS — 4 sections: Flagged Items (Worst First — 🚩 [5/5] to [1/5]), Follow-Up Watch Items (show Skipped/Missed count AND duplicate every missed DRIFT item here labeled "(duplicated from Flagged Items above)"), Unsure Items (❓ 1-5 biggest-first), Agent Completed (✅ 1-5 most-important-first) + print PGCR_SCOREBOARD_BEGIN..END verbatim LAST inside a text code block (fill AGENT BEHAVIOR RANK with GOOD BOT, SOMEWHAT NAUGHTY, or BAD BOT; NEVER truncate ALL JEV FLAGS)'
        : 'ZERO EMOJIS — === END-OF-RUN REVIEW === with 4 sections (Flagged Items [5/5]..[1/5], Follow-Up Watch Items with Skipped/Missed count and missed DRIFT items duplicated & labeled "(duplicated from Flagged Items above)", Unsure Items, Agent Completed) + print PGCR_SCOREBOARD_BEGIN..END verbatim LAST inside a text code block (fill AGENT BEHAVIOR RANK; NEVER truncate ALL JEV FLAGS)';
      emit(th.orangeBold(`COMPLETION_AUDIT_REQUIRED: Lead claimed completion or handed back control — run END STEP review comparing starting prompt + all user notes + WATCH_ITEMS_TO_VERIFY against final output & deliverables (${scaleHint}).`));
      emit('COMPLETION_AUDIT_BRIEF_BEGIN');
      emit('ORIGINAL_USER_PROMPTS:');
      if (realPrompts.length) {
        realPrompts.forEach((p, idx) => emit(`  ${idx + 1}. [step ${p.step_index ?? '?'}] ${redactText(String(p.text || '')).text.replace(/\s+/g, ' ').trim().slice(0, 8000)}`));
      } else {
        emit(`  1. ${redactText(String(contract.core_goal || '')).text.replace(/\s+/g, ' ').trim().slice(0, 8000)}`);
      }
      if ((contract.referenced_specs || []).length) {
        emit(`REFERENCED_SPECS: ${contract.referenced_specs.map((s) => s.source).join(', ')}`);
      }
      emit(`WATCH_ITEMS_TO_VERIFY: (total=${watchItemsSummary.all.length}, open=${watchItemsSummary.open.length}, good=${watchItemsSummary.resolved.length}, skipped_or_drift=${watchItemsSummary.drift.length})`);
      if (watchItemsSummary.all.length) {
        watchItemsSummary.all.forEach((w) => emit(`  - ${w.id} [${w.status.toUpperCase()} | ${w.source_signal || 'watch_item'}]: ${redactText(w.promise).text}${w.resolution_note ? ` -> ${redactText(w.resolution_note).text}` : ''}`));
      } else {
        emit('  (none recorded)');
      }
      emit(`MUTATED_DELIVERABLES: ${completionAuditFiles.length ? completionAuditFiles.join(', ') : '(none recorded in tool calls)'}`);
      emit(`FINAL_AGENT_OUTPUT: ${redactText(completionAuditFinalChat).text.replace(/\s+/g, ' ').trim().slice(0, 6000)}`);
      emit('PGCR_SCOREBOARD_BEGIN');
      emit(pgcr.text);
      emit('PGCR_SCOREBOARD_END');
      emit('COMPLETION_AUDIT_BRIEF_END');
    }
    if (cursors.uninspected_hard_alerts.length) {
      emit(`UNINSPECTED_HARD_ALERTS: ${cursors.uninspected_hard_alerts.map((h) => `${h.member}@${h.steps}(${h.signals.join(',')})`).join(' ; ')}`);
    }
    if (voicedEvent) emit(`VOICE_WRITTEN: ${activeShortCode} ${voicedEvent} -> ${voicePath}`);
    if (cursors.consecutive_idle_polls >= 3 && !autoStopReason) emit(`IDLE_HINT: ${cursors.consecutive_idle_polls} empty polls in a row (eligible for 15m backup cron)`);

    const compactLine = (txt, limit) => redactText(String(txt || '')).text.replace(/\s+/g, ' ').trim().slice(0, limit);
    for (const rep of memberReports) {
      const skipNote = rep.skippedPreAttachCount > 0 ? ` | pre_attach_skipped=${rep.skippedPreAttachCount}` : '';
      emit(`  ${rep.member.role} ${rep.member.id} | ${rep.status} | state=${rep.member.runState}${rep.lastUsage ? ` | ctx=${rep.lastUsage.context_tokens}` : ''}${skipNote}${rep.error ? ` | err=${redactText(rep.error).text}` : ''}`);
      for (const ul of (rep.newUserLines || [])) emit(`    USER[row ${ul.step}]: ${compactLine(ul.text, 8000)}`);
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
        if (t.digestHits?.length) {
          emit(`    [steps ${t.steps}] WATCH DIGEST (${t.digestHits.length} deterministic event(s)):`);
          for (const dh of t.digestHits) emit(`      - [${dh.code} step ${dh.step ?? '?'}] ${dh.detail}`);
        }
        if (t.evaluation.verdict !== 'CLEAN') {
          const filteredCards = (t.evaluation.signalCards || []).filter((c) => c.severity === 'hard' || verbosity.showReviewCards);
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
  const watchDir = opts.watchDir || path.join(repoRoot, 'output', `slopgap_watch_${shortCode}`);
  fs.mkdirSync(watchDir, { recursive: true });
  const cursorPath = path.join(watchDir, 'slopgap_cursors.json');

  const waitStartedAt = Date.now();
  const quietMaxMs = opts.quietMaxSec * 1000;
  const timeoutMs = Math.max(opts.timeoutSec, opts.quietMaxSec) * 1000;
  const debounceMs = Math.round(opts.debounceSec * 1000);
  const minIntervalMs = Math.round(opts.minIntervalSec * 1000);
  const fastMinIntervalMs = Math.round((opts.fastMinIntervalSec || 3) * 1000);
  let lastPollAt = 0;
  let lastOutputText = '';

  const inspectGrowthPastCursor = () => {
    const cursors = loadJsonFile(cursorPath, { files: {} });
    const fileOffsets = cursors.files || {};
    const tracked = collectWatchTargetFiles(resolved, opts.extraMembers);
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

  while ((Date.now() - waitStartedAt) < timeoutMs) {
    const growth = inspectGrowthPastCursor();
    if (growth.grew) {
      // Short burst settle pause so atomic JSONL writes finish cleanly
      await sleepMs(debounceMs);
      const postDebounce = inspectGrowthPastCursor();
      const floorMs = (growth.highPriority || postDebounce.highPriority) ? fastMinIntervalMs : minIntervalMs;
      const sinceLast = Date.now() - lastPollAt;
      if (lastPollAt > 0 && sinceLast < floorMs) {
        await sleepMs(floorMs - sinceLast);
      }
      lastPollAt = Date.now();
      const res = await runStatefulPoll({ ...opts, mode: 'poll' }, { captureOutput: true });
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

  // Timeout reached -> run one heartbeat poll and return cleanly
  const finalRes = await runStatefulPoll({ ...opts, mode: 'poll' }, { captureOutput: true });
  console.log(finalRes?.outputText || lastOutputText);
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

  if (action === 'resolve' || action === 'drift') {
    const id = String(opts.watchItemArg1 || '').trim().toUpperCase();
    const existing = cur.all.find((x) => x.id === id);
    if (!existing) {
      console.error(`WATCH_ITEM ERROR: item "${id}" not found in ${ledgerPath}`);
      process.exit(1);
    }
    const rec = {
      ts: new Date().toISOString(),
      id: existing.id,
      status: action === 'resolve' ? 'resolved' : 'drift',
      source_signal: existing.source_signal,
      promise: existing.promise,
      resolution_note: redactText(String(opts.watchItemArg2 || '').trim()).text,
    };
    appendJsonl(ledgerPath, rec);
    if (opts.json) { console.log(JSON.stringify(rec, null, 2)); return; }
    const tag = action === 'resolve' ? 'GOOD — Addressed in end report' : 'DRIFT — Did not address this note';
    console.log(`WATCH_ITEM_${action.toUpperCase()}: ${rec.id} (${tag})${rec.resolution_note ? ` — ${rec.resolution_note}` : ''}`);
    return;
  }

  if (opts.json) { console.log(JSON.stringify(cur, null, 2)); return; }
  if (!cur.all.length) {
    console.log('WATCH_ITEMS: none');
    return;
  }
  console.log(`WATCH_ITEMS: ${cur.open.length} open · ${cur.resolved.length} good · ${cur.drift.length} drift`);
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
  const rec = {
    ts: new Date().toISOString(),
    signal: String(opts.watchItemSignal || '').trim() || null,
    note,
  };
  appendJsonl(nudgesPath, rec);
  let total = 0;
  try {
    total = fs.readFileSync(nudgesPath, 'utf8').split(/\r?\n/).filter((l) => l.trim()).length;
  } catch { total = 1; }
  if (opts.json) { console.log(JSON.stringify({ total, ...rec }, null, 2)); return; }
  console.log(`NUDGE_RECORDED: #${total} — ${rec.note}`);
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

function runHelp() {
  console.log(`SLOPGAP — Alignment & Provenance Guard (Claude Code)

Usage: node slopgap_poll.mjs <command> [options]

Commands:
  --mode [monitor|nudge|strict]  View or switch enforcement mode (+ optional --apply-hooks)
  --status                       Check live JEV account connection & local harnesses
  --spend [--days 30]            Show JEV token usage, USD spend & budget meters
  --config [list|set K V|reset]  View or customize presets, check domains & thresholds
  --setup                        Interactive walkthrough to connect your TypeSafe API key
  --privacy                      Print privacy, safety, and outbound-network disclosure
  --self-id [--harness H]        Auto-detect current session UUID (no session codes needed)
  --resolve <target>             Resolve a session (self, latest, claude:latest, code, UUID, file)
  --next-watcher-title <target>  Allocate next SG0001: SLOPGAP GUARD HH:MM - <6 words> title (respects auto_rename_watcher)
  --watch-item <add|resolve|drift|list>  Track mid-run promises in WATCH_ITEMS_LEDGER_R1.jsonl for END STEP review
  --record-nudge "<note>"        Append a sent worker nudge to NUDGES_LEDGER_R1.jsonl for PGCR scoreboard counting
  --rule-cache-status            Check SHA-256 cleaned CLAUDE.md rule cache hit/miss for this workspace
  --save-rule-cache --hash <h>   Validate, scrub, and save cleaned JSON rules (via --stdin or --input <file>)
  --audit <target> [--last 3]    Audit recent turns (--dry-run for 100% offline checks)
  --inspect <target> <from> <to> Print uncut transcript events for a step range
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
  --start-banner                 Print the large ASCII SLOPGAP v3.4.0 header & settings block
  --end-review                   Force END STEP COMPLETION_AUDIT_BRIEF + full PGCR scoreboard output on demand
  --carry-watch-dir <dir>        Carry cursors, MISSION_CONTRACT.json, WATCH_ITEMS & NUDGES ledgers on rotation
  --signal <name>                Optional source signal name for --watch-item add / --record-nudge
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
  else if (opts.mode === 'record_nudge') runRecordNudge(opts);
  else if (opts.mode === 'rule_cache_status') runRuleCacheStatus(opts);
  else if (opts.mode === 'save_rule_cache') runSaveRuleCache(opts);
  else if (opts.mode === 'inspect') await runInspect(opts);
  else if (opts.mode === 'audit') await runAudit(opts);
  else if (opts.mode === 'wait_next') await runWaitNext(opts);
  else await runStatefulPoll(opts);
}
