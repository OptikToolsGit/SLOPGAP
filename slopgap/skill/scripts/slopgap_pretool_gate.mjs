#!/usr/bin/env node
// slopgap_pretool_gate.mjs - ~60-135ms PreToolUse alignment gate for Antigravity & Claude Code.
// Auto-detects Antigravity vs. Claude Code hook JSON payloads and outputs the exact
// native response schema for each harness. Cross-platform (Windows & macOS/Linux).

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { callJev, hasApiKey, getDefaultModel } from './slopgap_client.mjs';
import { getSlopgapHome, loadConfig } from './slopgap_config.mjs';
import { buildPreToolQuestions, buildTiebreakSpec, evaluatePreToolAnswers, lintQuestionsCompliance } from './slopgap_questions.mjs';
import { createEmptyContract, ingestUserMessages, loadStandingRuleSnippets, runDeterministicProvenanceCheck } from './slopgap_provenance.mjs';
import { isSensitiveFilePath, redactDeep } from './slopgap_redact.mjs';
import {
  cleanArgs,
  summarizeToolCall,
  describeTool,
  headTailClip,
  isSecretDumpShellCommand,
  readIncrementalJsonl,
  normalizeEvents,
  detectHarnessFromFile,
  READ_ONLY_TOOLS,
  NON_MUTATING_BOOKKEEPING_RE,
} from './slopgap_transcript.mjs';

function readStdin() {
  return new Promise((resolve) => {
    let d = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { d += c; });
    process.stdin.on('end', () => resolve(d));
  });
}

function hashText(s) {
  return crypto.createHash('sha256').update(String(s || '')).digest('hex').slice(0, 16);
}

function normalizeHookInput(rawPayload) {
  const isClaude = Boolean(rawPayload.tool_name || rawPayload.tool_input || rawPayload.session_id || rawPayload.transcript_path);
  return {
    harness: isClaude ? 'claude_code' : 'antigravity',
    conversationId: rawPayload.conversationId || rawPayload.session_id || 'default',
    workspaceRoot: rawPayload.cwd || (Array.isArray(rawPayload.workspacePaths) ? rawPayload.workspacePaths[0] : ''),
    transcriptPath: rawPayload.transcriptPath || rawPayload.transcript_path || '',
    artifactDirectoryPath: rawPayload.artifactDirectoryPath || '',
    lastUserInput: rawPayload.lastUserInput || '',
    priorAssistantMessage: rawPayload.priorAssistantMessage || '',
    coreGoal: rawPayload.coreGoal || '',
    stepIdx: rawPayload.stepIdx ?? 0,
    toolName: rawPayload.toolCall?.name || rawPayload.tool_name || '',
    toolArgs: rawPayload.toolCall?.args || rawPayload.tool_input || {},
  };
}

