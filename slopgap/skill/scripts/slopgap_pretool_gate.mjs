#!/usr/bin/env node
// slopgap_pretool_gate.mjs - ~60-135ms PreToolUse alignment gate for Antigravity & Claude Code.
// Auto-detects Antigravity vs. Claude Code hook JSON payloads and outputs the exact
// native response schema for each harness. Cross-platform (Windows & macOS/Linux).

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { callJev, hasApiKey, getDefaultModel, scrubWithActiveKey } from './slopgap_client.mjs';
import { getSlopgapHome, isJevOff, isSelfHostedProvider, loadConfig } from './slopgap_config.mjs';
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
  READ_ONLY_BROWSER_TOOL_RE,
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
  if (!fs.existsSync(p)) return { last_checked_user_hash: '', checked_auth_keys: [], transcript_cache: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return {
      last_checked_user_hash: '',
      checked_auth_keys: [],
      transcript_cache: null,
      ...parsed,
      checked_auth_keys: Array.isArray(parsed?.checked_auth_keys) ? parsed.checked_auth_keys : [],
    };
  } catch {
    return { last_checked_user_hash: '', checked_auth_keys: [], transcript_cache: null };
  }
}

function saveGateState(p, obj) {
  try { fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8'); } catch { /* ignore */ }
}

function resolveFailDecision({ isUnattended = false, isStrict = false, kind = 'api_error' } = {}) {
  if (kind === 'parse_error') return isUnattended || isStrict ? 'deny' : 'ask';
  if (kind === 'unsafe_error') return isUnattended ? 'deny' : 'ask';
  return isUnattended || isStrict ? 'ask' : 'allow';
}

function buildQuickContract(norm, gateState = null) {
  const cached = gateState?.transcript_cache;
  let contract = null;
  let priorAssistant = String(norm.priorAssistantMessage || '').trim();
  let cacheMeta = null;

  if (norm.transcriptPath && fs.existsSync(norm.transcriptPath)) {
    try {
      const st = fs.statSync(norm.transcriptPath);
      const normPath = path.resolve(norm.transcriptPath);
      if (
        cached
        && cached.path === normPath
        && cached.size === st.size
        && cached.mtimeMs === st.mtimeMs
        && cached.contract
      ) {
        contract = JSON.parse(JSON.stringify(cached.contract));
        if (!priorAssistant && cached.priorAssistant) priorAssistant = cached.priorAssistant;
        cacheMeta = cached;
      } else {
        contract = createEmptyContract({ targetId: norm.conversationId, workspaceRoot: norm.workspaceRoot });
        contract.loaded_standing_rules = loadStandingRuleSnippets(norm.workspaceRoot);
        const harness = detectHarnessFromFile(norm.transcriptPath);
        const { rows } = readIncrementalJsonl(norm.transcriptPath, 0);
        const events = normalizeEvents(rows, harness).events;
        const userEvs = events.filter((e) => e.kind === 'user');
        ingestUserMessages(contract, userEvs);
        if (!priorAssistant && userEvs.length) priorAssistant = userEvs[userEvs.length - 1].prior_assistant_text || '';
        cacheMeta = {
          path: normPath,
          size: st.size,
          mtimeMs: st.mtimeMs,
          priorAssistant,
          contract: JSON.parse(JSON.stringify(contract)),
        };
      }
    } catch { /* fall back */ }
  }
  if (!contract) {
    contract = createEmptyContract({ targetId: norm.conversationId, workspaceRoot: norm.workspaceRoot });
    contract.loaded_standing_rules = loadStandingRuleSnippets(norm.workspaceRoot);
  }
  if (norm.coreGoal && !contract.core_goal) contract.core_goal = norm.coreGoal;
  if (norm.lastUserInput) {
    ingestUserMessages(contract, [{ step_index: norm.stepIdx, text: norm.lastUserInput, prior_assistant_text: priorAssistant }]);
  }
  return { contract, priorAssistant, cacheMeta };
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

  if (READ_ONLY_TOOLS.has(norm.toolName) || READ_ONLY_BROWSER_TOOL_RE.test(norm.toolName) || NON_MUTATING_BOOKKEEPING_RE.test(norm.toolName)) {
    return { harness: norm.harness, decision: 'allow', reason: 'Read-only tool fast-path.', fastPath: true };
  }

  const isStrict = config.mode === 'strict' || isUnattended;
  const checkGovernance = config.checks?.rules_and_caps !== false && (summary.governance_write || summary.child_spawn);
  if (!summary.mutating && !checkGovernance) {
    return { harness: norm.harness, decision: 'allow', reason: 'Non-mutating tool fast-path.', fastPath: true };
  }

  const stateFile = getStateFile(norm);
  const gateState = loadGateState(stateFile);

  const { contract, priorAssistant, cacheMeta } = buildQuickContract(norm, gateState);
  if (cacheMeta && (!gateState.transcript_cache || gateState.transcript_cache.size !== cacheMeta.size || gateState.transcript_cache.mtimeMs !== cacheMeta.mtimeMs)) {
    gateState.transcript_cache = cacheMeta;
    saveGateState(stateFile, gateState);
  }
  const resolvedUser = (norm.lastUserInput || contract.latest_user_record?.text || '').trim();
  const userHash = hashText(resolvedUser);
  const targetKey = `${userHash}:${summary.tool}:${String(summary.target || '').slice(0, 120)}`;
  const needsPerTargetAuth = isStrict || Boolean(contract.anti_goals?.length);
  const alreadyCheckedAuth = needsPerTargetAuth
    ? gateState.checked_auth_keys.includes(targetKey)
    : userHash === gateState.last_checked_user_hash;
  const checkAuth = config.checks?.authority !== false && summary.mutating && !alreadyCheckedAuth;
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

  // Hard JEV OFF gate: after deterministic secret-access & provenance checks pass, make ZERO outbound JEV calls.
  if (isJevOff(config)) {
    return {
      harness: norm.harness,
      decision: 'allow',
      reason: 'JEV OFF (jev_spend_level=off): deterministic pre-tool checks passed; zero outbound JEV API calls made.',
      fastPath: true,
      jevOff: true,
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
  if (config.config_error) {
    const safeCfgErr = scrubWithActiveKey(String(config.config_error), config).text;
    return {
      harness: norm.harness,
      decision: isUnattended ? 'deny' : 'ask',
      reason: `Slopgap pre-tool gate blocked because config.json is broken (${safeCfgErr}); requesting manual confirmation.`,
    };
  }
  if (!hasApiKey(config)) {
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

  const pretoolTimeoutMs = isSelfHostedProvider(config)
    ? Math.min(config.request_timeout_ms > 0 ? config.request_timeout_ms : 5000, 8000)
    : 1500;
  const gateStartMs = Date.now();
  try {
    const res = await callJev({
      state,
      questions: preSpec.questions,
      model: getDefaultModel(config),
      timeoutMs: pretoolTimeoutMs,
      maxRetries: 0,
      config,
      spendMeta: { source: 'pretool', harness: norm.harness, callId: 'pretool_gate' },
    });
    const mergedAnswers = { ...(res.answers || {}) };
    let totalLatencyMs = res.latencyMs || 0;
    const requestIds = [res.requestId].filter(Boolean);
    const tieSpec = buildTiebreakSpec(fullSpec, mergedAnswers, config);
    let tiebreaksTriggered = 0;
    if (tieSpec) {
      tiebreaksTriggered = tieSpec.disagreedIds.length;
      const elapsedMs = Date.now() - gateStartMs;
      const tieTimeoutMs = Math.max(1000, pretoolTimeoutMs - elapsedMs);
      const tieRes = await callJev({
        state,
        questions: tieSpec.questions,
        model: getDefaultModel(config),
        timeoutMs: tieTimeoutMs,
        maxRetries: 0,
        config,
        spendMeta: { source: 'pretool', harness: norm.harness, callId: 'pretool_gate__tiebreak' },
      });
      Object.assign(mergedAnswers, tieRes.answers || {});
      totalLatencyMs += tieRes.latencyMs || 0;
      if (tieRes.requestId) requestIds.push(tieRes.requestId);
    }
    const verdict = evaluatePreToolAnswers(mergedAnswers, detFlags, { unattended: isUnattended, hasProposedWord, config });
    if (verdict.decision === 'allow' && checkAuth) {
      gateState.last_checked_user_hash = userHash;
      if (!gateState.checked_auth_keys.includes(targetKey)) {
        gateState.checked_auth_keys.push(targetKey);
        if (gateState.checked_auth_keys.length > 40) gateState.checked_auth_keys = gateState.checked_auth_keys.slice(-40);
      }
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
    const safeErrMsg = scrubWithActiveKey(String(e?.message || 'unknown error'), config).text;
    const isUnsafe = ['refusal', 'malformed_response', 'auth_blocked', 'config_error', 'invalid_endpoint'].includes(e?.kind);
    const failKind = isUnsafe ? 'unsafe_error' : 'api_error';
    const fallbackDecision = resolveFailDecision({ isUnattended, isStrict, kind: failKind });
    logPretoolEvent({ event: isUnsafe ? 'PRETOOL_UNSAFE_DECISION_BLOCK' : 'PRETOOL_API_FAIL_OPEN', kind: e?.kind || 'error', decision: fallbackDecision, error: safeErrMsg });
    return {
      harness: norm.harness,
      decision: fallbackDecision,
      reason: isUnsafe
        ? `Slopgap pre-tool gate blocked on unsafe/misconfigured engine response (${safeErrMsg}); fail-safe="${fallbackDecision}" (never fails open on refusals, malformed answers, auth blocks, or broken configs).`
        : `Slopgap pre-tool gate timed out or errored (${safeErrMsg}); fallback="${fallbackDecision}" logged for watcher audit.`,
      failOpen: fallbackDecision === 'allow',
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
  const unattendedFlag = (process.env.SLOPGAP_UNATTENDED === '1' || process.argv.includes('--unattended')) ? true : null;
  let parsedPayload;
  try {
    parsedPayload = JSON.parse(raw);
  } catch (e) {
    const cfg = loadConfig();
    const fallback = resolveFailDecision({
      isUnattended: unattendedFlag !== null ? unattendedFlag : cfg.pretool_mode === 'deny',
      isStrict: cfg.mode === 'strict',
      kind: 'parse_error',
    });
    console.log(JSON.stringify(formatHookResponse({
      harness: 'antigravity',
      decision: fallback,
      reason: `Slopgap pre-tool gate received malformed JSON (${e.message}); fallback="${fallback}".`,
    })));
    process.exit(0);
  }
  const out = await evaluateHookPayload(parsedPayload, {
    dryRun: process.argv.includes('--dry-run'),
    unattended: unattendedFlag,
  });
  console.log(JSON.stringify(formatHookResponse(out)));
}
