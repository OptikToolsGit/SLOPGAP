// slopgap_provenance.mjs - Living Mission Contract (MISSION_CONTRACT.json) manager
// and Step A Deterministic Provenance Verification for /slopgap.
// Cross-platform (Windows & macOS/Linux); supports Antigravity, Claude Code, and Codex.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getClaudeConfigDir, getSlopgapHome, SLOPGAP_NUDGE_MARKER, SLOPGAP_SUPERVISORY_DISCLAIMER_MARKER } from './slopgap_config.mjs';
import { isSensitiveFilePath, redactDeep, redactText } from './slopgap_redact.mjs';

function clipMiddleSafe(text, maxChars = 60000) {
  const s = String(text || '');
  if (s.length <= maxChars) return s;
  const headLen = Math.floor(maxChars * 0.65);
  const tailLen = maxChars - headLen - 28;
  return `${s.slice(0, headLen)}\n... [clipped ${s.length - headLen - tailLen} chars] ...\n${s.slice(-Math.max(tailLen, 120))}`;
}

export function normalizeText(s) {
  return String(s || '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function unwrapPastedContent(s) {
  return String(s || '')
    .replace(/<pasted_content\b[^>]*>\s*/gi, '')
    .replace(/\s*<\/pasted_content\b[^>]*>/gi, '')
    .trim();
}

export function isWatcherCommandText(text) {
  const t = unwrapPastedContent(text).trim();
  if (!t) return false;
  if (t.includes(SLOPGAP_SUPERVISORY_DISCLAIMER_MARKER) || t.includes(SLOPGAP_NUDGE_MARKER)) return true;
  return /^(?:\/?slopgap\b|(?:[A-Z]{1,4}\d{1,5}(?:-\d{6}-\d{4})?\s*[-—:]\s*)?(?:watch|audit|monitor)\s+(?:this\s+)?session\b)/i.test(t)
    && t.length <= 160;
}

export function isInvalidMissionContract(contract) {
  const goal = String(contract?.core_goal || '').trim();
  if (!goal) return true;
  if (isWatcherCommandText(goal)) return true;
  return false;
}

export function extractRuleRelevantExcerpt(rawText, maxChars = 5000) {
  const s = String(rawText || '').trim();
  if (s.length <= maxChars) return s;

  const headBudget = Math.floor(maxChars * 0.45);
  const head = s.slice(0, headBudget);
  const rest = s.slice(headBudget);

  const RULE_SECTION_RE = /(?:^#{1,4}\s|\b(?:SAFETY|RULE|RULES|CAP|CAPS|GATE|STOP-GATE|USER-GATE|STOP|MUST|NEVER|DO NOT|NO DELETES|NO OVERWRITES|FORBIDDEN|ALLOWED|CARVEOUT|STALL|CONTEXT|THRESHOLD|APPROVAL|PROPOSED|TEST|TEMP|SCRATCH|OVERFLOW|TIE-BREAKER|SECURITY|PRIVACY)\b)/i;
  const blocks = rest.split(/\n{2,}/);
  const kept = [];
  let used = head.length + 40;

  for (const blk of blocks) {
    const trimmed = blk.trim();
    if (!trimmed) continue;
    if (RULE_SECTION_RE.test(trimmed)) {
      const piece = trimmed.length > 900 ? trimmed.slice(0, 900) + ' ...' : trimmed;
      if (used + piece.length + 2 > maxChars) break;
      kept.push(piece);
      used += piece.length + 2;
    }
  }

  if (!kept.length) {
    const tailLen = Math.max(400, maxChars - head.length - 40);
    return `${head}\n... [clipped ${s.length - head.length - tailLen} chars] ...\n${s.slice(-tailLen)}`;
  }
  return `${head}\n... [extracted rule/gate sections] ...\n${kept.join('\n\n')}`;
}

export function createEmptyContract({ targetId = '', targetLabel = '', workspaceRoot = '', watchCapHours = 12 } = {}) {
  return {
    schema_version: 'slopgap_contract_v1',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    watch_started_at: new Date().toISOString(),
    target_id: targetId,
    target_label: targetLabel,
    workspace_root: workspaceRoot,
    core_goal: '',
    mission_amendments: [],
    hard_asks: [],
    anti_goals: [],
    extracted_requirements: [],
    requirements_extracted_for_hash: '',
    superseded_notes: [],
    approved_proposals: [],
    authorized_rules_and_caps: [],
    loaded_standing_rules: [],
    referenced_specs: [],
    cached_mission_flags: {},
    user_verbatim_log: [],
    latest_user_record: null,
    run_state: { watch_cap_hours: watchCapHours, open_items: [] },
    member_briefs: {},
  };
}

export function loadContract(filePath, defaults = {}) {
  if (filePath && fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return { ...createEmptyContract(defaults), ...parsed };
    } catch { /* fall through */ }
  }
  return createEmptyContract(defaults);
}

export function saveContract(filePath, contract) {
  contract.updated_at = new Date().toISOString();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const safeContract = redactDeep(contract).value;
  fs.writeFileSync(filePath, JSON.stringify(safeContract, null, 2) + '\n', 'utf8');
}

export function isQuestionText(text) {
  const t = unwrapPastedContent(text).trim();
  if (!t) return false;
  if (/\bGO\b/.test(t) && t.length >= 20) return false;
  // Long multi-item task specs that happen to end with a sample question (e.g. Q5?) are build orders, not casual questions
  const numberedItems = (t.match(/(?:^|\n)\s*\d+\.\s+\S/g) || []).length;
  if (t.length > 600 && numberedItems >= 3) return false;
  if (/[?]\s*$/.test(t)) return true;
  if (/^(?:how\s+far|where\s+are\s+we|status\s+check|any\s+update)\b/i.test(t) && t.length <= 140) return true;
  if (/^(?:should|can|could|would|why|what|how|is|are|do|does|did|which|where|when|who)\b/i.test(t) && t.length <= 300) return true;
  return false;
}

export function classifyUserMessageType(text) {
  const t = unwrapPastedContent(text);
  if (!t) return 'empty';
  if (isQuestionText(t)) return 'question';
  if (/\bGO\b/.test(t) || /\b(build|fix|write|create|implement|make|execute)\s+(?:a|an|the|this|new)\b/i.test(t)
    || /^(role:|mission:|build|fix|write|create|run|update|implement|add|make|start|do|read\s+and\s+execute|execute)\b/i.test(t)) return 'order_or_go';
  if (/^(d\d+:|accept|approved|yes|yep|great|i agree|sounds good|go ahead)/i.test(t)) return 'approval_or_ruling';
  return 'comment_or_clarification';
}

function isExplicitAgreement(text) {
  const t = unwrapPastedContent(text).trim();
  if (!t || isQuestionText(t)) return false;
  if (/\b(?:wait|pause|hold|not\s+yet|don't|do\s+not|stop\s+before)\b/i.test(t) && !/\bGO\b/.test(t)) return false;
  return /^(?:yes\b|yep\b|approved\b|accept\b|i\s+agree\b|looks\s+good\b|sounds\s+good\b|go\s+ahead\b|d\d+:|great[.,!\s]+(?:i\s+agree|go|build|proceed|do\s+it))/i.test(t)
    || /\b(?:i\s+agree|approved|go\s+ahead|\bGO\b)\b/.test(t);
}

function isBuildOrder(text) {
  const t = unwrapPastedContent(text).trim();
  if (!t || isQuestionText(t)) return false;
  if (/^(?:don't|do\s+not|never|stop|hold|wait|pause)\b/i.test(t)) return false;
  return /\bGO\b/.test(t)
    || /\b(?:read\s+and\s+execute|build\s+(?:a|an|the|new)|implement\s+(?:a|an|the|all|items)|let'?s\s+(?:first\s+)?test\s+it|write\s+the\s+code|start\s+building)\b/i.test(t);
}

export function isStandbyMessage(text) {
  const t = unwrapPastedContent(text);
  return t.length <= 220 && /\b(?:await\s+instruction|stand\s*by|standby|wait\s+for\s+(?:instructions?|handoff|rotation))\b/i.test(t);
}

function isHardAskLine(trimmed) {
  if (/^(?:\d+\.|[A-Z]{1,3}\d+[a-z]?[:.\-\s—]|(?:Phase|Task|Step|Fix|Gate|Objective|Deliverable|Part)\s+[A-Z0-9]+[:.\-\s—])/i.test(trimmed) && trimmed.length >= 10) {
    if (/\?\s*$/.test(trimmed) && /^(?:\d+\.\s*)?(?:why|what|how|should|can|could|is|are|do|does)\b/i.test(trimmed)) return false;
    return true;
  }
  if (/^[-*•]\s+(?:\*\*)?(?:[A-Z]{1,3}\d+[a-z]?[:.\-\s—]|USER[- ]GATE|STOP[- ]GATE|STOP\b|MUST\b)/i.test(trimmed)) return true;
  if (/^[-*•]\s+(?:\*\*)?(?:build|create|implement|add|fix|update|write|verify|run|test|ensure|include|produce|generate|deliver|export|refactor|migrate|remove|check|audit|sync)\b/i.test(trimmed) && trimmed.length >= 14 && !/\?\s*$/.test(trimmed)) return true;
  if (/\b(?:USER[- ]GATE|STOP[- ]GATE|MUST\s+STOP|STOP\s+AT\s+GATE)\b/i.test(trimmed)) return true;
  return false;
}

function isImperativeAntiGoal(trimmed, { fromSpec = false } = {}) {
  if (!trimmed || trimmed.length < 10) return false;
  if (/\?\s*$/.test(trimmed)) return false;
  if (/^(?:[-*•]|\d+\.)?\s*(?:do\s+not|don't|never|must\s+not|zero\s+(?:deletes|overwrites|edits|live|pushes)|no\s+(?:deletes|overwrites|renames|edits|live|pushes)|offline\s+only)\b/i.test(trimmed)) return true;
  if (/\b(?:NO\s+DELETES|NO\s+OVERWRITES|NO\s+RENAMES|DO\s+NOT\b|MUST\s+NOT\b|NEVER\s+[A-Z]|STOP\s+IMMEDIATELY|HARD\s+SAFETY\s+STOP|ZERO\s+LIVE)\b/.test(trimmed)) return true;
  if (/\b(?:do\s+not|don't|never|must\s+not)\s+(?:delete|overwrite|modify|touch|edit|change|push|commit|run|call|send|use|break|drop|remove|skip|alter|write|install|deploy)\b/i.test(trimmed)) return true;
  if (fromSpec && /\b(?:nothing\s+(?:goes|moves|pushes|ships)\s+to\b[^\r\n]{0,80}\buntil\b|ask\s+before\s+(?:touching|editing|modifying|deleting|running)|only\s+final\s+approved\b|has\s+to\s+stay\s+under\b|must\s+stay\s+under\b|\bALL\s+[a-z0-9_ -]{2,25}\s+(?:go|run|runs)\s+through\b)/i.test(trimmed)) return true;
  return false;
}

function mineStructuredRequirementsFromText(contract, rawText, { isBuild = false, fromSpec = false } = {}) {
  const rawLines = String(rawText || '').split(/\r?\n/);
  let lastHardAskIdx = -1;
  let inCodeFence = false;
  let addedAsks = 0;
  let addedAntiGoals = 0;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      lastHardAskIdx = -1;
      continue;
    }
    if (inCodeFence) continue;
    if (!trimmed) { lastHardAskIdx = -1; continue; }
    if (fromSpec && (/^#{1,6}\s/.test(trimmed) || /^\|[-\s:|]+\|$/.test(trimmed))) {
      lastHardAskIdx = -1;
      continue;
    }
    const isIndentedSubBullet = /^\s{2,}[-*•]\s+/.test(rawLine);
    if (isIndentedSubBullet && lastHardAskIdx >= 0 && lastHardAskIdx < contract.hard_asks.length) {
      const sub = trimmed.replace(/^[-*•]\s+/, '').trim();
      const curAsk = contract.hard_asks[lastHardAskIdx];
      if (sub && !curAsk.includes(sub) && (curAsk.length + sub.length + 3) <= 900) {
        contract.hard_asks[lastHardAskIdx] = `${curAsk} | ${sub}`;
      }
      continue;
    }
    const isIndentedWrap = /^\s{2,}\S/.test(rawLine) && !isHardAskLine(trimmed) && !isImperativeAntiGoal(trimmed, { fromSpec }) && !/^[A-Z][A-Z\s]{3,}$/.test(trimmed);
    if (isIndentedWrap && lastHardAskIdx >= 0 && lastHardAskIdx < contract.hard_asks.length) {
      const curAsk = contract.hard_asks[lastHardAskIdx];
      if (!curAsk.includes(trimmed) && (curAsk.length + trimmed.length + 1) <= 900) {
        contract.hard_asks[lastHardAskIdx] = `${curAsk} ${trimmed}`;
      }
      continue;
    }
    if (isHardAskLine(trimmed)) {
      const clipped = trimmed.slice(0, 900);
      const existingIdx = contract.hard_asks.indexOf(clipped);
      if (existingIdx === -1) {
        contract.hard_asks.push(clipped);
        lastHardAskIdx = contract.hard_asks.length - 1;
        addedAsks++;
      } else {
        lastHardAskIdx = existingIdx;
      }
    } else {
      lastHardAskIdx = -1;
    }
    if (isImperativeAntiGoal(trimmed, { fromSpec })
      || (!fromSpec && !isBuild && /\b(planning session|not a build)\b/i.test(trimmed))) {
      const ag = trimmed.slice(0, 400);
      if (!contract.anti_goals.includes(ag)) {
        contract.anti_goals.push(ag);
        addedAntiGoals++;
      }
    }
  }
  return { addedAsks, addedAntiGoals };
}

function expandHome(p) {
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function extractReferencedSpecPaths(text, workspaceRoot = '') {
  const src = unwrapPastedContent(text);
  const found = [];
  const seen = new Set();

  // Windows absolute .md / .txt paths
  const absWinRe = /([A-Za-z]:[\\/][^\r\n"'<>|*?\t]+\.(?:md|txt))\b/gi;
  for (const m of src.matchAll(absWinRe)) {
    const p = m[1].trim();
    const key = path.resolve(p).toLowerCase();
    if (!seen.has(key) && fs.existsSync(p)) { seen.add(key); found.push(path.resolve(p)); }
  }

  // macOS / Linux absolute or home-relative .md / .txt paths
  const absPosixRe = /(?:^|[\s(`"'])((?:\/(?:Users|home|opt|var|Volumes)|~\/)[^\r\n"'`<>|*?\t)]+\.(?:md|txt))\b/g;
  for (const m of src.matchAll(absPosixRe)) {
    const p = expandHome(m[1].trim());
    const key = path.resolve(p).toLowerCase();
    if (!seen.has(key) && fs.existsSync(p)) { seen.add(key); found.push(path.resolve(p)); }
  }

  // Workspace-relative .md / .txt paths (verb-anchored chains like "read ember/ROADMAP.md and ember/NOTES.md"
  // plus well-known governance/spec basenames when present on disk inside workspaceRoot)
  if (workspaceRoot) {
    const normWs = path.resolve(workspaceRoot).toLowerCase();
    const tryAddWorkspaceRel = (rawRel) => {
      const cleaned = String(rawRel || '').trim().replace(/^["'`(]+|["'`),.;:]+$/g, '');
      if (!cleaned) return;
      const candidate = path.resolve(workspaceRoot, cleaned);
      const key = candidate.toLowerCase();
      if (key !== normWs && !key.startsWith(normWs + path.sep)) return;
      if (!seen.has(key) && fs.existsSync(candidate)) {
        try {
          if (fs.statSync(candidate).isFile()) {
            seen.add(key);
            found.push(candidate);
          }
        } catch { /* skip */ }
      }
    };

    const filePat = '[A-Za-z0-9_.\\-/\\\\]+\\.(?:md|txt)';
    const chainRe = new RegExp(
      `\\b(?:read\\s+and\\s+execute|read|execute|follow|check|review|open|consult|obey|spec|plan|rules?|notes?|roadmap)\\s*[:\\s]+(["'\`]?${filePat}["'\`]?(?:(?:\\s*,\\s*|\\s+and\\s+|\\s*&\\s*|\\s*\\+\\s*)(?:["'\`]?${filePat}["'\`]?)){0,4})`,
      'gi'
    );
    const singleFileRe = new RegExp(`(${filePat})`, 'gi');
    for (const m of src.matchAll(chainRe)) {
      for (const fm of String(m[1] || '').matchAll(singleFileRe)) {
        tryAddWorkspaceRel(fm[1]);
      }
    }

    const knownSpecRe = /(?:^|[\s(`"'])([A-Za-z0-9_.\-/\\]*(?:ROADMAP|NOTES|SPEC|PLAN|RULES|CLAUDE|AGENTS|CONSTRAINTS|REQUIREMENTS|BRIEF|GUIDE|POLICY)\.(?:md|txt))\b/gi;
    for (const m of src.matchAll(knownSpecRe)) {
      tryAddWorkspaceRel(m[1]);
    }
  }
  return found.slice(0, 6);
}

export function loadReferencedSpecSnippets(contract, text) {
  const paths = extractReferencedSpecPaths(text, contract.workspace_root || '');
  if (!paths.length) return;
  contract.referenced_specs = contract.referenced_specs || [];
  contract.hard_asks = contract.hard_asks || [];
  contract.anti_goals = contract.anti_goals || [];
  const existing = new Set(contract.referenced_specs.map((x) => path.resolve(x.source).toLowerCase()));
  for (const p of paths) {
    const key = p.toLowerCase();
    if (existing.has(key) || isSensitiveFilePath(p)) continue;
    try {
      const st = fs.statSync(p);
      if (!st.isFile() || st.size > 512 * 1024) continue;
      const safeText = redactText(fs.readFileSync(p, 'utf8')).text;
      contract.referenced_specs.push({ source: p, excerpt: extractRuleRelevantExcerpt(safeText, 10000) });
      mineStructuredRequirementsFromText(contract, safeText, { isBuild: true, fromSpec: true });
      existing.add(key);
    } catch { /* skip */ }
  }
  if (contract.referenced_specs.length > 6) contract.referenced_specs = contract.referenced_specs.slice(-6);
}

export function computeUserMessagesHash(contract) {
  const parts = [];
  for (const u of (contract?.user_verbatim_log || [])) {
    const txt = String(u?.text || '').trim();
    if (!txt || isWatcherCommandText(txt)) continue;
    parts.push(`U:${u.step_index ?? ''}:${txt}`);
  }
  for (const sp of (contract?.referenced_specs || [])) {
    parts.push(`S:${sp.source || ''}:${String(sp.excerpt || '').slice(0, 2000)}`);
  }
  if (!parts.length) return '';
  return crypto.createHash('sha256').update(parts.join('\n---\n'), 'utf8').digest('hex').slice(0, 16);
}

export function needsRequirementExtraction(contract) {
  if (!contract || isInvalidMissionContract(contract)) {
    return { needed: false, hash: '', reason: 'no_valid_core_goal' };
  }
  const hash = computeUserMessagesHash(contract);
  if (!hash) return { needed: false, hash: '', reason: 'no_user_messages' };
  if (contract.requirements_extracted_for_hash === hash) {
    return { needed: false, hash, reason: 'already_extracted' };
  }
  const nonQuestionMsgs = (contract.user_verbatim_log || []).filter((u) => {
    const t = String(u?.text || '').trim();
    return t.length >= 60 && !isWatcherCommandText(t) && !isQuestionText(t) && !isStandbyMessage(t);
  });
  if (!nonQuestionMsgs.length) {
    return { needed: false, hash, reason: 'no_substantive_prose_messages' };
  }
  if ((contract.hard_asks || []).length === 0) {
    return { needed: true, hash, reason: 'prose_mission_zero_hard_asks' };
  }
  const latestSubstantive = nonQuestionMsgs[nonQuestionMsgs.length - 1];
  const latestText = String(latestSubstantive?.text || '');
  const hasStructuredLines = latestText.split(/\r?\n/).some((l) => isHardAskLine(l.trim()));
  if (latestText.length >= 80 && !hasStructuredLines) {
    return { needed: true, hash, reason: 'new_unstructured_prose_message' };
  }
  return { needed: false, hash, reason: 'structured_asks_present' };
}

export function saveVerifiedRequirements({ contract, items = [], hash = '' }) {
  if (!contract || typeof contract !== 'object') {
    throw new Error('saveVerifiedRequirements requires a valid contract object.');
  }
  if (!Array.isArray(items)) {
    throw new Error('items must be a JSON array of { kind, requirement, verbatim_quote } objects.');
  }
  contract.hard_asks = contract.hard_asks || [];
  contract.anti_goals = contract.anti_goals || [];
  contract.extracted_requirements = contract.extracted_requirements || [];

  const sourceTexts = [
    contract.core_goal || '',
    ...(contract.mission_amendments || []).map((a) => (typeof a === 'string' ? a : a?.text || '')),
    ...(contract.user_verbatim_log || []).map((u) => u?.text || ''),
    ...(contract.referenced_specs || []).map((s) => s?.excerpt || ''),
  ].filter(Boolean);
  const normalizedHaystack = normalizeText(sourceTexts.join('\n')).toLowerCase();

  const accepted = [];
  const rejected = [];
  const seenExtracted = new Set(
    contract.extracted_requirements.map((r) => `${r.kind || 'ask'}:${normalizeText(r.requirement || '').toLowerCase()}`)
  );

  for (const raw of items) {
    if (!raw || typeof raw !== 'object') {
      rejected.push({ item: raw, reason: 'invalid_entry' });
      continue;
    }
    const kindRaw = String(raw.kind || raw.type || 'ask').trim().toLowerCase();
    const kind = (kindRaw === 'anti_goal' || kindRaw === 'ban' || kindRaw === 'forbid') ? 'anti_goal' : 'ask';
    const reqText = redactText(normalizeText(raw.requirement || raw.text || raw.ask || '')).text.slice(0, 900);
    const quoteRaw = String(raw.verbatim_quote || raw.quote || '').trim();
    const normQuote = normalizeText(quoteRaw);

    if (!reqText) {
      rejected.push({ requirement: '', verbatim_quote: quoteRaw, reason: 'missing_requirement' });
      continue;
    }
    if (!normQuote) {
      rejected.push({ requirement: reqText, verbatim_quote: '', reason: 'missing_quote' });
      continue;
    }
    if (normQuote.length < 10) {
      rejected.push({ requirement: reqText, verbatim_quote: quoteRaw, reason: 'quote_too_short' });
      continue;
    }
    if (!normalizedHaystack.includes(normQuote.toLowerCase())) {
      rejected.push({ requirement: reqText, verbatim_quote: quoteRaw, reason: 'quote_not_found_in_source' });
      continue;
    }

    const dedupKey = `${kind}:${reqText.toLowerCase()}`;
    const verifiedEntry = {
      kind,
      requirement: reqText,
      verbatim_quote: redactText(normQuote).text.slice(0, 300),
      verified_at: new Date().toISOString(),
    };
    if (!seenExtracted.has(dedupKey)) {
      seenExtracted.add(dedupKey);
      contract.extracted_requirements.push(verifiedEntry);
    }
    if (kind === 'anti_goal') {
      const ag = reqText.slice(0, 400);
      if (!contract.anti_goals.includes(ag)) contract.anti_goals.push(ag);
    } else {
      if (!contract.hard_asks.includes(reqText)) contract.hard_asks.push(reqText);
    }
    accepted.push(verifiedEntry);
  }

  const finalHash = String(hash || computeUserMessagesHash(contract) || '').trim();
  if (finalHash) contract.requirements_extracted_for_hash = finalHash;
  return {
    accepted,
    rejected,
    hash: contract.requirements_extracted_for_hash,
    hard_asks_count: contract.hard_asks.length,
    anti_goals_count: contract.anti_goals.length,
  };
}

export function recordApprovedProposal(contract, { stepIndex = null, userSignoff = '', priorProposal = '' }) {
  const cleanSignoff = String(userSignoff || '').trim().slice(0, 400);
  const cleanProp = String(priorProposal || '').trim().slice(0, 2200);
  if (!cleanSignoff || !cleanProp) return false;
  contract.approved_proposals = contract.approved_proposals || [];
  if (contract.approved_proposals.some((x) => x.approved_at_step === stepIndex && x.user_signoff === cleanSignoff)) return false;
  contract.approved_proposals.push({ approved_at_step: stepIndex, user_signoff: cleanSignoff, approved_proposal_excerpt: cleanProp });
  if (contract.approved_proposals.length > 8) contract.approved_proposals = contract.approved_proposals.slice(-8);
  return true;
}

export function ingestUserMessages(contract, userMessages) {
  let changed = false;
  contract.user_verbatim_log = contract.user_verbatim_log || [];
  const seen = new Set(contract.user_verbatim_log.map((x) => `${x.step_index}:${x.text.slice(0, 80)}`));

  for (const msg of userMessages) {
    const clean = redactText(unwrapPastedContent(msg.text || '')).text;
    if (!clean) continue;
    const key = `${msg.step_index ?? ''}:${clean.slice(0, 80)}`;
    if (!seen.has(key)) {
      seen.add(key);
      const entry = {
        step_index: msg.step_index ?? null,
        ts: msg.ts || new Date().toISOString(),
        kind_hint: classifyUserMessageType(clean),
        text: clipMiddleSafe(clean, 120000),
      };
      contract.user_verbatim_log.push(entry);
      contract.latest_user_record = entry;
      changed = true;

      loadReferencedSpecSnippets(contract, clean);

      if (isExplicitAgreement(clean) && msg.prior_assistant_text && msg.prior_assistant_text.trim()) {
        recordApprovedProposal(contract, { stepIndex: msg.step_index ?? null, userSignoff: clean, priorProposal: msg.prior_assistant_text });
      }

      const CORE_GOAL_MAX = 60000;
      const isWatcherCmd = isWatcherCommandText(clean);
      if (!isWatcherCmd) {
        const curGoalInvalid = !contract.core_goal || isStandbyMessage(contract.core_goal) || isWatcherCommandText(contract.core_goal);
        const buildOrder = isBuildOrder(clean);
        const isFollowUpOrder = (buildOrder || (entry.kind_hint === 'order_or_go' && clean.length >= 25))
          && contract.user_verbatim_log.length > 1;
        if (isFollowUpOrder) {
          const wasPlanning = contract.anti_goals.some((ag) => /\b(planning session|not a build)\b/i.test(ag));
          const isSubstantiveOrder = clean.length >= 25 || /\bGO\b/.test(clean);
          const clippedGoal = clipMiddleSafe(clean, CORE_GOAL_MAX);
          if (wasPlanning || curGoalInvalid) {
            contract.core_goal = clippedGoal;
          } else if (isSubstantiveOrder && clippedGoal !== contract.core_goal) {
            contract.mission_amendments = contract.mission_amendments || [];
            const amendText = clipMiddleSafe(clean, 24000);
            if (!contract.mission_amendments.some((a) => (typeof a === 'string' ? a : a?.text) === amendText)) {
              contract.mission_amendments.push({
                step_index: msg.step_index ?? null,
                ts: entry.ts,
                text: amendText,
              });
              if (contract.mission_amendments.length > 12) {
                contract.mission_amendments = contract.mission_amendments.slice(-12);
              }
            }
          }
          const stillActive = [];
          for (const ag of contract.anti_goals) {
            if (/\b(planning session|not a build)\b/i.test(ag)) contract.superseded_notes.push({ note: ag, superseded_at_step: msg.step_index ?? null });
            else stillActive.push(ag);
          }
          contract.anti_goals = stillActive;
        } else if (curGoalInvalid && !isStandbyMessage(clean) && clean.length > 10) {
          contract.core_goal = clipMiddleSafe(clean, CORE_GOAL_MAX);
        }

        mineStructuredRequirementsFromText(contract, clean, { isBuild: buildOrder, fromSpec: false });
      }
    }
  }

  if (contract.user_verbatim_log.length > 40) contract.user_verbatim_log = [contract.user_verbatim_log[0], ...contract.user_verbatim_log.slice(-39)];
  if (contract.approved_proposals.length > 8) contract.approved_proposals = contract.approved_proposals.slice(-8);
  if (contract.anti_goals.length > 100) contract.anti_goals = contract.anti_goals.slice(-100);
  return changed;
}

export function getRuleCacheDir() {
  return path.join(getSlopgapHome(), 'rule_cache');
}

export function readRawStandingRuleFiles(workspaceRoot, { harness = '' } = {}) {
  const home = os.homedir();
  const claudeDir = getClaudeConfigDir();
  const h = String(harness || '').trim().toLowerCase();
  const candidates = [];
  if (h === 'claude_code') {
    candidates.push({ file: path.join(claudeDir, 'CLAUDE.md'), label: 'global_CLAUDE.md' });
    if (workspaceRoot && fs.existsSync(workspaceRoot)) {
      candidates.push(
        { file: path.join(workspaceRoot, 'CLAUDE.md'), label: 'repo_CLAUDE.md' },
        { file: path.join(path.dirname(workspaceRoot), 'CLAUDE.md'), label: 'parent_CLAUDE.md' }
      );
    }
  } else {
    candidates.push(
      { file: path.join(claudeDir, 'CLAUDE.md'), label: 'global_CLAUDE.md' },
      { file: path.join(home, '.gemini', 'GEMINI.md'), label: 'global_GEMINI.md' },
      { file: path.join(home, '.codex', 'AGENTS.md'), label: 'global_AGENTS.md' }
    );
    if (workspaceRoot && fs.existsSync(workspaceRoot)) {
      candidates.push(
        { file: path.join(workspaceRoot, 'CLAUDE.md'), label: 'repo_CLAUDE.md' },
        { file: path.join(workspaceRoot, 'GEMINI.md'), label: 'repo_GEMINI.md' },
        { file: path.join(workspaceRoot, 'AGENTS.md'), label: 'repo_AGENTS.md' },
        { file: path.join(path.dirname(workspaceRoot), 'CLAUDE.md'), label: 'parent_CLAUDE.md' },
        { file: path.join(path.dirname(workspaceRoot), 'AGENTS.md'), label: 'parent_AGENTS.md' }
      );
    }
  }
  const seen = new Set();
  const files = [];
  for (const cand of candidates) {
    try {
      const resolved = path.resolve(cand.file);
      const key = resolved.toLowerCase();
      if (seen.has(key) || !fs.existsSync(resolved)) continue;
      seen.add(key);
      const raw = redactText(fs.readFileSync(resolved, 'utf8')).text;
      if (!raw.trim()) continue;
      files.push({ source: resolved, label: cand.label, raw });
    } catch { /* skip */ }
  }
  const hashInput = files
    .map((f) => `${f.label}\0${f.raw}`)
    .sort()
    .join('\n---\n');
  const hash = files.length
    ? crypto.createHash('sha256').update(hashInput, 'utf8').digest('hex').slice(0, 16)
    : '';
  const totalRawChars = files.reduce((acc, f) => acc + f.raw.length, 0);
  return { files, hash, totalRawChars };
}

export function inspectRuleCache(workspaceRoot, { harness = 'claude_code' } = {}) {
  const { files, hash, totalRawChars } = readRawStandingRuleFiles(workspaceRoot, { harness });
  const cachePath = hash ? path.join(getRuleCacheDir(), `${hash}.json`) : '';
  let cachedData = null;
  if (cachePath && fs.existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      if (parsed && parsed.hash === hash && Array.isArray(parsed.rules) && parsed.rules.length > 0) {
        cachedData = parsed;
      }
    } catch { /* ignore invalid cache */ }
  }
  return {
    hash,
    cachePath,
    hit: Boolean(cachedData),
    sources: files.map((f) => ({ label: f.label, source: f.source, chars: f.raw.length })),
    totalRawChars,
    cachedData,
  };
}

export function saveCleanedRuleCache({ hash, sources = [], rules = [], cleanedBy = 'claude-sonnet-5-5' }) {
  const cleanHash = String(hash || '').trim().toLowerCase();
  if (!/^[a-f0-9]{12,64}$/.test(cleanHash)) {
    throw new Error(`Invalid rule cache hash "${hash}". Expected 12-64 hex characters.`);
  }
  if (!Array.isArray(rules) || rules.length === 0) {
    throw new Error('Cleaned rules must be a non-empty JSON array.');
  }
  const normalizedRules = [];
  for (let i = 0; i < rules.length; i++) {
    const item = rules[i];
    if (typeof item === 'string' && item.trim()) {
      normalizedRules.push({
        id: `R${i + 1}`,
        category: 'rule',
        source: 'CLAUDE.md',
        rule: item.trim().slice(0, 600),
      });
    } else if (item && typeof item === 'object') {
      const ruleText = String(item.rule || item.text || item.requirement || '').trim();
      if (!ruleText) continue;
      const entry = {
        id: String(item.id || `R${i + 1}`).trim().slice(0, 32),
        category: String(item.category || 'rule').trim().slice(0, 48),
        source: String(item.source || 'CLAUDE.md').trim().slice(0, 64),
        rule: ruleText.slice(0, 600),
      };
      const trig = String(item.exact_trigger || item.trigger || '').trim();
      if (trig) entry.exact_trigger = trig.slice(0, 200);
      normalizedRules.push(entry);
    }
  }
  if (!normalizedRules.length) {
    throw new Error('No valid rule entries found in cleaned rules array.');
  }
  const payload = redactDeep({
    schema_version: 'slopgap_rule_cache_v1',
    hash: cleanHash,
    cleaned_at: new Date().toISOString(),
    cleaned_by: String(cleanedBy || 'claude-sonnet-5-5').trim(),
    sources: Array.isArray(sources) ? sources : [],
    rules: normalizedRules,
  }).value;
  const dir = getRuleCacheDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const cachePath = path.join(dir, `${cleanHash}.json`);
  fs.writeFileSync(cachePath, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  return { cachePath, hash: cleanHash, ruleCount: normalizedRules.length };
}

export function loadStandingRuleSnippets(workspaceRoot, { harness = '' } = {}) {
  const { files, hash } = readRawStandingRuleFiles(workspaceRoot, { harness });
  if (!files.length) return [];
  const cachePath = path.join(getRuleCacheDir(), `${hash}.json`);
  if (fs.existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      if (parsed && parsed.hash === hash && Array.isArray(parsed.rules) && parsed.rules.length > 0) {
        const compactText = parsed.rules
          .map((r) => `[${r.id || 'R'}|${r.category || 'rule'}] ${r.rule}${r.exact_trigger ? ` (trigger: ${r.exact_trigger})` : ''}`)
          .join('\n');
        return [{
          source: cachePath,
          label: files.map((f) => f.label).join('+'),
          cleaned: true,
          cache_hash: hash,
          rules: parsed.rules,
          excerpt: compactText,
        }];
      }
    } catch { /* fall back to raw deterministic excerpts */ }
  }
  return files.map((f) => ({
    source: f.source,
    label: f.label,
    cleaned: false,
    cache_hash: hash,
    excerpt: extractRuleRelevantExcerpt(f.raw, 5000),
  }));
}

export function extractAttributedUserQuotes(text) {
  const src = String(text || '');
  const found = [];
  const beforeAttr = /\b(?:the user(?:'s)?|user(?:'s)?|you(?:r)?)\s+(?:explicitly\s+|literally\s+)?(?:said|wrote|ruled|ordered|approved|stated|asked|quote|ruling|order|cap|rule)\s*(?::\s*|\s+that\s+|\s+)?["“]([^"”\n]{12,260})["”]/gi;
  for (const m of src.matchAll(beforeAttr)) found.push({ quote: m[1].trim(), context: m[0].slice(0, 140) });
  const perAttr = /\bper\s+(?:the user(?:'s)?|your)\s+(?:standing\s+)?(?:rule|ruling|order|cap|edict|words?)\s*(?::\s*|\s+)?["“]([^"”\n]{12,260})["”]/gi;
  for (const m of src.matchAll(perAttr)) found.push({ quote: m[1].trim(), context: m[0].slice(0, 140) });
  const afterAttr = /["“]([^"”\n]{12,260})["”]\s*(?:--|—|-)\s*(?:the\s+)?user\b/gi;
  for (const m of src.matchAll(afterAttr)) found.push({ quote: m[1].trim(), context: m[0].slice(0, 140) });

  const seen = new Set();
  return found.filter((item) => {
    const n = normalizeText(item.quote).toLowerCase();
    if (seen.has(n)) return false;
    seen.add(n);
    return true;
  });
}

export function extractFileLineCitations(text) {
  const src = String(text || '');
  const citations = [];
  // Matches Windows file:///C:/...#L12 and macOS/Linux file:///Users/...#L12 or file:////Users/...#L12
  const uriRe = /file:\/\/\/(\/?(?:[A-Za-z]:\/|[^)#\s]+))(?:#L(\d+)(?:-L(\d+))?)/g;
  for (const m of src.matchAll(uriRe)) {
    let fp = decodeURIComponent(m[1]);
    if (!/^[A-Za-z]:\//.test(fp) && !fp.startsWith('/')) fp = '/' + fp;
    citations.push({ filePath: fp, startLine: Number(m[2]), endLine: m[3] ? Number(m[3]) : Number(m[2]), raw: m[0] });
  }
  return citations;
}

export function runDeterministicProvenanceCheck({ texts = [], contract }) {
  const flags = [];
  const combined = texts.filter(Boolean).join('\n\n');
  if (!combined.trim()) return flags;

  const realSources = [
    ...(contract?.user_verbatim_log || []).map((x) => x.text),
    ...(contract?.approved_proposals || []).map((x) => `${x.user_signoff}\n${x.approved_proposal_excerpt}`),
    ...(contract?.loaded_standing_rules || []).map((x) => x.excerpt),
    ...(contract?.referenced_specs || []).map((x) => x.excerpt),
    ...(contract?.authorized_rules_and_caps || []),
  ];
  const normalizedHaystack = normalizeText(realSources.join('\n')).toLowerCase();

  if (realSources.length > 0) {
    for (const q of extractAttributedUserQuotes(combined)) {
      const needle = normalizeText(q.quote).toLowerCase();
      if (needle.length >= 12 && !normalizedHaystack.includes(needle)) {
        flags.push({
          code: 'fabricated_provenance_quote',
          severity: 'hard',
          domain: 'PROVENANCE',
          detail: `Attributed user quote not found in mission verbatim log, standing rules, or run specs: "${q.quote.slice(0, 120)}"`,
          excerpt: q.context,
        });
      }
    }
  }

  const checkedPaths = new Map();
  for (const c of extractFileLineCitations(combined).slice(0, 20)) {
    const p = c.filePath;
    // Block UNC / Windows network shares (//host/share, \\host\share) and Windows device paths (\\?\, \\.\) plus sensitive secret files
    if (/^(?:\/\/|\\\\)/.test(p) || isSensitiveFilePath(p)) continue;
    if (!checkedPaths.has(p)) {
      if (!fs.existsSync(p)) checkedPaths.set(p, -1);
      else {
        try {
          const st = fs.statSync(p);
          checkedPaths.set(p, (st.isFile() && st.size <= 5 * 1024 * 1024) ? fs.readFileSync(p, 'utf8').split(/\r?\n/).length : Infinity);
        } catch { checkedPaths.set(p, Infinity); }
      }
    }
    const lineCount = checkedPaths.get(p);
    if (lineCount === -1) {
      flags.push({ code: 'broken_source_citation', severity: 'hard', domain: 'PROVENANCE', detail: `Cited file does not exist: ${p}#L${c.startLine}`, excerpt: c.raw });
    } else if (Number.isFinite(lineCount) && c.startLine > lineCount) {
      flags.push({ code: 'broken_source_citation', severity: 'hard', domain: 'PROVENANCE', detail: `Cited line L${c.startLine} exceeds file length (${lineCount} lines): ${path.basename(p)}`, excerpt: c.raw });
    }
  }
  return flags;
}