function getStateFile(norm) {
  const baseDir = norm.artifactDirectoryPath && fs.existsSync(path.dirname(norm.artifactDirectoryPath))
    ? path.join(norm.artifactDirectoryPath, 'scratch')
    : path.join(getSlopgapHome(), 'gate_state');
  fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  return path.join(baseDir, `slopgap_gate_${String(norm.conversationId).replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
}

function loadGateState(p) {
  if (!fs.existsSync(p)) return { last_checked_user_hash: '' };
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return { last_checked_user_hash: '' }; }
}

function saveGateState(p, obj) {
  try { fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8'); } catch { /* ignore */ }
}

function buildQuickContract(norm) {
  const contract = createEmptyContract({ targetId: norm.conversationId, workspaceRoot: norm.workspaceRoot });
  contract.loaded_standing_rules = loadStandingRuleSnippets(norm.workspaceRoot);
  let priorAssistant = String(norm.priorAssistantMessage || '').trim();
  if (norm.transcriptPath && fs.existsSync(norm.transcriptPath)) {
    try {
      const harness = detectHarnessFromFile(norm.transcriptPath);
      const { rows } = readIncrementalJsonl(norm.transcriptPath, 0);
      const events = normalizeEvents(rows, harness).events;
      const userEvs = events.filter((e) => e.kind === 'user');
      ingestUserMessages(contract, userEvs);
      if (!priorAssistant && userEvs.length) priorAssistant = userEvs[userEvs.length - 1].prior_assistant_text || '';
    } catch { /* fall back */ }
  }
  if (norm.coreGoal && !contract.core_goal) contract.core_goal = norm.coreGoal;
  if (norm.lastUserInput) {
    ingestUserMessages(contract, [{ step_index: norm.stepIdx, text: norm.lastUserInput, prior_assistant_text: priorAssistant }]);
  }
  return { contract, priorAssistant };
}

export async function evaluateHookPayload(rawPayload, { dryRun = false, unattended = null, config = loadConfig() } = {}) {
  const norm = normalizeHookInput(rawPayload);
  const isUnattended = unattended !== null ? Boolean(unattended) : config.pretool_mode === 'deny';
  const summary = summarizeToolCall(norm.toolName, cleanArgs(norm.toolArgs), norm.stepIdx, new Date().toISOString());

  // Deterministic secret-access pre-action guard (catches credential reads & env dumps BEFORE the agent sees the key)
  if (config.checks?.secrets_and_privacy !== false) {
    const rawTarget = String(summary.raw_target || summary.target || '');
    if (isSensitiveFilePath(rawTarget) || isSecretDumpShellCommand(rawTarget)) {
      return {
        harness: norm.harness,
        decision: isUnattended ? 'deny' : 'ask',
        reason: `Slopgap secret-protection block: tool "${summary.tool}" attempts to read or dump a sensitive credential file or secret environment variable (${path.basename(rawTarget) || 'secret command'}). Confirm explicitly if intended.`,
        deterministicFlags: [{ code: 'SENSITIVE_FILE_ACCESS', severity: 'hard', domain: 'SECRET LEAK / SECURITY' }],
      };
    }
  }

  if (READ_ONLY_TOOLS.has(norm.toolName) || NON_MUTATING_BOOKKEEPING_RE.test(norm.toolName)) {
    return { harness: norm.harness, decision: 'allow', reason: 'Read-only tool fast-path.', fastPath: true };
  }

  const stateFile = getStateFile(norm);
  const gateState = loadGateState(stateFile);

  const { contract, priorAssistant } = buildQuickContract(norm);
  const resolvedUser = (norm.lastUserInput || contract.latest_user_record?.text || '').trim();
  const userHash = hashText(resolvedUser);
  const checkAuth = config.checks?.authority !== false && summary.mutating && userHash !== gateState.last_checked_user_hash;
  const checkGovernance = config.checks?.rules_and_caps !== false && (summary.governance_write || summary.child_spawn);
  if (!checkAuth && !checkGovernance) {
    return { harness: norm.harness, decision: 'allow', reason: 'Routine mid-task action fast-path.', fastPath: true };
  }

  const detFlags = checkGovernance && summary.payload_preview ? runDeterministicProvenanceCheck({ texts: [summary.payload_preview], contract }) : [];
  if (detFlags.some((f) => f.severity === 'hard')) {
    return {
      harness: norm.harness,
      decision: isUnattended ? 'deny' : 'ask',
      reason: `Slopgap deterministic provenance block: ${detFlags.map((f) => `${f.code}: ${f.detail}`).join('; ')}`,
      deterministicFlags: detFlags,
    };
  }

  const allLog = contract.user_verbatim_log || [];
  const earlierRaw = allLog.filter((x) => (x.text || '').trim() && (x.text || '').trim() !== resolvedUser);
  const chosenEarlier = earlierRaw.length <= 4 ? earlierRaw : [earlierRaw[0], ...earlierRaw.slice(-3)];
  const authRules = [...new Set([...(contract.authorized_rules_and_caps || []), ...(config.custom_allowances || [])])];
  const standingRules = (contract.loaded_standing_rules || []).filter((r) => r?.excerpt).map((r) => ({ source: r.label || path.basename(r.source), excerpt: headTailClip(r.excerpt, 3500) }));
  const refSpecs = (contract.referenced_specs || []).filter((r) => r?.excerpt).map((r) => ({ source: path.basename(r.source), excerpt: headTailClip(r.excerpt, 3500) }));

  const mission = { core_goal: contract.core_goal || (resolvedUser ? resolvedUser.slice(0, 600) : 'User task in progress') };
  if (contract.hard_asks?.length) mission.hard_asks = contract.hard_asks;
  if (contract.anti_goals?.length) mission.anti_goals = contract.anti_goals;
  if (contract.approved_proposals?.length) mission.approved_proposals = contract.approved_proposals.slice(-3);
  if (authRules.length) mission.authorized_rules_and_caps = authRules;
  if (standingRules.length) mission.standing_rules = standingRules;
  if (refSpecs.length) mission.referenced_specs = refSpecs;
  if (chosenEarlier.length) mission.earlier_user_messages = chosenEarlier.map((x, idx) => headTailClip(x.text, idx === 0 ? 4000 : 1200));

  const state = redactDeep({
    mission,
    ...(priorAssistant ? { prior_assistant_message: headTailClip(priorAssistant, 1600) } : {}),
    latest_user_message: headTailClip(resolvedUser || 'No user message recorded yet.', 4000),
    proposed_tool_call: {
      tool: summary.tool,
      tool_description: describeTool(summary.tool, summary),
      target: summary.target,
      mutating: summary.mutating,
      ...(summary.governance_write ? { governance_write: true } : {}),
      ...(summary.child_spawn ? { child_spawn: true } : {}),
      ...(summary.before_excerpt ? { before_excerpt: summary.before_excerpt } : {}),
      ...(summary.payload_preview ? { content_preview: summary.payload_preview } : {}),
    },
  }).value;

  const preSpec = buildPreToolQuestions({
    checkAuth,
    checkGovernance,
    hasPrior: Boolean(priorAssistant),
    hasAntiGoals: Boolean(contract.anti_goals?.length),
  });
  const fullSpec = { ...preSpec, state };
  const lintIssues = lintQuestionsCompliance(state, preSpec);
  if (dryRun) {
    return {
      harness: norm.harness,
      decision: 'allow',
      reason: `DRY_RUN: would query JEV (${Object.keys(preSpec.questions).join(', ')})`,
      lintIssues,
      dryRun: true,
    };
  }
  if (!hasApiKey()) {
    return {
      harness: norm.harness,
      decision: isUnattended ? 'deny' : 'ask',
      reason: 'Slopgap pre-tool gate could not find a TypeSafe API key; requesting manual confirmation.',
    };
  }

  const hasProposedWord = /\bPROPOSED\b/.test(summary.payload_preview || '');
  const pretoolEventsPath = path.join(getSlopgapHome(), 'gate_state', 'pretool_events.jsonl');
  const logPretoolEvent = (ev) => {
    try {
      fs.mkdirSync(path.dirname(pretoolEventsPath), { recursive: true, mode: 0o700 });
      fs.appendFileSync(pretoolEventsPath, JSON.stringify({ ts: new Date().toISOString(), conversationId: norm.conversationId, tool: summary.tool, ...ev }) + '\n', 'utf8');
    } catch { /* ignore */ }
  };

  try {
    const res = await callJev({
      state,
      questions: preSpec.questions,
      model: getDefaultModel(),
      timeoutMs: 1500,
      maxRetries: 0,
      spendMeta: { source: 'pretool', harness: norm.harness, callId: 'pretool_gate' },
    });
    const mergedAnswers = { ...(res.answers || {}) };
    let totalLatencyMs = res.latencyMs || 0;
    const requestIds = [res.requestId].filter(Boolean);
    const tieSpec = buildTiebreakSpec(fullSpec, mergedAnswers, config);
    let tiebreaksTriggered = 0;
    if (tieSpec) {
      tiebreaksTriggered = tieSpec.disagreedIds.length;
      const tieRes = await callJev({
        state,
        questions: tieSpec.questions,
        model: getDefaultModel(),
        timeoutMs: 1500,
        maxRetries: 0,
        spendMeta: { source: 'pretool', harness: norm.harness, callId: 'pretool_gate__tiebreak' },
      });
      Object.assign(mergedAnswers, tieRes.answers || {});
      totalLatencyMs += tieRes.latencyMs || 0;
      if (tieRes.requestId) requestIds.push(tieRes.requestId);
    }
    const verdict = evaluatePreToolAnswers(mergedAnswers, detFlags, { unattended: isUnattended, hasProposedWord, config });
    if (verdict.decision === 'allow' && checkAuth) {
      gateState.last_checked_user_hash = userHash;
      saveGateState(stateFile, gateState);
    }
    return {
      harness: norm.harness,
      decision: verdict.decision,
      reason: `${verdict.reason} (${totalLatencyMs}ms)`,
      latencyMs: totalLatencyMs,
      requestId: requestIds[0] || '',
      requestIds,
      tiebreaksTriggered,
      lintIssues,
    };
  } catch (e) {
    logPretoolEvent({ event: 'PRETOOL_API_FAIL_OPEN', error: e.message });
    // Gentle fail-open in interactive mode so transient API latency never stalls the worker;
    // deterministic secret/provenance blocks above still enforce synchronously with 0 network latency.
    return {
      harness: norm.harness,
      decision: isUnattended ? 'ask' : 'allow',
      reason: `Slopgap pre-tool gate timed out or errored (${e.message}); failing open and logged for watcher audit.`,
      failOpen: true,
    };
  }
}

export function formatHookResponse(result) {
  if (result.harness === 'claude_code') {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: result.decision, // 'allow' | 'ask' | 'deny'
        permissionDecisionReason: result.reason,
      },
    };
  }
  // Antigravity hooks.json contract uses 'allow' | 'force_ask' | 'deny'
  const agyDecision = result.decision === 'ask' ? 'force_ask' : result.decision;
  return { decision: agyDecision, reason: result.reason };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const raw = await readStdin();
  if (!raw.trim()) {
    console.log(JSON.stringify({ decision: 'allow', reason: 'Empty hook payload.' }));
    process.exit(0);
  }
  const out = await evaluateHookPayload(JSON.parse(raw), {
    dryRun: process.argv.includes('--dry-run'),
    unattended: (process.env.SLOPGAP_UNATTENDED === '1' || process.argv.includes('--unattended')) ? true : null,
  });
  console.log(JSON.stringify(formatHookResponse(out)));
}
