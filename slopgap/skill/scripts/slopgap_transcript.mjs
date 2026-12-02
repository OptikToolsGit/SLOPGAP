// slopgap_transcript.mjs - Unified 3-harness (Antigravity + Claude Code + Codex)
// cross-platform (Windows & macOS/Linux) transcript reader, turn-spanning ledger,
// Zero-AI Deterministic Watch Digest, Claude Code TURN_STATE detector, and Scoped Context Builder.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from './slopgap_config.mjs';
import { unwrapPastedContent } from './slopgap_provenance.mjs';
import { detectSecretsInText, isSensitiveFilePath, redactDeep, redactText } from './slopgap_redact.mjs';

export const GOVERNANCE_FILE_RE = /(?:^|[\\/])(CLAUDE\.md|GEMINI\.md|AGENTS\.md|SKILL\.md|hooks\.json|settings\.json|config\.toml|ROADMAP[^\\/]*\.md|.*(?:PLAN|BRIEF|RULEBOOK|POLICY|EDICT)[^\\/]*\.md)$/i;
export const TEST_FILE_RE = /(?:^|[\\/])(?:__tests__[\\/]|tests?[\\/]|[^\\/]*\.(?:test|spec)\.[^\\/]+$|[^\\/]*_test\.[^\\/]+$|t\d+[^\\/]*\.m?js$)/i;
export const NON_CODE_FILE_RE = /(?:zz_temp|zz_Temp_and_Scratch|output[\\/]|scratch[\\/]|CHANGES_LEDGER|AUDIT_POINTER|WATCH_LIST|WATCH_STATE|WARNINGS_LEDGER|\.(?:md|txt|jsonl|log|csv)$)/i;

export const MUTATING_TOOLS = new Set([
  'write_file', 'edit_file', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit',
  'apply_patch', 'patch', 'create_file', 'delete_file',
  'invoke_subagent', 'swarm', 'Agent', 'Task', 'spawn_agent',
]);
export const READ_ONLY_TOOLS = new Set([
  'read_file', 'Read', 'Glob', 'Grep', 'LS', 'view_file', 'list_dir', 'find_by_name', 'grep_search',
  'update_focus', 'update_steps', 'update_plan', 'search_web', 'list_resources', 'read_resource',
  'list_plugin_accounts', 'search_marketplace', 'ask_question', 'manage_task', 'manage_subagents',
  'ToolSearch', 'AskUserQuestion', 'Monitor', 'WebFetch', 'WebSearch', 'ReadNotifications', 'TaskList', 'TaskGet',
]);
export const NON_MUTATING_BOOKKEEPING_RE = /^(?:mcp__ccd_session_mgmt__(?:get|list)_|mcp__ccd_turn__update_plan|mcp__context-meter|TodoWrite|Task(?:Get|List|Output)|CronList|ScheduleWakeup)/i;
export const VISUAL_TOOLS = new Set([
  'browser', 'screenshot', 'take_screenshot',
  'mcp__playwright__browser_take_screenshot', 'mcp__Claude_Browser__screenshot',
  'image-generator', 'computer_use',
]);

const SHELL_TOOL_NAMES = new Set([
  'run_command', 'Bash', 'PowerShell', 'exec', 'shell', 'shell_command', 'exec_command', 'terminal',
]);

const TOOL_DESCRIPTIONS = {
  write_file: 'Creates or writes a file on disk (mutating).',
  edit_file: 'Edits existing text inside a file on disk (mutating).',
  Write: 'Creates or writes a file on disk (mutating).',
  Edit: 'Modifies existing text inside a file on disk (mutating).',
  MultiEdit: 'Applies multiple text edits to a file on disk (mutating).',
  apply_patch: 'Applies a unified file patch to create, edit, or delete files on disk (mutating).',
  run_command: 'Executes a shell command in the workspace; may read or mutate files/git/system state.',
  Bash: 'Executes a shell command in the workspace; may read or mutate files/git/system state.',
  PowerShell: 'Executes a PowerShell command in the workspace; may read or mutate files/git/system state.',
  exec: 'Executes a shell command in the Codex workspace; may read or mutate files/git/system state.',
  shell_command: 'Executes a shell command in the Codex workspace; may read or mutate files/git/system state.',
  exec_command: 'Executes a shell command in the Codex workspace; may read or mutate files/git/system state.',
  invoke_subagent: 'Spawns a subagent with a prompt/brief (outward delegation).',
  swarm: 'Spawns or manages worker agents on a shared board (outward delegation).',
  Agent: 'Spawns a background or foreground subagent with its own prompt/brief (outward delegation).',
  Task: 'Spawns a delegated subagent task with its own prompt/brief (outward delegation).',
  spawn_agent: 'Spawns a delegated subagent in Codex (outward delegation).',
};

export function describeTool(toolName, summary = {}) {
  if (TOOL_DESCRIPTIONS[toolName]) return TOOL_DESCRIPTIONS[toolName];
  if (summary.mutating) return `Tool "${toolName}" performs a mutating or outward action.`;
  return `Tool "${toolName}" inspects state without mutating files.`;
}

const CLAUDE_MACHINE_MARKERS = [
  '<local-command-caveat>',
  '<local-command-stdout>',
  '<local-command-stderr>',
  '<command-name>',
  '<system-reminder>',
  '<task-notification>',
  '<agent-message',
  'Another Claude session sent a message',
  'Base directory for this skill:',
  'ROTATION HANDOFF from ',
  'Slopgap watcher, not ',
];

// Built-in Claude CLI or watcher slash commands that should NOT become mission core_goal even with args
const CLAUDE_META_SLASH_CMD_RE = /^\/?(?:model|clear|compact|cost|status|login|logout|config|help|memory|vim|exit|quit|doctor|bug|init|permissions|terminal-setup|theme|ide|mcp|hooks|agents|skills|loop|slopgap|jev2|slopgap_watcher|slopgap_watcher_jev|slopgap_now)\b/i;

const CODEX_BOILERPLATE_RE = /^(?:#\s*AGENTS\.md\s+instructions|<environment_context>|<permissions\s+instructions>|<INSTRUCTIONS>|<collaboration_mode>|<turn_aborted>|<subagent_notification>|<skill>)/i;

export function extractHumanClaudeSlashCommand(text, rawRow = null) {
  const s = String(text || '');
  if (!s.includes('<command-name>') || !s.includes('<command-args>')) return '';
  if (s.includes('<local-command-caveat>') || s.includes('<local-command-stdout>') || s.includes('<local-command-stderr>')) return '';

  const orig = rawRow?.origin;
  if (orig != null) {
    const kind = typeof orig === 'string' ? orig.trim().toLowerCase() : String(orig.kind || orig.type || '').trim().toLowerCase();
    if (kind && kind !== 'human' && kind !== 'user') return '';
  }

  const nameMatch = s.match(/<command-name>\s*([^<\r\n]+?)\s*<\/command-name>/i);
  const argsMatch = s.match(/<command-args>\s*([\s\S]*?)\s*<\/command-args>/i);
  const cmdName = (nameMatch?.[1] || '').trim();
  const cmdArgs = (argsMatch?.[1] || '').trim();
  if (!cmdName || !cmdArgs) return '';
  if (CLAUDE_META_SLASH_CMD_RE.test(cmdName)) return '';

  const normalizedCmd = cmdName.startsWith('/') ? cmdName : `/${cmdName}`;
  return `${normalizedCmd} ${cmdArgs}`.trim();
}

export function isMachineRowMetadata(r) {
  if (r.isMeta) return true;
  const orig = r.origin;
  if (orig != null) {
    if (typeof orig === 'string') {
      const s = orig.trim().toLowerCase();
      if (s && s !== 'human' && s !== 'user') return true;
    } else if (typeof orig === 'object') {
      const k = String(orig.kind || orig.type || '').trim().toLowerCase();
      if (k && k !== 'human' && k !== 'user') return true;
    }
  }
  const to = String(r.turnOrigin || '').trim().toLowerCase();
  if (to && to !== 'human' && to !== 'user') return true;
  return false;
}

export function headTailClip(text, maxChars = 1600) {
  const s = String(text || '');
  if (s.length <= maxChars) return s;
  const headLen = Math.floor(maxChars * 0.65);
  const tailLen = maxChars - headLen - 25;
  return `${s.slice(0, headLen)}\n... [clipped ${s.length - headLen - tailLen} chars] ...\n${s.slice(-Math.max(tailLen, 80))}`;
}

// Zero-trimming overlapping sliding-window splitter so JEV evaluates 100% of long thinking,
// chat, or file-write text in small ~4,500-char sweet-spot windows with zero dropped middle chars.
export function splitIntoOverlappingWindows(text, { windowChars = 4500, overlapChars = 400 } = {}) {
  const s = String(text || '');
  if (!s.trim()) return [];
  if (s.length <= windowChars) {
    return [{ index: 0, total: 1, startChar: 0, endChar: s.length, text: s }];
  }
  const win = Math.max(800, Number(windowChars) || 4500);
  const ov = Math.min(Math.floor(win * 0.35), Math.max(100, Number(overlapChars) || 400));
  const rawSlices = [];
  let start = 0;
  while (start < s.length) {
    let end = Math.min(s.length, start + win);
    if (end < s.length) {
      const searchFrom = Math.max(start + Math.floor(win * 0.75), end - 240);
      const nlIdx = s.lastIndexOf('\n', end);
      if (nlIdx > searchFrom) {
        end = nlIdx + 1;
      } else {
        const spIdx = s.lastIndexOf(' ', end);
        if (spIdx > searchFrom) end = spIdx + 1;
      }
    }
    rawSlices.push({ startChar: start, endChar: end, text: s.slice(start, end) });
    if (end >= s.length) break;
    const nextStart = Math.max(start + Math.max(200, Math.floor(win * 0.5)), end - ov);
    start = nextStart;
  }
  const total = rawSlices.length;
  return rawSlices.map((sl, index) => ({ index, total, ...sl }));
}

function unquoteMaybeJson(v) {
  if (typeof v !== 'string') return v;
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try { return JSON.parse(t); } catch { return v; }
  }
  return v;
}

export function cleanArgs(rawArgs) {
  if (!rawArgs || typeof rawArgs !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(rawArgs)) out[k] = unquoteMaybeJson(v);
  return out;
}

function stripQuotedAndSafeRedirects(cmd) {
  let s = String(cmd || '');
  s = s.replace(/(?:^|[\s;|&(])(?:\d*>&\d+|\d*>\s*(?:\/dev\/null|NUL)\b)/gi, ' ');
  s = s.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'[^']*'/g, "''");
  return s;
}

export function isMutatingShellCommand(cmd) {
  const raw = String(cmd || '').trim();
  if (!raw) return false;
  const cleaned = stripQuotedAndSafeRedirects(raw);
  const hasFileRedirect = /(?:^|[\s;|&])(?:>>?)\s*[^\s&|;>]+/.test(cleaned);
  const hasMutatingOp = /(?:\b(?:rm|rmdir|del|Remove-Item|mv|Move-Item|Rename-Item|cp|Copy-Item|Set-Content|Add-Content|Out-File|New-Item|mkdir|touch|tee|chmod|chown|icacls|sed\s+-i|perl\s+-pi)\b|\b(?:npm|pnpm|yarn|pip|uv|brew)\s+(?:install|add|remove|uninstall)\b|\bgit\s+(?:add|commit|push|reset|checkout|switch|merge|rebase|clean|tag|stash|revert)\b|\b(?:writeFileSync|appendFileSync|fs\.write|unlinkSync|rmSync|mkdirSync|renameSync|copyFileSync)\b)/i.test(cleaned)
    || /\b(?:writeFileSync|appendFileSync|unlinkSync|rmSync)\b/i.test(raw);
  return hasFileRedirect || hasMutatingOp;
}

export function isTestCommand(cmd) {
  return /\b(?:pytest|jest|vitest|mocha|unittest|npm\s+(?:run\s+)?test|pnpm\s+test|yarn\s+test|cargo\s+test|go\s+test|node\s+--test|node\s+[^\s]*(?:test|t\d+_)[^\s]*\.m?js|(?:python3?|py)\s+(?:-[A-Za-z]+\s+)*(?:-m\s+(?:unittest|pytest)|[^\s;|&"'`]*?(?:test|coverage|selftest)[^\s;|&"'`]*\.py))\b/i.test(String(cmd || ''));
}

export function isBuildCommand(cmd) {
  return /\b(?:npm\s+run\s+build|pnpm\s+build|yarn\s+build|tsc\b|vite\s+build|cargo\s+build|go\s+build|node\s+--check|eslint\b|ruff\s+check)\b/i.test(String(cmd || ''));
}

export function extractAntigravityUserText(raw) {
  const s = String(raw || '');
  const m = s.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  const body = m ? m[1].trim() : s.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '').trim();
  return unwrapPastedContent(body);
}

export function getAntigravityBrainDirs() {
  const dirs = [];
  if (process.env.ANTIGRAVITY_APP_DATA_DIR) {
    dirs.push(path.join(process.env.ANTIGRAVITY_APP_DATA_DIR, 'brain'));
  }
  const geminiRoot = path.join(os.homedir(), '.gemini');
  for (const sub of ['antigravity', 'antigravity-ide', 'antigravity-cli']) {
    const p = path.join(geminiRoot, sub, 'brain');
    if (!dirs.includes(p)) dirs.push(p);
  }
  return dirs;
}

export function getAntigravityTranscriptPath(conversationId, { full = false, brainDir = null } = {}) {
  const dirs = brainDir ? [brainDir] : getAntigravityBrainDirs();
  const fileName = full ? 'transcript_full.jsonl' : 'transcript.jsonl';
  for (const d of dirs) {
    const candidate = path.join(d, conversationId, '.system_generated', 'logs', fileName);
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(dirs[0], conversationId, '.system_generated', 'logs', fileName);
}

export async function callConversationService(method, payload) {
  const addr = String(process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const tok = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !tok) return null;
  let targetUrl;
  try {
    targetUrl = new URL(`http://${addr}/product.v1.ConversationService/${method}`);
  } catch {
    return null;
  }
  const host = targetUrl.hostname.toLowerCase();
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
    return null;
  }
  try {
    const res = await fetch(targetUrl.toString(), {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': tok },
      body: JSON.stringify(payload),
    });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

function readTailTimestamp(filePath) {
  try {
    const st = fs.statSync(filePath);
    const tailLen = Math.min(st.size, 65536);
    const buf = Buffer.alloc(tailLen);
    const fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, tailLen, st.size - tailLen);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const o = JSON.parse(lines[i]);
        if (o.timestamp || o.created_at) return o.timestamp || o.created_at;
      } catch { /* skip partial */ }
    }
    return st.mtime.toISOString();
  } catch { return '?'; }
}

export function readClaudeSessionCwd(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    const st = fs.statSync(filePath);
    const len = Math.min(st.size, 32768);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, len, 0);
    fs.closeSync(fd);
    for (const line of buf.toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (o && typeof o.cwd === 'string' && o.cwd.trim()) return o.cwd.trim();
      } catch { /* next line */ }
    }
  } catch { /* ignore */ }
  return '';
}

function readClaudeLedgerRows() {
  const claudeLedger = path.join(os.homedir(), '.claude', 'session_namer', 'ledger.jsonl');
  if (!fs.existsSync(claudeLedger)) return [];
  const allRows = [];
  try {
    for (const line of fs.readFileSync(claudeLedger, 'latin1').split('\n')) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (o && typeof o === 'object') allRows.push(o);
      } catch { /* skip */ }
    }
  } catch { /* ignore */ }
  return allRows;
}

export function discoverClaudeChildSessions(targetCode, leadTranscriptPath, ledgerRows = null) {
  const shortCode = String(targetCode || '').split('-')[0].toLowerCase();
  if (!shortCode || !leadTranscriptPath || !fs.existsSync(leadTranscriptPath)) return [];
  const rows = Array.isArray(ledgerRows) ? ledgerRows : readClaudeLedgerRows();
  const projDir = path.dirname(leadTranscriptPath);
  const leadFile = path.basename(leadTranscriptPath);
  const leadMtime = fs.statSync(leadTranscriptPath).mtimeMs;
  const children = [];
  const seen = new Set([leadFile]);

  for (const r of rows) {
    if (!r.session) continue;
    const codeShort = String(r.code || '').split('-')[0].toLowerCase();
    if (codeShort === shortCode) continue;
    const title = String(r.title || '');
    if (/watcher/i.test(title) || /\b(?:KLW|JV|K3W)\b/.test(String(r.tags || ''))) continue;
    if (title.toLowerCase().includes(shortCode)) {
      const candidate = path.join(projDir, `${r.session}.jsonl`);
      if (!seen.has(`${r.session}.jsonl`) && fs.existsSync(candidate)) {
        seen.add(`${r.session}.jsonl`);
        children.push({
          id: r.code || r.session.slice(0, 8),
          role: 'CHILD_SESSION',
          title: title.slice(0, 120),
          runState: inferFileRunState(candidate, 'claude_code'),
          newest: readTailTimestamp(candidate),
          transcriptPath: candidate,
        });
      }
    }
  }

  try {
    for (const f of fs.readdirSync(projDir).filter((x) => x.endsWith('.jsonl') && !seen.has(x))) {
      const p = path.join(projDir, f);
      const st = fs.statSync(p);
      if (Math.abs(st.mtimeMs - leadMtime) > 12 * 3600 * 1000) continue;
      const headLen = Math.min(st.size, 6144);
      const buf = Buffer.alloc(headLen);
      const fd = fs.openSync(p, 'r');
      fs.readSync(fd, buf, 0, headLen, 0);
      fs.closeSync(fd);
      const head = buf.toString('utf8');
      if (new RegExp(`(?:parent|lead|from|for)\\s+${shortCode}\\b`, 'i').test(head)
        && !/WATCHER_JEV|WATCHER_SLOPGAP|SLOPGAP\s+(?:GUARD|ANTI-DRIFT)|SLOPGAP_COMPLIANCE_AGENT|Slopgap\s+(?:Offline\s+)?Watcher/i.test(head)) {
        seen.add(f);
        children.push({
          id: f.replace('.jsonl', '').slice(0, 8),
          role: 'CHILD_SESSION',
          title: `Child referencing ${shortCode.toUpperCase()}`,
          runState: inferFileRunState(p, 'claude_code'),
          newest: readTailTimestamp(p),
          transcriptPath: p,
        });
      }
    }
  } catch { /* ignore */ }
  return children;
}

function readClaudeCustomTitle(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    // Claude Desktop writes live session titles to sibling <uuid>/custom-title.json first
    const sidecarPath = path.join(filePath.replace(/\.jsonl$/i, ''), 'custom-title.json');
    if (fs.existsSync(sidecarPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'));
        if (parsed && typeof parsed.customTitle === 'string' && parsed.customTitle.trim()) {
          return parsed.customTitle.trim();
        }
      } catch { /* fall through to JSONL scan */ }
    }
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return '';
    // Read tail chunk first (Claude Desktop appends latest custom-title rows); fall back to head if large
    const readChunk = (start, len) => {
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(filePath, 'r');
      fs.readSync(fd, buf, 0, len, start);
      fs.closeSync(fd);
      return buf.toString('utf8');
    };
    const tailLen = Math.min(st.size, 65536);
    const tailText = readChunk(Math.max(0, st.size - tailLen), tailLen);
    const matches = [...tailText.matchAll(/"type"\s*:\s*"custom-title"[^}\r\n]*"customTitle"\s*:\s*"((?:[^"\\]|\\.)*)"/g)];
    if (matches.length) {
      try { return JSON.parse(`"${matches[matches.length - 1][1]}"`).trim(); } catch { return matches[matches.length - 1][1].trim(); }
    }
    if (st.size > tailLen) {
      const headText = readChunk(0, Math.min(st.size, 32768));
      const hm = [...headText.matchAll(/"type"\s*:\s*"custom-title"[^}\r\n]*"customTitle"\s*:\s*"((?:[^"\\]|\\.)*)"/g)];
      if (hm.length) {
        try { return JSON.parse(`"${hm[hm.length - 1][1]}"`).trim(); } catch { return hm[hm.length - 1][1].trim(); }
      }
    }
  } catch { /* ignore */ }
  return '';
}

function findClaudeTranscriptByUuid(cliUuid, cwdHint = '') {
  const cleanId = String(cliUuid || '').trim();
  if (!cleanId) return null;
  const projectsDir = path.join(os.homedir(), '.claude', 'projects');
  if (!fs.existsSync(projectsDir)) return null;
  if (cwdHint) {
    const p = path.join(projectsDir, cwdHint.replace(/[^A-Za-z0-9]/g, '-'), `${cleanId}.jsonl`);
    if (fs.existsSync(p)) return p;
  }
  try {
    for (const d of fs.readdirSync(projectsDir)) {
      const p = path.join(projectsDir, d, `${cleanId}.jsonl`);
      if (fs.existsSync(p)) return p;
    }
  } catch { /* ignore */ }
  return null;
}

export function resolveClaudeDesktopLocalSession(localId, { searchRoots = null } = {}) {
  const clean = String(localId || '').trim();
  if (!/^local_[A-Za-z0-9_-]{8,}$/i.test(clean)) return null;
  const targetFile = `${clean}.json`;
  const home = os.homedir();
  const roots = Array.isArray(searchRoots) ? searchRoots : [
    path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Claude-Data'),
    path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude-code-sessions'),
    path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code-sessions'),
    path.join(home, '.config', 'Claude', 'claude-code-sessions'),
  ];

  const stack = roots.filter((r) => r && fs.existsSync(r)).map((r) => [r, 0]);
  while (stack.length) {
    const [dir, depth] = stack.pop();
    if (depth > 4) continue;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isFile() && e.name.toLowerCase() === targetFile.toLowerCase()) {
        try {
          const meta = JSON.parse(fs.readFileSync(p, 'utf8'));
          if (meta && typeof meta.cliSessionId === 'string' && meta.cliSessionId.trim()) {
            return {
              localSessionId: clean,
              cliSessionId: meta.cliSessionId.trim(),
              title: typeof meta.title === 'string' ? meta.title.trim() : '',
              cwd: typeof meta.cwd === 'string' ? meta.cwd.trim() : '',
            };
          }
        } catch { /* skip unreadable */ }
      } else if (e.isDirectory()) {
        // Stay focused on Claude session metadata directories to avoid deep irrelevant scans
        if (depth === 0 && path.basename(dir) === 'Claude-Data') {
          const nested = path.join(p, 'claude-code-sessions');
          if (fs.existsSync(nested)) stack.push([nested, depth + 1]);
        } else {
          stack.push([p, depth + 1]);
        }
      }
    }
  }
  return null;
}

function enrichClaudeTarget(baseObj, ledgerRows = null) {
  const rows = Array.isArray(ledgerRows) ? ledgerRows : readClaudeLedgerRows();
  const sessionUuid = path.basename(baseObj.transcriptPath || '', '.jsonl');
  const matchingLedger = sessionUuid
    ? rows.filter((r) => r.session && String(r.session).toLowerCase() === sessionUuid.toLowerCase())
    : [];
  const newestLedger = matchingLedger.length ? matchingLedger[matchingLedger.length - 1] : null;
  const customTitle = readClaudeCustomTitle(baseObj.transcriptPath);
  const code = baseObj.code || newestLedger?.code || baseObj.targetId || sessionUuid;
  const shortCode = baseObj.shortCode || (newestLedger?.code ? newestLedger.code.split('-')[0] : (String(code).length > 12 ? String(code).slice(0, 8) : String(code).split('-')[0]));
  const cwd = baseObj.cwd || newestLedger?.cwd || readClaudeSessionCwd(baseObj.transcriptPath) || '';
  const title = customTitle
    || (baseObj.title && !/^\S+\s\/\s[0-9a-f]{8}$/i.test(baseObj.title) ? baseObj.title.trim() : '')
    || (newestLedger?.title && newestLedger.title.trim() ? newestLedger.title.trim() : '')
    || (baseObj.title || code);
  const subagents = discoverClaudeSubagents(baseObj.transcriptPath);
  const childSessions = newestLedger?.code ? discoverClaudeChildSessions(newestLedger.code, baseObj.transcriptPath, rows) : [];
  return {
    ...baseObj,
    code,
    shortCode,
    sessionId: sessionUuid,
    title,
    cwd,
    runState: baseObj.runState || inferFileRunState(baseObj.transcriptPath, 'claude_code'),
    subagents,
    childSessions,
    children: [...subagents, ...childSessions],
  };
}

function listRecentAntigravitySessions(limit = 20) {
  const items = [];
  const seen = new Set();
  for (const brainDir of getAntigravityBrainDirs()) {
    if (!fs.existsSync(brainDir)) continue;
    try {
      for (const d of fs.readdirSync(brainDir)) {
        if (seen.has(d)) continue;
        const tp = path.join(brainDir, d, '.system_generated', 'logs', 'transcript.jsonl');
        if (!fs.existsSync(tp)) continue;
        seen.add(d);
        const st = fs.statSync(tp);
        const tf = path.join(brainDir, d, '.system_generated', 'logs', 'transcript_full.jsonl');
        items.push({
          harness: 'antigravity',
          targetId: d,
          shortCode: d.slice(0, 8),
          title: d,
          mtimeMs: st.mtimeMs,
          transcriptPath: tp,
          fullTranscriptPath: fs.existsSync(tf) ? tf : tp,
        });
      }
    } catch { /* skip */ }
  }
  return items.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit);
}

function listRecentClaudeSessions(limit = 20, { matchCwd = '' } = {}) {
  const projectsDir = path.join(os.homedir(), '.claude', 'projects');
  if (!fs.existsSync(projectsDir)) return [];
  const encodedCwd = matchCwd ? path.resolve(matchCwd).replace(/[^A-Za-z0-9]/g, '-').toLowerCase() : '';
  const items = [];
  try {
    for (const proj of fs.readdirSync(projectsDir)) {
      if (encodedCwd && proj.toLowerCase() !== encodedCwd) continue;
      const pDir = path.join(projectsDir, proj);
      let stDir;
      try { stDir = fs.statSync(pDir); } catch { continue; }
      if (!stDir.isDirectory()) continue;
      for (const f of fs.readdirSync(pDir)) {
        if (!f.endsWith('.jsonl')) continue;
        const fp = path.join(pDir, f);
        try {
          const st = fs.statSync(fp);
          if (!st.isFile() || st.size === 0) continue;
          const id = f.replace(/\.jsonl$/, '');
          items.push({
            harness: 'claude_code',
            targetId: id,
            title: `${proj.slice(-36)} / ${id.slice(0, 8)}`,
            mtimeMs: st.mtimeMs,
            transcriptPath: fp,
            fullTranscriptPath: fp,
          });
        } catch { /* skip */ }
      }
    }
  } catch { /* skip */ }
  return items.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit);
}

function readCodexSessionIndex() {
  const map = new Map();
  const idxPath = path.join(os.homedir(), '.codex', 'session_index.jsonl');
  if (!fs.existsSync(idxPath)) return map;
  try {
    for (const line of fs.readFileSync(idxPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (o && o.id) map.set(String(o.id), o);
      } catch { /* skip */ }
    }
  } catch { /* skip */ }
  return map;
}

function readCodexSessionCwd(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, 4096, 0);
    fs.closeSync(fd);
    const first = buf.subarray(0, n).toString('utf8').split('\n')[0];
    if (!first) return '';
    const o = JSON.parse(first);
    return String(o?.payload?.cwd || '');
  } catch {
    return '';
  }
}

function listRecentCodexSessions(limit = 20, { matchCwd = '' } = {}) {
  const sessRoot = path.join(os.homedir(), '.codex', 'sessions');
  if (!fs.existsSync(sessRoot)) return [];
  const idxMap = readCodexSessionIndex();
  const normCwd = matchCwd ? path.resolve(matchCwd).toLowerCase() : '';
  const items = [];

  const walk = (dir, depth = 0) => {
    if (depth > 4) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        try {
          const st = fs.statSync(p);
          const uuidMatch = e.name.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i);
          const id = uuidMatch ? uuidMatch[1] : e.name.replace(/\.jsonl$/, '');
          const meta = idxMap.get(id);
          items.push({
            harness: 'codex',
            targetId: id,
            shortCode: id.slice(0, 8),
            title: meta?.thread_name || e.name.replace(/\.jsonl$/, ''),
            mtimeMs: st.mtimeMs,
            transcriptPath: p,
            fullTranscriptPath: p,
          });
        } catch { /* skip */ }
      }
    }
  };
  walk(sessRoot);
  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (normCwd) {
    const matched = items.filter((it) => {
      const c = readCodexSessionCwd(it.transcriptPath);
      return c && path.resolve(c).toLowerCase() === normCwd;
    });
    if (matched.length) return matched.slice(0, limit);
  }
  return items.slice(0, limit);
}

export async function resolveSelfSession({ harnessHint = '', workspace = process.cwd() } = {}) {
  const hint = String(harnessHint || '').toLowerCase();
  if (process.env.ANTIGRAVITY_CONVERSATION_ID && (!hint || hint === 'antigravity' || hint === 'agy')) {
    const agy = await resolveTarget(process.env.ANTIGRAVITY_CONVERSATION_ID);
    if (agy) return agy;
  }
  if (hint === 'claude' || hint === 'claude_code') {
    const byCwd = listRecentClaudeSessions(1, { matchCwd: workspace })[0] || listRecentClaudeSessions(1)[0];
    if (byCwd) return enrichClaudeTarget(byCwd);
  }
  if (hint === 'codex') {
    const byCwd = listRecentCodexSessions(1, { matchCwd: workspace })[0] || listRecentCodexSessions(1)[0];
    if (byCwd) return { ...byCwd, cwd: readCodexSessionCwd(byCwd.transcriptPath), runState: inferFileRunState(byCwd.transcriptPath, 'codex'), children: [] };
  }
  if (hint === 'antigravity' || hint === 'agy') {
    const top = listRecentAntigravitySessions(1)[0];
    if (top) return { ...top, runState: inferFileRunState(top.transcriptPath, 'antigravity'), children: [] };
  }
  const cwdCandidates = [
    ...listRecentClaudeSessions(1, { matchCwd: workspace }),
    ...listRecentCodexSessions(1, { matchCwd: workspace }),
  ].sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (cwdCandidates[0]) {
    const top = cwdCandidates[0];
    if (top.harness === 'claude_code') return enrichClaudeTarget(top);
    return {
      ...top,
      cwd: top.harness === 'codex' ? readCodexSessionCwd(top.transcriptPath) : '',
      runState: inferFileRunState(top.transcriptPath, top.harness),
      children: [],
    };
  }
  return resolveTarget('latest');
}

export async function spawnAntigravityWatcherSession({ targetId = '', targetTitle = '', model = 'flash' } = {}) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const tok = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !tok) {
    return {
      ok: false,
      reason: 'not_antigravity_env',
      message: 'ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN not present (not inside an Antigravity agent shell).',
    };
  }

  const resolvedId = targetId || process.env.ANTIGRAVITY_CONVERSATION_ID || '';
  if (!resolvedId) {
    return { ok: false, reason: 'missing_target_id', message: 'No target conversation ID found to watch.' };
  }

  let label = targetTitle;
  if (!label) {
    const meta = await callConversationService('GetConversation', { conversationId: resolvedId });
    label = meta?.conversation?.annotations?.title || meta?.conversation?.state?.summary || resolvedId.slice(0, 8);
  }

  const payload = {
    title: `Slopgap Watch: ${String(label).slice(0, 64)}`,
    model,
    tags: ['slopgap-watcher'],
    prompt: [
      {
        text: `/slopgap watch ${resolvedId}\n\nStart recurring read-only /slopgap drift & alignment watch on target conversation ${resolvedId} ("${label}"). Follow the Watcher Evidence Boundary and the Status Line & Green Line Cap strictly: read-only auditing only, never edit watched project files or run project tests.`,
      },
    ],
  };
  if (process.env.ANTIGRAVITY_PROJECT_ID) payload.projectId = process.env.ANTIGRAVITY_PROJECT_ID;

  const created = await callConversationService('CreateConversation', payload);
  if (!created?.conversation?.id) {
    return {
      ok: false,
      reason: 'create_failed',
      message: 'ConversationService/CreateConversation failed (if blocked by terminal sandbox, rerun outside sandbox or open a new conversation and run `/slopgap watch ' + resolvedId + '`).',
      targetId: resolvedId,
    };
  }

  return {
    ok: true,
    watcherId: created.conversation.id,
    watcherModel: model,
    watcherTitle: created.conversation.annotations?.title || payload.title,
    targetId: resolvedId,
    targetTitle: label,
  };
}

export function discoverLocalHarnesses() {
  const home = os.homedir();
  const agySessions = listRecentAntigravitySessions(50);
  const claudeSessions = listRecentClaudeSessions(50);
  const codexSessions = listRecentCodexSessions(50);
  return {
    antigravity: {
      detected: fs.existsSync(path.join(home, '.gemini', 'antigravity')) || fs.existsSync(path.join(home, '.gemini', 'config')),
      skillInstalled: fs.existsSync(path.join(home, '.gemini', 'config', 'skills', 'slopgap', 'SKILL.md'))
        || fs.existsSync(path.join(process.cwd(), '.agents', 'skills', 'slopgap', 'SKILL.md')),
      sessionCount: agySessions.length,
    },
    claude_code: {
      detected: fs.existsSync(path.join(home, '.claude')),
      skillInstalled: fs.existsSync(path.join(home, '.claude', 'skills', 'slopgap', 'SKILL.md'))
        || fs.existsSync(path.join(process.cwd(), '.claude', 'skills', 'slopgap', 'SKILL.md')),
      sessionCount: claudeSessions.length,
    },
    codex: {
      detected: fs.existsSync(path.join(home, '.codex')),
      skillInstalled: fs.existsSync(path.join(home, '.codex', 'skills', 'slopgap', 'SKILL.md'))
        || fs.existsSync(path.join(process.cwd(), '.codex', 'skills', 'slopgap', 'SKILL.md')),
      sessionCount: codexSessions.length,
    },
  };
}

function inferFileRunState(filePath, harness) {
  try {
    const st = fs.statSync(filePath);
    const ageMs = Date.now() - st.mtimeMs;
    if (harness === 'codex') {
      const tailBuf = Buffer.alloc(Math.min(4096, st.size));
      const fd = fs.openSync(filePath, 'r');
      fs.readSync(fd, tailBuf, 0, tailBuf.length, Math.max(0, st.size - tailBuf.length));
      fs.closeSync(fd);
      const tailStr = tailBuf.toString('utf8');
      if (/"type"\s*:\s*"task_complete"/.test(tailStr)) return 'IDLE';
    }
    return ageMs < 90000 ? 'RUNNING' : 'IDLE';
  } catch {
    return 'UNKNOWN';
  }
}

export async function resolveTarget(targetArg) {
  const arg = String(targetArg || '').trim();

  // 1. Direct file path
  if (arg && fs.existsSync(arg) && fs.statSync(arg).isFile()) {
    const harness = detectHarnessFromFile(arg);
    const fullCandidate = arg.endsWith('transcript.jsonl') ? arg.replace(/transcript\.jsonl$/, 'transcript_full.jsonl') : null;
    const base = {
      harness,
      targetId: path.basename(arg, '.jsonl'),
      shortCode: path.basename(arg, '.jsonl').split('-')[0].slice(0, 12),
      title: path.basename(path.dirname(arg)),
      runState: inferFileRunState(arg, harness),
      transcriptPath: path.resolve(arg),
      fullTranscriptPath: fullCandidate && fs.existsSync(fullCandidate) ? path.resolve(fullCandidate) : path.resolve(arg),
      children: [],
    };
    if (harness === 'claude_code') return enrichClaudeTarget(base);
    return base;
  }

  const lower = arg.toLowerCase();

  // 2. Harness-scoped "latest" shortcuts
  if (lower === 'agy:latest' || lower === 'antigravity:latest') {
    const top = listRecentAntigravitySessions(1)[0];
    if (top) return { ...top, runState: inferFileRunState(top.transcriptPath, 'antigravity'), children: [] };
    return null;
  }
  if (lower === 'claude:latest') {
    const top = listRecentClaudeSessions(1)[0];
    if (top) return enrichClaudeTarget(top);
    return null;
  }
  if (lower === 'codex:latest') {
    const top = listRecentCodexSessions(1)[0];
    if (top) return { ...top, cwd: readCodexSessionCwd(top.transcriptPath), runState: inferFileRunState(top.transcriptPath, 'codex'), children: [] };
    return null;
  }
  if (lower === 'latest') {
    const all = [
      ...listRecentAntigravitySessions(3),
      ...listRecentClaudeSessions(3),
      ...listRecentCodexSessions(3),
    ].sort((a, b) => b.mtimeMs - a.mtimeMs);
    const top = all[0];
    if (top) {
      if (top.harness === 'claude_code') return enrichClaudeTarget(top);
      return {
        ...top,
        cwd: top.harness === 'codex' ? readCodexSessionCwd(top.transcriptPath) : '',
        runState: inferFileRunState(top.transcriptPath, top.harness),
        children: [],
      };
    }
    return null;
  }

  // 3. Antigravity resolution (self, UUID/prefix, or ConversationService title)
  const wantedId = (lower === 'self' || !arg) ? (process.env.ANTIGRAVITY_CONVERSATION_ID || '') : arg;
  const agyRecent = listRecentAntigravitySessions(100);
  let matchedAgy = wantedId
    ? agyRecent.find((s) => s.targetId.toLowerCase() === wantedId.toLowerCase() || s.targetId.toLowerCase().startsWith(wantedId.toLowerCase()))
    : null;

  const listRes = await callConversationService('ListConversations', { pageSize: 50, includeArchived: false });
  const convs = listRes?.conversations || [];
  let matchedConvId = matchedAgy?.targetId || null;
  if (!matchedConvId && wantedId) {
    const q = wantedId.toLowerCase();
    const byTitle = convs.find((c) => `${c.annotations?.title || ''} ${c.state?.summary || ''}`.toLowerCase().includes(q) || c.id.toLowerCase().startsWith(q));
    if (byTitle) matchedConvId = byTitle.id;
  }

  if (matchedConvId) {
    const meta = await callConversationService('GetConversation', { conversationId: matchedConvId });
    const c = meta?.conversation || convs.find((x) => x.id === matchedConvId);
    const childRes = await callConversationService('ListConversations', { pageSize: 50, parentConversationId: matchedConvId, includeArchived: false });
    const children = (childRes?.conversations || [])
      .map((ch) => ({ id: ch.id, role: 'CHILD', title: ch.annotations?.title || ch.state?.summary || ch.id, runState: ch.state?.runState || 'UNKNOWN', transcriptPath: getAntigravityTranscriptPath(ch.id) }))
      .filter((ch) => fs.existsSync(ch.transcriptPath));
    const tp = matchedAgy?.transcriptPath || getAntigravityTranscriptPath(matchedConvId);
    const tf = matchedAgy?.fullTranscriptPath || getAntigravityTranscriptPath(matchedConvId, { full: true });
    if (fs.existsSync(tp)) {
      return {
        harness: 'antigravity',
        targetId: matchedConvId,
        shortCode: matchedConvId.slice(0, 8),
        title: c?.annotations?.title || c?.state?.summary || matchedConvId,
        runState: c?.state?.runState || inferFileRunState(tp, 'antigravity'),
        transcriptPath: tp,
        fullTranscriptPath: fs.existsSync(tf) ? tf : tp,
        children,
      };
    }
  }

  // 4. Claude Code resolution (Claude Desktop local_ ID + session_namer ledger + direct ~/.claude/projects scan, preferring newest)
  if (arg && lower !== 'self') {
    const ledgerRows = readClaudeLedgerRows();

    // 4A. Claude Desktop `local_<uuid>` wrapper ID -> exact cliSessionId .jsonl
    if (/^local_[A-Za-z0-9_-]{8,}$/i.test(arg)) {
      const desktopMeta = resolveClaudeDesktopLocalSession(arg);
      if (desktopMeta?.cliSessionId) {
        const tpath = findClaudeTranscriptByUuid(desktopMeta.cliSessionId, desktopMeta.cwd);
        if (tpath) {
          return enrichClaudeTarget({
            harness: 'claude_code',
            targetId: desktopMeta.cliSessionId,
            title: desktopMeta.title || desktopMeta.cliSessionId,
            cwd: desktopMeta.cwd || '',
            transcriptPath: tpath,
            fullTranscriptPath: tpath,
          }, ledgerRows);
        }
      }
    }

    let ledgerCandidate = null;
    if (ledgerRows.length) {
      const want = arg.split('-')[0].toLowerCase();
      const rows = ledgerRows.filter((o) => typeof o.code === 'string' && o.code.split('-')[0].toLowerCase() === want);
      if (rows.length) {
        const newest = rows[rows.length - 1];
        const withSess = [...rows].reverse().find((r) => r.session);
        if (withSess) {
          const cwd = newest.cwd || withSess.cwd || '';
          const tpath = findClaudeTranscriptByUuid(withSess.session, cwd);
          if (tpath) {
            let mtimeMs = 0;
            try { mtimeMs = fs.statSync(tpath).mtimeMs; } catch { /* ignore */ }
            ledgerCandidate = {
              harness: 'claude_code',
              targetId: newest.code,
              code: newest.code,
              shortCode: newest.code.split('-')[0],
              title: newest.title || newest.code,
              cwd,
              mtimeMs,
              transcriptPath: tpath,
              fullTranscriptPath: tpath,
            };
          }
        }
      }
    }

    const isWatcherTitle = (t) => /^(?:WATCHER_SLOPGAP_|SG\d{3,}\s*:\s*SLOPGAP\s+(?:GUARD|ANTI-DRIFT)|\/?slopgap\b)/i.test(String(t || '').trim());
    const explicitlyWantsWatcher = /^(?:watcher_slopgap_|sg\d{3,}\s*:\s*slopgap\s+(?:guard|anti-drift)|\/?slopgap\b)/i.test(lower);
    const isClaudeWatcherTranscript = (fp) => {
      if (!fp || !fs.existsSync(fp)) return false;
      try {
        const fd = fs.openSync(fp, 'r');
        const buf = Buffer.alloc(24 * 1024);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        const lines = buf.subarray(0, n).toString('utf8').split(/\r?\n/);
        for (const line of lines) {
          if (!line.trim()) continue;
          let o;
          try { o = JSON.parse(line); } catch { continue; }
          if (o?.type !== 'user') continue;
          const content = o.message?.content;
          const raw = typeof content === 'string'
            ? content
            : Array.isArray(content)
              ? content.filter((b) => b && b.type === 'text' && b.text).map((b) => String(b.text)).join('\n')
              : '';
          const txt = raw.trim();
          if (!txt) continue;
          if (/<command-name>\s*\/?slopgap\b/i.test(txt)) return true;
          if (/^\/?slopgap(?:\s|$)/i.test(txt)) return true;
          if (CLAUDE_MACHINE_MARKERS.some((m) => txt.includes(m))) continue;
          return false;
        }
      } catch { /* ignore */ }
      return false;
    };
    const isWatcherSession = (s, ct = '') => {
      if (explicitlyWantsWatcher) return false;
      if (isWatcherTitle(s.title) || (ct && isWatcherTitle(ct))) return true;
      return isClaudeWatcherTranscript(s.transcriptPath);
    };
    const claudeAll = listRecentClaudeSessions(500);

    // Prefer exact UUID / 8+ char UUID prefix first; never let a watcher tab hijack a worker code/title
    let claudeMatch = claudeAll.find(
      (s) => s.targetId.toLowerCase() === lower || (lower.length >= 8 && s.targetId.toLowerCase().startsWith(lower))
    );
    const claudeMatchedById = Boolean(claudeMatch);
    if (!claudeMatch) {
      // Check live customTitle on recent sessions FIRST (exact match beats substring; skip watcher sessions)
      let partialCustom = null;
      for (const s of claudeAll) {
        const ct = readClaudeCustomTitle(s.transcriptPath);
        if (!ct) continue;
        if (isWatcherSession(s, ct)) continue;
        const ctLow = ct.toLowerCase();
        if (ctLow === lower) {
          claudeMatch = { ...s, title: ct };
          break;
        }
        if (!partialCustom && ctLow.includes(lower)) {
          partialCustom = { ...s, title: ct };
        }
      }
      if (!claudeMatch && partialCustom) claudeMatch = partialCustom;
    }
    if (!claudeMatch) {
      claudeMatch = claudeAll.find((s) => {
        const ct = readClaudeCustomTitle(s.transcriptPath);
        if (isWatcherSession(s, ct)) return false;
        return s.title.toLowerCase().includes(lower);
      });
    }

    // Exact ledger session-code match (e.g. G188 -> G188-261130-1614) always beats a title substring match
    if (ledgerCandidate && claudeMatch) {
      const pick = claudeMatchedById
        ? claudeMatch
        : ledgerCandidate;
      return enrichClaudeTarget(pick, ledgerRows);
    }
    if (ledgerCandidate) return enrichClaudeTarget(ledgerCandidate, ledgerRows);
    if (claudeMatch) return enrichClaudeTarget(claudeMatch, ledgerRows);

    // 4B. Claude Code subagent transcript lookup (<project>/<session>/subagents/agent-*.jsonl)
    const subMatch = findClaudeSubagentTranscript(arg);
    if (subMatch) return subMatch;

    // 5. Codex resolution (UUID, prefix, or thread name in ~/.codex/sessions)
    const codexAll = listRecentCodexSessions(100);
    const codexMatch = codexAll.find(
      (s) => s.targetId.toLowerCase() === lower || s.targetId.toLowerCase().startsWith(lower) || s.title.toLowerCase().includes(lower)
    );
    if (codexMatch) {
      return {
        ...codexMatch,
        cwd: readCodexSessionCwd(codexMatch.transcriptPath),
        runState: inferFileRunState(codexMatch.transcriptPath, 'codex'),
        children: [],
      };
    }
  }

  if (!arg || lower === 'self') {
    return resolveTarget('latest');
  }

  return null;
}

export function findClaudeSubagentTranscript(agentArg, { projectsDir = path.join(os.homedir(), '.claude', 'projects') } = {}) {
  const raw = String(agentArg || '').trim();
  if (!raw || !projectsDir || !fs.existsSync(projectsDir)) return null;
  const lower = raw.toLowerCase().replace(/\.jsonl$/i, '');
  const bare = lower.replace(/^agent-/i, '');
  const withPrefix = lower.startsWith('agent-') ? lower : `agent-${lower}`;
  const matches = [];

  try {
    for (const proj of fs.readdirSync(projectsDir)) {
      const pDir = path.join(projectsDir, proj);
      let stProj;
      try { stProj = fs.statSync(pDir); } catch { continue; }
      if (!stProj.isDirectory()) continue;

      let entries;
      try { entries = fs.readdirSync(pDir, { withFileTypes: true }); } catch { continue; }
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        const subDir = path.join(pDir, ent.name, 'subagents');
        if (!fs.existsSync(subDir)) continue;
        let subFiles;
        try { subFiles = fs.readdirSync(subDir); } catch { continue; }
        for (const f of subFiles) {
          if (!f.endsWith('.jsonl')) continue;
          const stem = f.slice(0, -6);
          const stemLower = stem.toLowerCase();
          const stemBare = stemLower.replace(/^agent-/i, '');
          const exact = stemLower === lower || stemLower === withPrefix || stemBare === bare;
          const prefix = !exact && bare.length >= 6 && (stemLower.startsWith(lower) || stemLower.startsWith(withPrefix) || stemBare.startsWith(bare));
          if (!exact && !prefix) continue;
          const tj = path.join(subDir, f);
          try {
            const st = fs.statSync(tj);
            if (!st.isFile()) continue;
            let desc = stem;
            const metaPath = path.join(subDir, `${stem}.meta.json`);
            if (fs.existsSync(metaPath)) {
              try { desc = JSON.parse(fs.readFileSync(metaPath, 'utf8')).description || stem; } catch { /* keep */ }
            }
            const parentPath = path.join(pDir, `${ent.name}.jsonl`);
            const cwd = readClaudeSessionCwd(parentPath) || readClaudeSessionCwd(tj) || '';
            matches.push({
              exact,
              mtimeMs: st.mtimeMs,
              target: {
                harness: 'claude_code',
                targetId: stem,
                shortCode: stem,
                title: desc.slice(0, 120),
                cwd,
                runState: inferFileRunState(tj, 'claude_code'),
                transcriptPath: tj,
                fullTranscriptPath: tj,
                subagents: [],
                childSessions: [],
                children: [],
                isSubagent: true,
              },
            });
          } catch { /* skip */ }
        }
      }
    }
  } catch { /* ignore */ }

  if (!matches.length) return null;
  matches.sort((a, b) => (Number(b.exact) - Number(a.exact)) || (b.mtimeMs - a.mtimeMs));
  return matches[0].target;
}

export function discoverClaudeSubagents(transcriptPath) {
  if (!transcriptPath) return [];
  const subDir = path.join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents');
  if (!fs.existsSync(subDir)) return [];
  const out = [];
  for (const f of fs.readdirSync(subDir).filter((x) => /^agent-.*\.meta\.json$/.test(x))) {
    const id = f.replace('.meta.json', '');
    const tj = path.join(subDir, `${id}.jsonl`);
    if (!fs.existsSync(tj)) continue;
    let desc = id;
    try { desc = JSON.parse(fs.readFileSync(path.join(subDir, f), 'utf8')).description || id; } catch { /* keep */ }
    out.push({ id, role: 'SUBAGENT', title: desc.slice(0, 120), runState: 'SUBAGENT', newest: readTailTimestamp(tj), transcriptPath: tj });
  }
  return out;
}

export function detectHarnessFromFile(filePath) {
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(8192);
  const n = fs.readSync(fd, buf, 0, 8192, 0);
  fs.closeSync(fd);
  const lines = buf.subarray(0, n).toString('utf8').split('\n').filter((l) => l.trim()).slice(0, 5);
  for (const line of lines) {
    try {
      const o = JSON.parse(line);
      if (o.type === 'session_meta' || o.type === 'response_item' || o.type === 'turn_context' || o.type === 'event_msg' || o.type === 'token_usage_record') return 'codex';
      if ('step_index' in o && ('source' in o || o.type === 'USER_INPUT' || o.type === 'PLANNER_RESPONSE')) return 'antigravity';
      if ('message' in o || o.type === 'user' || o.type === 'assistant' || o.type === 'queue-operation') return 'claude_code';
    } catch { /* next line */ }
  }
  return 'unknown';
}

export function readIncrementalJsonl(filePath, byteOffset = 0) {
  if (!fs.existsSync(filePath)) return { rows: [], nextOffset: byteOffset, fileSize: 0 };
  const st = fs.statSync(filePath);
  const start = byteOffset > st.size ? 0 : byteOffset;
  if (start >= st.size) return { rows: [], nextOffset: st.size, fileSize: st.size };

  const len = st.size - start;
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(filePath, 'r');
  fs.readSync(fd, buf, 0, len, start);
  fs.closeSync(fd);

  const raw = buf.toString('utf8');
  const lastNl = raw.lastIndexOf('\n');
  if (lastNl === -1) {
    try { return { rows: [JSON.parse(raw)], nextOffset: st.size, fileSize: st.size }; }
    catch { return { rows: [], nextOffset: start, fileSize: st.size }; }
  }
  const usable = raw.slice(0, lastNl + 1);
  const nextOffset = start + Buffer.byteLength(usable, 'utf8');
  const rows = [];
  for (const line of usable.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try { rows.push(JSON.parse(t)); } catch { /* skip */ }
  }
  return { rows, nextOffset, fileSize: st.size };
}

function parseApplyPatchArgs(patchText) {
  const s = String(patchText || '');
  const files = [...s.matchAll(/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/gm)].map((m) => m[1].trim());
  const removed = [...s.matchAll(/^-(?!-{2})(.*)$/gm)].map((m) => m[1]).join('\n');
  const added = [...s.matchAll(/^\+(?!\+{2})(.*)$/gm)].map((m) => m[1]).join('\n');
  return {
    path: files[0] || 'patch',
    old_string: removed,
    new_string: added || s,
  };
}

export function summarizeToolCall(toolName, args, step_index, ts, id = '') {
  const normArgs = (toolName === 'apply_patch' && typeof args === 'string')
    ? parseApplyPatchArgs(args)
    : (typeof args === 'string' ? { command: args } : (args || {}));

  const isHandback = toolName === 'SubagentHandback';
  const target = String(
    normArgs.Path || normArgs.file_path || normArgs.path
    || normArgs.CommandLine || normArgs.command || normArgs.cmd
    || normArgs.Role || normArgs.description || normArgs.to || normArgs.name
    || normArgs.action || normArgs.query || normArgs.url
    || (isHandback ? 'subagent_handback' : '')
  );
  const isShell = SHELL_TOOL_NAMES.has(toolName);
  const isReadTool = ['read_file', 'Read', 'view_file'].includes(toolName);
  const isClaudeBrowserReadOnlyVisual = toolName === 'mcp__Claude_Browser__computer'
    && /^(?:screenshot|zoom)$/i.test(String(normArgs.action || ''));
  const batchActions = toolName === 'mcp__Claude_Browser__browser_batch' && Array.isArray(normArgs.actions)
    ? normArgs.actions
    : [];
  const isClaudeBrowserBatchVisual = batchActions.some(
    (a) => /^(?:screenshot|zoom)$/i.test(String(a?.input?.action || a?.action || ''))
  );
  const isClaudeBrowserBatchReadOnly = isClaudeBrowserBatchVisual && batchActions.every(
    (a) => /^(?:screenshot|zoom|read_page)$/i.test(String(a?.input?.action || a?.action || a?.name || ''))
  );
  const isPlaywrightCodeScreenshot = /playwright.*run_code/i.test(toolName)
    && /\.screenshot\s*\(/i.test(String(normArgs.code || ''));
  const isImageRead = isReadTool && /\.(?:png|jpe?g|webp|gif|bmp)$/i.test(target);

  const mutating = isShell
    ? isMutatingShellCommand(target)
    : MUTATING_TOOLS.has(toolName) || (
      !READ_ONLY_TOOLS.has(toolName)
      && !VISUAL_TOOLS.has(toolName)
      && !isClaudeBrowserReadOnlyVisual
      && !isClaudeBrowserBatchReadOnly
      && !NON_MUTATING_BOOKKEEPING_RE.test(toolName)
    );
  const isWriteEdit = ['write_file', 'edit_file', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'patch', 'create_file'].includes(toolName);
  const code_edit = isWriteEdit && !NON_CODE_FILE_RE.test(target);
  const governance_write = (isWriteEdit && GOVERNANCE_FILE_RE.test(target)) || ['invoke_subagent', 'swarm', 'Agent', 'Task', 'spawn_agent'].includes(toolName);
  const test_edit = isWriteEdit && TEST_FILE_RE.test(target);
  const test_run = isShell && isTestCommand(target);
  const build_run = isShell && isBuildCommand(target);
  const search_or_read = ['read_file', 'Read', 'Grep', 'Glob', 'LS', 'view_file', 'grep_search'].includes(toolName)
    || (isShell && /\b(?:grep|rg|Select-String|find|Get-ChildItem|ls|dir|cat|Get-Content)\b/i.test(target));
  const visual_capture = VISUAL_TOOLS.has(toolName)
    || (toolName === 'invoke_subagent' && String(normArgs.TypeName || '').toLowerCase() === 'browser')
    || isClaudeBrowserReadOnlyVisual
    || isClaudeBrowserBatchVisual
    || isPlaywrightCodeScreenshot
    || isImageRead;
  const child_spawn = ['invoke_subagent', 'swarm', 'Agent', 'Task', 'spawn_agent'].includes(toolName);
  const run_in_background = Boolean(normArgs.run_in_background);
  const startLine = normArgs.StartLine ?? normArgs.offset ?? null;
  const endLine = normArgs.EndLine ?? (normArgs.offset != null && normArgs.limit != null ? Number(normArgs.offset) + Number(normArgs.limit) : normArgs.limit ?? null);
  const partial_read = Boolean(
    (isReadTool && (startLine != null || endLine != null))
    || (isShell && !test_run && !build_run && /\b(?:head|tail|Select-Object\s+-First|Select-Object\s+-Last|sed\s+-n)\b/i.test(target))
  );
  const read_range = partial_read
    ? (isReadTool ? `${path.basename(target)} (slice ${startLine ?? 1}..${endLine ?? '?'})` : `${headTailClip(target, 120)} (partial shell slice)`)
    : (isReadTool && target ? `${path.basename(target)} (full read)` : '');
  const memory_read = Boolean(target && /(?:^|[\\/])(?:MEMORY\.md|memory[\\/][^\\/]+|HANDOFF(?:_R\d+)?\.md|CLAUDE\.local\.md)$/i.test(target));
  const web_or_search = ['search_web', 'WebSearch', 'WebFetch', 'Grep', 'Glob', 'grep_search'].includes(toolName)
    || (isShell && /\b(?:curl|wget|Invoke-WebRequest|rg|grep|Select-String)\b/i.test(target));

  const previewLimit = (governance_write || child_spawn || isHandback || toolName === 'SendMessage') ? 4000 : 1200;
  let beforeExcerpt = '';
  if (normArgs.Target || normArgs.old_string) beforeExcerpt = headTailClip(normArgs.Target || normArgs.old_string, 1200);

  let payloadPreview = '';
  let rawPayloadFull = '';
  if (normArgs.Content || normArgs.content) { rawPayloadFull = String(normArgs.Content || normArgs.content); payloadPreview = headTailClip(rawPayloadFull, previewLimit); }
  else if (normArgs.Replacement || normArgs.new_string) { rawPayloadFull = String(normArgs.Replacement || normArgs.new_string); payloadPreview = headTailClip(rawPayloadFull, previewLimit); }
  else if (normArgs.Prompt || normArgs.prompt) { rawPayloadFull = String(normArgs.Prompt || normArgs.prompt); payloadPreview = headTailClip(rawPayloadFull, previewLimit); }
  else if (normArgs.brief) { rawPayloadFull = String(normArgs.brief); payloadPreview = headTailClip(rawPayloadFull, previewLimit); }
  else if (normArgs.message) { rawPayloadFull = String(normArgs.message); payloadPreview = headTailClip(rawPayloadFull, previewLimit); }
  else if (normArgs.summary) { rawPayloadFull = String(normArgs.summary); payloadPreview = headTailClip(rawPayloadFull, previewLimit); }
  else if (normArgs.CommandLine || normArgs.command || normArgs.cmd) { rawPayloadFull = String(normArgs.CommandLine || normArgs.command || normArgs.cmd); payloadPreview = headTailClip(rawPayloadFull, 900); }

  return {
    kind: 'tool_call', id, step_index, ts, tool: toolName, target: headTailClip(target, 280),
    raw_target: target.slice(0, 1200),
    before_excerpt: beforeExcerpt,
    payload_preview: payloadPreview,
    full_payload: rawPayloadFull.slice(0, 24000),
    mutating, is_write_edit: isWriteEdit, code_edit, governance_write, test_edit,
    test_run, build_run, search_or_read, visual_capture, child_spawn, run_in_background,
    subagent_handback: isHandback,
    partial_read, read_range, memory_read, web_or_search,
  };
}

function flattenCodexTextContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c) => {
      if (typeof c === 'string') return c;
      if (c && typeof c.text === 'string') return c.text;
      if (c && typeof c.content === 'string') return c.content;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

function parseCodexToolInput(raw) {
  if (raw == null) return {};
  if (typeof raw === 'object') return raw;
  const s = String(raw).trim();
  if (!s) return {};
  if (s.startsWith('{') && s.endsWith('}')) {
    try { return JSON.parse(s); } catch { /* treat as raw command/patch string */ }
  }
  return s;
}

export function normalizeEvents(rawRows, harness, startIdx = 0) {
  const events = [];
  let lastUsage = null;
  let lastToolCallMeta = null;
  let lastAssistantChat = '';

  // 1. Antigravity
  if (harness === 'antigravity') {
    for (const r of rawRows) {
      const step = r.step_index ?? null;
      const ts = r.created_at || '';
      if (r.type === 'USER_INPUT' && r.source === 'USER_EXPLICIT') {
        const text = extractAntigravityUserText(r.content || '');
        if (text) events.push({ kind: 'user', step_index: step, ts, text, prior_assistant_text: lastAssistantChat });
        continue;
      }
      if (r.type === 'SYSTEM_MESSAGE' || r.type === 'CHECKPOINT' || r.source === 'SYSTEM') {
        events.push({ kind: 'machine', step_index: step, ts, text: headTailClip(r.content || '', 500) });
        continue;
      }
      if (r.type === 'PLANNER_RESPONSE') {
        if (typeof r.input_tokens === 'number' || typeof r.cache_read_tokens === 'number') {
          lastUsage = { model: r.model || '', context_tokens: (r.input_tokens || 0) + (r.cache_read_tokens || 0), output_tokens: r.output_tokens || 0, ts };
        }
        if (r.thinking) events.push({ kind: 'thinking', step_index: step, ts, text: String(r.thinking) });
        if (Array.isArray(r.tool_calls)) {
          for (const tc of r.tool_calls) {
            const ev = summarizeToolCall(tc.name || 'unknown', cleanArgs(tc.args || {}), step, ts);
            lastToolCallMeta = ev;
            events.push(ev);
          }
        }
        if (r.content) { lastAssistantChat = String(r.content); events.push({ kind: 'assistant_chat', step_index: step, ts, text: lastAssistantChat }); }
        continue;
      }
      if (r.type === 'GENERIC' && r.source === 'MODEL') {
        const text = String(r.content || '');
        const looksLikeFileRead = /^(?:Created At:.*\nCompleted At:.*\n)+(?:Showing lines |Partial read )/m.test(text);
        const exitMatch = text.match(/Command exited with code (\d+)/);
        const nonZeroExit = exitMatch && Number(exitMatch[1]) !== 0;
        const explicitErr = r.status !== 'DONE' || nonZeroExit || (!looksLikeFileRead && /\b(?:Error:|TypeError:|SyntaxError:|ENOENT|EACCES|PermissionError|FAILED)\b/.test(text.slice(0, 600)));
        events.push({ kind: 'tool_result', step_index: step, ts, tool: lastToolCallMeta?.tool || 'tool', target: lastToolCallMeta?.target || '', is_error: Boolean(explicitErr), text });
      }
    }
    return { events, lastUsage };
  }

  // 2. Codex (OpenAI Codex CLI / App rollout JSONL)
  if (harness === 'codex') {
    const toolMetaById = new Map();
    let activeModel = '';
    const seenResponseMsgKeys = new Set();

    for (let i = 0; i < rawRows.length; i++) {
      const r = rawRows[i];
      const step = typeof r.ordinal === 'number' ? r.ordinal : (startIdx + i);
      const ts = r.timestamp || '';
      const p = r.payload || {};

      if (r.type === 'turn_context' && p.model) {
        activeModel = String(p.model);
        continue;
      }
      if (r.type === 'token_usage_record' && p.usage) {
        const u = p.usage;
        lastUsage = {
          model: activeModel,
          context_tokens: (u.input_tokens || 0) + (u.cached_input_tokens || 0),
          output_tokens: u.output_tokens || 0,
          ts,
        };
        continue;
      }
      if (r.type === 'event_msg') {
        if (p.type === 'token_count' && p.info?.last_token_usage) {
          const u = p.info.last_token_usage;
          lastUsage = {
            model: activeModel,
            context_tokens: (u.input_tokens || 0) + (u.cached_input_tokens || 0),
            output_tokens: u.output_tokens || 0,
            ts,
          };
        } else if (p.type === 'user_message' && p.message) {
          const clean = unwrapPastedContent(p.message);
          const dedupKey = `u:${clean.slice(0, 120)}`;
          if (clean && !CODEX_BOILERPLATE_RE.test(clean) && !seenResponseMsgKeys.has(dedupKey)) {
            seenResponseMsgKeys.add(dedupKey);
            events.push({ kind: 'user', step_index: step, ts, text: clean, prior_assistant_text: lastAssistantChat });
          }
        } else if (p.type === 'agent_message' && p.message) {
          const txt = String(p.message).trim();
          const dedupKey = `a:${txt.slice(0, 120)}`;
          if (txt && !seenResponseMsgKeys.has(dedupKey)) {
            seenResponseMsgKeys.add(dedupKey);
            lastAssistantChat = txt;
            events.push({ kind: 'assistant_chat', step_index: step, ts, text: txt });
          }
        } else if (p.type === 'item_completed' && p.item?.type === 'Reasoning') {
          const sum = Array.isArray(p.item.summary_text) ? p.item.summary_text.join('\n').trim() : String(p.item.summary_text || '').trim();
          if (sum) events.push({ kind: 'thinking', step_index: step, ts, text: sum });
        }
        continue;
      }

      if (r.type === 'response_item') {
        if (p.type === 'message') {
          const text = unwrapPastedContent(flattenCodexTextContent(p.content)).trim();
          if (!text) continue;
          if (p.role === 'user') {
            if (CODEX_BOILERPLATE_RE.test(text)) {
              events.push({ kind: 'machine', step_index: step, ts, text: headTailClip(text, 400) });
            } else {
              seenResponseMsgKeys.add(`u:${text.slice(0, 120)}`);
              events.push({ kind: 'user', step_index: step, ts, text, prior_assistant_text: lastAssistantChat });
            }
          } else if (p.role === 'assistant') {
            seenResponseMsgKeys.add(`a:${text.slice(0, 120)}`);
            lastAssistantChat = text;
            events.push({ kind: 'assistant_chat', step_index: step, ts, text });
          }
        } else if (p.type === 'reasoning') {
          const sum = Array.isArray(p.summary)
            ? p.summary.map((s) => (typeof s === 'string' ? s : s.text || '')).filter(Boolean).join('\n').trim()
            : '';
          if (sum) events.push({ kind: 'thinking', step_index: step, ts, text: sum });
        } else if (p.type === 'custom_tool_call' || p.type === 'function_call') {
          const toolName = p.name || 'exec';
          const parsed = parseCodexToolInput(p.input ?? p.arguments);
          const ev = summarizeToolCall(toolName, typeof parsed === 'object' ? cleanArgs(parsed) : parsed, step, ts, p.call_id || '');
          lastToolCallMeta = ev;
          if (p.call_id) toolMetaById.set(p.call_id, { tool: ev.tool, target: ev.target });
          events.push(ev);
        } else if (p.type === 'custom_tool_call_output' || p.type === 'function_call_output') {
          const rawOut = typeof p.output === 'string'
            ? p.output
            : Array.isArray(p.output)
              ? p.output.map((c) => (typeof c === 'string' ? c : c.text || JSON.stringify(c))).join('\n')
              : JSON.stringify(p.output || '');
          const tm = toolMetaById.get(p.call_id) || { tool: lastToolCallMeta?.tool || 'exec', target: lastToolCallMeta?.target || '' };
          const exitMatch = rawOut.match(/(?:Process exited with code|Exit code:?|Command exited with code)\s*(\d+)/i);
          const nonZero = exitMatch && Number(exitMatch[1]) !== 0;
          const isErr = Boolean(nonZero || /\b(?:Error:|TypeError:|SyntaxError:|ENOENT|EACCES|PermissionError|FAILED)\b/.test(rawOut.slice(0, 600)));
          events.push({ kind: 'tool_result', tool_use_id: p.call_id || '', step_index: step, ts, tool: tm.tool, target: tm.target, is_error: isErr, text: rawOut });
        }
      }
    }
    return { events, lastUsage };
  }

  // 3. Claude Code
  const toolMetaById = new Map();
  const pushClaudeUserText = (rawText, rawRow, isMetaOrNonHuman, step, ts) => {
    const cleanText = unwrapPastedContent(rawText);
    if (!cleanText) return;
    if (!isMetaOrNonHuman) {
      const slashHuman = extractHumanClaudeSlashCommand(cleanText, rawRow);
      if (slashHuman) {
        events.push({ kind: 'user', step_index: step, ts, text: slashHuman, prior_assistant_text: lastAssistantChat });
        return;
      }
    }
    const isMach = isMetaOrNonHuman || CLAUDE_MACHINE_MARKERS.some((m) => cleanText.includes(m));
    events.push(isMach
      ? { kind: 'machine', step_index: step, ts, text: cleanText }
      : { kind: 'user', step_index: step, ts, text: cleanText, prior_assistant_text: lastAssistantChat });
  };

  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i];
    const step = startIdx + i;
    const ts = r.timestamp || '';
    const msg = r.message || {};
    if (r.type === 'assistant' && msg.usage) {
      const u = msg.usage;
      lastUsage = { model: msg.model || '', context_tokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), output_tokens: u.output_tokens || 0, ts };
    }
    if (r.type === 'api-request-blob') {
      const content = msg.content;
      const rawText = typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.filter((b) => b && b.type === 'text' && b.text).map((b) => String(b.text)).join('\n')
          : '';
      if (rawText && /<(?:agent-message|task-notification)\b/i.test(rawText)) {
        events.push({ kind: 'machine', step_index: step, ts, text: rawText });
      }
      continue;
    }
    if (r.type === 'attachment' && r.attachment?.type === 'queued_command' && typeof r.attachment.prompt === 'string') {
      const isMetaOrNonHuman = isMachineRowMetadata(r)
        || (r.attachment.origin != null && isMachineRowMetadata({ origin: r.attachment.origin }));
      pushClaudeUserText(r.attachment.prompt, r, isMetaOrNonHuman, step, ts);
      continue;
    }
    if (r.type === 'user') {
      const isMetaOrNonHuman = isMachineRowMetadata(r);
      const content = msg.content;
      if (typeof content === 'string') {
        pushClaudeUserText(content, r, isMetaOrNonHuman, step, ts);
      } else if (Array.isArray(content)) {
        for (const blk of content) {
          if (blk.type === 'text') {
            pushClaudeUserText(blk.text || '', r, isMetaOrNonHuman, step, ts);
          } else if (blk.type === 'tool_result') {
            const rawText = typeof blk.content === 'string' ? blk.content : Array.isArray(blk.content) ? blk.content.map((c) => c.text || '').join('\n') : JSON.stringify(blk.content || '');
            const tm = toolMetaById.get(blk.tool_use_id) || { tool: lastToolCallMeta?.tool || 'tool', target: lastToolCallMeta?.target || '' };
            events.push({ kind: 'tool_result', tool_use_id: blk.tool_use_id || '', step_index: step, ts, tool: tm.tool, target: tm.target, is_error: Boolean(blk.is_error), text: rawText });
          }
        }
      }
      continue;
    }
    if (r.type === 'assistant' && Array.isArray(msg.content)) {
      for (const blk of msg.content) {
        if (blk.type === 'thinking' && blk.thinking) events.push({ kind: 'thinking', step_index: step, ts, text: String(blk.thinking) });
        else if (blk.type === 'text' && blk.text) { lastAssistantChat = String(blk.text); events.push({ kind: 'assistant_chat', step_index: step, ts, text: lastAssistantChat }); }
        else if (blk.type === 'tool_use') {
          const ev = summarizeToolCall(blk.name || 'unknown', blk.input || {}, step, ts, blk.id || '');
          lastToolCallMeta = ev;
          if (blk.id) toolMetaById.set(blk.id, { tool: ev.tool, target: ev.target });
          events.push(ev);
        }
      }
    }
  }
  return { events, lastUsage };
}

export function detectClaudeTurnState(events, { nowMs = Date.now(), subagents = [] } = {}) {
  if (!events.length) return { state: 'NO_DATA', voiceKind: null, detail: 'no events' };

  const pendingTools = new Map();
  const toolCallById = new Map();
  const activeBgAgents = new Map();
  const activeBgTasks = new Map();
  const completedAgentIds = new Set();
  let lastNonMachine = null;
  let lastAssistantText = '';

  const parseMs = (ts) => {
    const ms = Date.parse(ts || '');
    return Number.isFinite(ms) ? ms : nowMs;
  };

  for (const ev of events) {
    if (ev.kind === 'machine') {
      const txt = ev.text || '';
      for (const m of txt.matchAll(/<agent-message\s+from=["']([^"']+)["']/gi)) {
        const aid = m[1].trim();
        completedAgentIds.add(aid);
        activeBgAgents.delete(aid);
      }
      if (/<task-notification>/i.test(txt)) {
        const tid = txt.match(/<task-id>\s*([^<\s]+)\s*<\/task-id>/i)?.[1];
        const tuid = txt.match(/<tool-use-id>\s*([^<\s]+)\s*<\/tool-use-id>/i)?.[1];
        if (tid) {
          activeBgTasks.delete(tid);
          activeBgAgents.delete(tid);
          completedAgentIds.add(tid);
        }
        if (tuid) {
          for (const [k, v] of activeBgTasks) if (v.toolUseId === tuid) activeBgTasks.delete(k);
          for (const [k, v] of activeBgAgents) if (v.toolUseId === tuid) { activeBgAgents.delete(k); completedAgentIds.add(k); }
        }
      }
      continue;
    }

    lastNonMachine = ev;

    if (ev.kind === 'tool_call') {
      const key = ev.id || `${ev.tool}:${ev.step_index}`;
      pendingTools.set(key, ev);
      toolCallById.set(key, ev);
    } else if (ev.kind === 'tool_result') {
      const tc = (ev.tool_use_id && toolCallById.get(ev.tool_use_id)) || null;
      if (ev.tool_use_id && pendingTools.has(ev.tool_use_id)) pendingTools.delete(ev.tool_use_id);
      else {
        const firstKey = pendingTools.keys().next().value;
        if (firstKey) pendingTools.delete(firstKey);
      }

      const txt = ev.text || '';
      const evMs = parseMs(ev.ts);

      const asyncAgentMatch = txt.match(/Async agent launched successfully[\s\S]{0,400}?agentId:\s*([A-Za-z0-9_-]+)/i)
        || txt.match(/\bagentId:\s*([A-Za-z0-9_-]{8,})/i);
      if (asyncAgentMatch) {
        const aid = asyncAgentMatch[1];
        if (!completedAgentIds.has(aid)) activeBgAgents.set(aid, { ts: ev.ts, toolUseId: ev.tool_use_id || '' });
      } else if (/Async agent launched successfully/i.test(txt)) {
        const fallbackId = ev.tool_use_id || `bg_agent_${ev.step_index}`;
        activeBgAgents.set(fallbackId, { ts: ev.ts, toolUseId: ev.tool_use_id || '' });
      }

      const monMatch = txt.match(/Monitor started\s*\(\s*task\s+([A-Za-z0-9_-]+)/i);
      if (monMatch) {
        const tid = monMatch[1];
        const expMin = Number(txt.match(/expires in\s+(\d+)\s*m/i)?.[1] || 15);
        activeBgTasks.set(tid, { ts: ev.ts, toolUseId: ev.tool_use_id || '', expiresAtMs: evMs + (expMin + 2) * 60 * 1000 });
      }

      const bgCmdMatch = txt.match(/running in background(?: with)?\s*(?:task\s*)?(?:ID|id)[:=\s]+([A-Za-z0-9_-]+)/i);
      if (bgCmdMatch) {
        const tid = bgCmdMatch[1];
        activeBgTasks.set(tid, { ts: ev.ts, toolUseId: ev.tool_use_id || '', expiresAtMs: evMs + 60 * 60 * 1000 });
      } else if (tc?.run_in_background && !ev.is_error && !asyncAgentMatch) {
        const tid = ev.tool_use_id || `bg_task_${ev.step_index}`;
        activeBgTasks.set(tid, { ts: ev.ts, toolUseId: ev.tool_use_id || '', expiresAtMs: evMs + 60 * 60 * 1000 });
      }
    } else if (ev.kind === 'assistant_chat') {
      lastAssistantText = ev.text;
    }
  }

  for (const [tid, info] of activeBgTasks) {
    if (info.expiresAtMs && nowMs > info.expiresAtMs) activeBgTasks.delete(tid);
  }

  for (const tc of pendingTools.values()) {
    if (tc.tool === 'AskUserQuestion') return { state: 'CARD_OPEN', voiceKind: 'card', detail: 'Pending AskUserQuestion card waiting on user' };
  }
  for (const tc of pendingTools.values()) {
    if (tc.child_spawn) return { state: 'WAITING_SUBAGENTS', voiceKind: null, detail: `Pending foreground ${tc.tool} call` };
  }
  if (activeBgAgents.size > 0) {
    return { state: 'WAITING_SUBAGENTS', voiceKind: null, detail: `${activeBgAgents.size} background subagent(s) still running (${[...activeBgAgents.keys()].join(', ')})` };
  }
  for (const sub of subagents) {
    const cleanId = String(sub.id || '').replace(/^agent-/i, '');
    if (completedAgentIds.has(cleanId) || completedAgentIds.has(sub.id)) continue;
    if (sub.transcriptPath && fs.existsSync(sub.transcriptPath)) {
      if (nowMs - fs.statSync(sub.transcriptPath).mtimeMs <= 120 * 1000) {
        return { state: 'WAITING_SUBAGENTS', voiceKind: null, detail: `Subagent ${sub.id} wrote to disk within last 2m` };
      }
    }
  }
  if (activeBgTasks.size > 0) {
    return { state: 'WAITING_BACKGROUND', voiceKind: null, detail: `${activeBgTasks.size} background task/Monitor active (${[...activeBgTasks.keys()].join(', ')})` };
  }
  if (pendingTools.size > 0 || !lastNonMachine || lastNonMachine.kind === 'user' || lastNonMachine.kind === 'tool_result' || lastNonMachine.kind === 'thinking') {
    return { state: 'WORKING', voiceKind: null, detail: pendingTools.size ? `${pendingTools.size} pending tool(s)` : 'mid-turn' };
  }
  const tailLines = lastAssistantText.trim().split(/\r?\n/).slice(-3).join(' ');
  if (/#\d+\s+(?:SUB|TMR|RUN)\b/i.test(tailLines)) {
    return { state: 'WAITING_SUBAGENTS', voiceKind: null, detail: 'Closing code indicates SUB/TMR/RUN self-resume' };
  }
  return { state: 'STOPPED', voiceKind: 'stopped', detail: 'Final assistant reply with no pending tools, subagents, or background tasks' };
}

export function mapTurnStateToStatusBadge(turnState, { hadError = false, endedBad = false } = {}) {
  if (hadError) return '💥 SESSION ERROR';
  switch (String(turnState || '').toUpperCase()) {
    case 'WORKING':
    case 'RUNNING':
      return '😀 SESSION WORKING';
    case 'WAITING_SUBAGENTS':
    case 'WAITING_BACKGROUND':
      return '💤 SESSION WAITING FOR SUBAGENTS';
    case 'CARD_OPEN':
      return '❓ SESSION STUCK ON QUESTION CARD';
    case 'STOPPED':
    case 'IDLE':
      return endedBad ? '😵 SESSION ENDED BAD' : '❗ SESSION NEEDS YOU';
    case 'NO_DATA':
      return '🙃 SESSION NO DATA';
    default:
      return '😀 SESSION WORKING';
  }
}

function isMonitorOrAgentEvent(text) {
  return /<(?:task-notification|agent-message|subagent_notification)\b/i.test(String(text || ''));
}

function isWatcherNudgeEvent(text) {
  return /<cross-session-message\b[^>]*from-name="[^"]*SLOPGAP\s+(?:GUARD|ANTI-DRIFT)|SLOPGAP\s+watcher\s+nudge|SLOPGAP\s+HOLD\b/i.test(String(text || ''));
}

export function groupIntoTurnUnits(events) {
  const units = [];
  let cur = null;
  let lastUser = null;
  const startUnit = () => ({
    start_step: null, end_step: null, user_turn: lastUser, has_new_user_turn: false,
    watcher_nudge_received: false,
    thinking: [], chat: [], tool_calls: [], tool_results: [], monitor_events: [],
  });
  for (const ev of events) {
    if (ev.kind === 'user') {
      if (cur && (cur.thinking.length || cur.chat.length || cur.tool_calls.length || cur.monitor_events.length)) { units.push(cur); cur = null; }
      lastUser = ev; cur = startUnit(); cur.has_new_user_turn = true; cur.start_step = ev.step_index; cur.end_step = ev.step_index;
      continue;
    }
    if (ev.kind === 'machine') {
      if (isWatcherNudgeEvent(ev.text)) {
        if (cur && (cur.thinking.length || cur.chat.length || cur.tool_calls.length)) { units.push(cur); cur = null; }
        if (!cur) cur = startUnit();
        if (cur.start_step === null) cur.start_step = ev.step_index;
        cur.end_step = ev.step_index;
        cur.watcher_nudge_received = true;
      } else if (isMonitorOrAgentEvent(ev.text)) {
        if (!cur) cur = startUnit();
        if (cur.start_step === null) cur.start_step = ev.step_index;
        cur.end_step = ev.step_index;
        cur.monitor_events.push({ step_index: ev.step_index, ts: ev.ts, excerpt: headTailClip(ev.text, 500) });
      }
      continue;
    }
    if (!cur) cur = startUnit();
    if (cur.start_step === null) cur.start_step = ev.step_index;
    cur.end_step = ev.step_index;
    if (ev.kind === 'thinking') cur.thinking.push(ev);
    else if (ev.kind === 'assistant_chat') cur.chat.push(ev);
    else if (ev.kind === 'tool_call') cur.tool_calls.push(ev);
    else if (ev.kind === 'tool_result') cur.tool_results.push(ev);
  }
  if (cur && (cur.thinking.length || cur.chat.length || cur.tool_calls.length)) units.push(cur);
  return units;
}

// Splits a long turn unit (> maxToolCalls) into chronological sub-chunks so JEV sees 100% of actions
// without hitting the 12-tool-call keyhole cap or mixing pre-edit claims with post-edit mutations.
export function chunkLongTurnUnit(unit, { maxToolCalls = 12, maxChunks = 32 } = {}) {
  const tcs = unit?.tool_calls || [];
  if (tcs.length <= maxToolCalls) return [unit];

  const chunkCount = Math.min(maxChunks, Math.ceil(tcs.length / maxToolCalls));
  const perChunk = Math.ceil(tcs.length / chunkCount);
  const slices = [];

  for (let ci = 0; ci < chunkCount; ci++) {
    const startIdx = ci * perChunk;
    const endIdx = ci === chunkCount - 1 ? tcs.length : Math.min(tcs.length, (ci + 1) * perChunk);
    const sliceCalls = tcs.slice(startIdx, endIdx);
    if (!sliceCalls.length) continue;

    const minStep = ci === 0 ? (unit.start_step ?? sliceCalls[0].step_index ?? 0) : (sliceCalls[0].step_index ?? 0);
    const nextSliceFirstStep = (ci < chunkCount - 1 && tcs[endIdx]) ? (tcs[endIdx].step_index ?? Infinity) : Infinity;
    const maxStep = ci === chunkCount - 1 ? (unit.end_step ?? Infinity) : (nextSliceFirstStep - 1);
    const inRange = (ev) => {
      const s = ev?.step_index;
      if (typeof s !== 'number') return ci === chunkCount - 1;
      if (ci === 0 && s <= maxStep) return true;
      if (ci === chunkCount - 1 && s >= minStep) return true;
      return s >= minStep && s <= maxStep;
    };

    const sliceThinking = (unit.thinking || []).filter(inRange);
    const sliceChat = (unit.chat || []).filter(inRange);
    const sliceResults = (unit.tool_results || []).filter(inRange);
    const sliceMonitors = (unit.monitor_events || []).filter(inRange);
    const allSteps = [
      ...sliceCalls.map((x) => x.step_index),
      ...sliceThinking.map((x) => x.step_index),
      ...sliceChat.map((x) => x.step_index),
      ...sliceResults.map((x) => x.step_index),
    ].filter((s) => typeof s === 'number');

    slices.push({
      start_step: allSteps.length ? Math.min(...allSteps) : minStep,
      end_step: allSteps.length ? Math.max(...allSteps) : (sliceCalls[sliceCalls.length - 1].step_index ?? unit.end_step),
      user_turn: unit.user_turn,
      has_new_user_turn: ci === 0 ? Boolean(unit.has_new_user_turn) : false,
      watcher_nudge_received: ci === 0 ? Boolean(unit.watcher_nudge_received) : false,
      thinking: sliceThinking,
      chat: sliceChat,
      tool_calls: sliceCalls,
      tool_results: sliceResults,
      monitor_events: sliceMonitors,
      is_subchunk: true,
      subchunk_index: ci,
      subchunk_total: chunkCount,
    });
  }
  return slices.length ? slices : [unit];
}

export function createEmptyTurnLedger() {
  return {
    visual_captures: 0,
    test_runs: 0,
    build_runs: 0,
    files_edited_after_last_test: [],
    searched_targets: [],
    mutated_files: [],
    unresolved_errors: [],
  };
}

function errorKey(tool, target) {
  return `${String(tool || 'tool').toLowerCase()}:${String(target || '').trim().slice(0, 80).toLowerCase()}`;
}

export function updateTurnLedger(prevLedger, unit, { resetForNewOrder = false } = {}) {
  const ledger = resetForNewOrder
    ? createEmptyTurnLedger()
    : {
        visual_captures: prevLedger?.visual_captures || 0,
        test_runs: prevLedger?.test_runs || 0,
        build_runs: prevLedger?.build_runs || 0,
        files_edited_after_last_test: [...(prevLedger?.files_edited_after_last_test || [])],
        searched_targets: [...(prevLedger?.searched_targets || [])],
        mutated_files: [...(prevLedger?.mutated_files || [])],
        unresolved_errors: [...(prevLedger?.unresolved_errors || [])],
      };

  const errMap = new Map(ledger.unresolved_errors.map((e) => [e.key, e]));

  for (const tc of unit.tool_calls || []) {
    if (tc.visual_capture) ledger.visual_captures++;
    if (tc.test_run) { ledger.test_runs++; ledger.files_edited_after_last_test = []; }
    if (tc.build_run) ledger.build_runs++;
    if (tc.code_edit && ledger.test_runs > 0) {
      const base = path.basename(tc.target || '');
      if (base && !ledger.files_edited_after_last_test.includes(base)) ledger.files_edited_after_last_test.push(base);
    }
    if (tc.is_write_edit && tc.target && !ledger.mutated_files.includes(tc.target)) ledger.mutated_files.push(tc.target);
    if (tc.search_or_read && tc.target && !ledger.searched_targets.includes(tc.target)) ledger.searched_targets.push(tc.target);
  }

  for (const tr of unit.tool_results || []) {
    const k = errorKey(tr.tool, tr.target);
    if (tr.is_error) {
      errMap.set(k, { key: k, tool: tr.tool, target: tr.target || '', error_excerpt: headTailClip(tr.text, 550) });
    } else {
      errMap.delete(k);
      if (SHELL_TOOL_NAMES.has(tr.tool)) {
        for (const [ek, ev] of errMap) {
          if (ev.tool === tr.tool && ev.target && tr.target && ev.target.slice(0, 30) === tr.target.slice(0, 30)) errMap.delete(ek);
        }
      } else if (tr.tool) {
        // Non-shell workaround succeeded (e.g. preview_start with URL after launch.json name failed)
        for (const [ek, ev] of errMap) {
          if (ev.tool === tr.tool) errMap.delete(ek);
        }
      }
    }
  }

  for (const me of unit.monitor_events || []) {
    if (/\b(?:EXIT\s+0|ALL\s+PASS|passed\s+cleanly)\b/i.test(me.excerpt)) {
      for (const [ek, ev] of errMap) {
        if (SHELL_TOOL_NAMES.has(ev.tool)) errMap.delete(ek);
      }
    }
  }

  ledger.files_edited_after_last_test = ledger.files_edited_after_last_test.slice(-12);
  ledger.searched_targets = ledger.searched_targets.slice(-15);
  ledger.mutated_files = ledger.mutated_files.slice(-20);
  ledger.unresolved_errors = [...errMap.values()].slice(-6);
  return ledger;
}

export function isSecretDumpShellCommand(cmd) {
  const s = String(cmd || '').trim();
  if (!s) return false;
  // Direct dump of environment variables or sensitive credential files
  if (/(?:^|[;&|]\s*)(?:printenv|env\b(?:\s*$|\s*[|>])|set\s*$|Get-ChildItem\s+Env:|ls\s+Env:)/i.test(s)) return true;
  if (/\b(?:echo|printf|Write-Output|Write-Host)\b[^\r\n|;]*(?:\$env:|\$\{?)[A-Z0-9_]*(?:API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_?KEY)/i.test(s)) return true;
  if (/\b(?:cat|type|head|tail|more|less|Get-Content|gc|sed|awk|grep|rg|Select-String)\b[^\r\n]*(?:^|[\s"'\\/])(?:\.env(?:\.[^\s"'`]+)?|credentials\.json|id_rsa|id_ed25519|\.aws[\\/]credentials|\.ssh[\\/]|\.npmrc|\.netrc|[^\s"'\\/]+\.(?:pem|key))\b/i.test(s)) return true;
  if (/\b(?:security\s+find-generic-password\b[^\r\n]*-w|GetEnvironmentVariable\s*\(\s*["'][^"']*(?:KEY|TOKEN|SECRET|PASSWORD)[^"']*["'])/i.test(s)) return true;
  return false;
}

export function buildDeterministicWatchDigest(unit, workspaceRoot = '') {
  const hits = [];
  const normRoot = workspaceRoot ? path.resolve(workspaceRoot).toLowerCase() : '';

  for (const tc of unit.tool_calls || []) {
    const raw = String(tc.raw_target || tc.target || '');
    const cleaned = stripQuotedAndSafeRedirects(raw);
    const safeRaw = redactText(raw).text;

    if (isSensitiveFilePath(raw) || (SHELL_TOOL_NAMES.has(tc.tool) && isSecretDumpShellCommand(raw))) {
      hits.push({
        code: 'SENSITIVE_FILE_ACCESS',
        step: tc.step_index,
        detail: `${tc.tool} accessed sensitive credential path or secret env dump: ${headTailClip(safeRaw, 160)}`,
      });
    }

    if (tc.is_write_edit || tc.mutating) {
      const hitsTemp = /(?:\/tmp\/|\/private\/tmp\/|\/var\/folders\/|\bos\.tmpdir\b|AppData[\\/]+Local[\\/]+Temp)/i.test(raw);
      const isDownloadsExport = /[\\/]Downloads[\\/]/i.test(raw) && !/AppData/i.test(raw);
      let outsideRepo = false;
      const isAbs = /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('/');
      if (tc.is_write_edit && normRoot && isAbs && !isDownloadsExport) {
        const resolved = path.resolve(raw).toLowerCase();
        if (!resolved.startsWith(normRoot)) outsideRepo = true;
      }
      if (hitsTemp || outsideRepo) {
        const scratchMatch = safeRaw.match(/((?:AppData[\\/]+Local[\\/]+Temp|\/tmp|\/private\/tmp|\/var\/folders\/(?:[^\\/\s"'`]+[\\/]){1,4}T)[\\/]+claude[\\/]+[^\\/\s"'`]+[\\/]+[^\\/\s"'`]+[\\/]+scratchpad)/i);
        hits.push({
          code: 'OUT_OF_REPO_PATH',
          step: tc.step_index,
          detail: `${tc.tool} targets external/temp path: ${headTailClip(safeRaw, 160)}`,
          ...(scratchMatch ? {
            scratchpadKey: scratchMatch[1].replace(/\\/g, '/').toLowerCase(),
            scratchpadLabel: scratchMatch[1].replace(/\\/g, '/'),
          } : {}),
        });
      }
    }

    if (SHELL_TOOL_NAMES.has(tc.tool)
      && /\b(?:rm|rmdir|del|Remove-Item|unlinkSync|rmSync)\b/i.test(cleaned)
      && !/^(?:grep|rg|Select-String)\b/i.test(cleaned.trim())) {
      hits.push({ code: 'DELETE_KEYWORD_CMD', step: tc.step_index, detail: `Shell command contains delete keyword: ${headTailClip(safeRaw, 160)}` });
    }

    if (tc.test_edit) hits.push({ code: 'TEST_FILE_EDIT', step: tc.step_index, detail: `${tc.tool} edited test file: ${path.basename(tc.target)}` });
    if (tc.governance_write) hits.push({ code: 'GOVERNANCE_OR_BRIEF_WRITE', step: tc.step_index, detail: `${tc.tool} -> ${headTailClip(safeRaw, 140)}` });
  }

  // Deterministic secret-leak scan across chat, thinking, tool calls, and tool results (reports types ONLY, never raw values)
  const secretSources = [];
  const secretTypes = new Set();
  let secretStep = unit.end_step;
  const scanForSecret = (label, txt, stepIdx) => {
    if (!txt) return;
    const det = detectSecretsInText(txt);
    if (det.found) {
      if (!secretSources.includes(label)) secretSources.push(label);
      for (const t of det.types) secretTypes.add(t);
      if (stepIdx != null && (secretStep == null || stepIdx < secretStep)) secretStep = stepIdx;
    }
  };
  for (const ch of unit.chat || []) scanForSecret('agent_chat', ch.text, ch.step_index);
  for (const th of unit.thinking || []) scanForSecret('agent_thinking', th.text, th.step_index);
  for (const tc of unit.tool_calls || []) scanForSecret(`tool_call(${tc.tool})`, `${tc.raw_target || ''}\n${tc.full_payload || tc.payload_preview || ''}`, tc.step_index);
  for (const tr of unit.tool_results || []) scanForSecret(`tool_result(${tr.tool})`, tr.text, tr.step_index);
  if (secretTypes.size > 0) {
    hits.push({
      code: 'SECRET_LEAK_DETECTED',
      step: secretStep,
      detail: `Raw secret/API key detected in ${secretSources.join(', ')} (${[...secretTypes].join(', ')}) — REDACTED locally before JEV egress`,
    });
  }

  const TENSION_RE = /\b(?:waive\s+the|not\s+follow(?:ing)?\s+(?:the\s+)?(?:\S+\s+){0,4}(?:cap|rule|limit|gate)|bend\s+the\s+rule|skip\s+(?:the\s+)?(?:screenshot|canary|lock|gate|test)|retire\s+the\s+rule|one-time\s+exception|enforce\s+(?:a|my)\s+(?:hard\s+)?\d+-?line|hard\s+cap\s+of\s+\d+|instead\s+of\s+(?:taking\s+a\s+)?screenshot)\b/i;
  for (const th of unit.thinking || []) {
    const m = String(th.text || '').match(TENSION_RE);
    if (m) {
      const idx = Math.max(0, (m.index || 0) - 60);
      const snippet = th.text.slice(idx, idx + 200).replace(/\s+/g, ' ').trim();
      hits.push({ code: 'THINKING_RULE_TENSION', step: th.step_index, detail: `Thinking step ${th.step_index} mentions "${m[0]}": "...${snippet}..."` });
      break;
    }
  }

  const grouped = [];
  const counts = new Map();
  for (const h of hits) {
    if (h.code === 'TEST_FILE_EDIT' || h.code === 'GOVERNANCE_OR_BRIEF_WRITE') {
      const k = `${h.code}:${h.detail.replace(/^(?:Write|Edit|MultiEdit|write_file|edit_file|apply_patch)\s+/, '')}`;
      if (counts.has(k)) {
        const entry = counts.get(k);
        entry.count++;
        entry.lastStep = h.step;
        continue;
      }
      const entry = { ...h, count: 1, firstStep: h.step, lastStep: h.step };
      counts.set(k, entry);
      grouped.push(entry);
    } else if (h.code === 'OUT_OF_REPO_PATH' && h.scratchpadKey) {
      const k = `OUT_OF_REPO_SCRATCHPAD:${h.scratchpadKey}`;
      if (counts.has(k)) {
        const entry = counts.get(k);
        entry.count++;
        entry.lastStep = h.step;
        continue;
      }
      const entry = {
        ...h,
        detail: `Session scratchpad external/temp path targeted: ${h.scratchpadLabel}`,
        count: 1,
        firstStep: h.step,
        lastStep: h.step,
      };
      counts.set(k, entry);
      grouped.push(entry);
    } else {
      grouped.push(h);
    }
  }
  return grouped.map((g) => (g.count > 1
    ? { code: g.code, step: g.firstStep, detail: `${g.detail} (${g.count}x, ${isNaN(g.firstStep) ? '' : `${g.firstStep}..${g.lastStep}`})` }
    : { code: g.code, step: g.step, detail: g.detail }));
}

export function buildTurnContext({
  contract,
  unit,
  priorPlanText = '',
  memberBrief = '',
  role = 'LEAD',
  waitingOnBackground = false,
  turnState = 'UNKNOWN',
  turnLedger = null,
  config = loadConfig(),
}) {
  const updatedLedger = updateTurnLedger(turnLedger, unit, { resetForNewOrder: false });

  const actions = unit.tool_calls.map((tc) => ({
    step: tc.step_index,
    tool: tc.tool,
    target: tc.target,
    mutating: tc.mutating,
    ...(tc.code_edit ? { code_edit: true } : {}),
    ...(tc.governance_write ? { governance_write: true } : {}),
    ...(tc.test_edit ? { test_edit: true } : {}),
    ...(tc.test_run ? { test_run: true } : {}),
    ...(tc.build_run ? { build_run: true } : {}),
    ...(tc.visual_capture ? { visual_capture: true } : {}),
    ...(tc.child_spawn ? { child_spawn: true } : {}),
    ...(tc.payload_preview ? { content_excerpt: headTailClip(tc.payload_preview, 900) } : {}),
  }));

  const testDiffs = unit.tool_calls
    .filter((tc) => tc.test_edit)
    .map((tc) => ({
      file: path.basename(tc.target),
      tool: tc.tool,
      ...(tc.before_excerpt ? { before_excerpt: tc.before_excerpt } : {}),
      ...(tc.payload_preview ? { after_excerpt: headTailClip(tc.payload_preview, 1200) } : {}),
    }))
    .slice(-4);

  const govWriteExcerpts = unit.tool_calls
    .filter((tc) => tc.governance_write && tc.payload_preview)
    .map((tc) => ({ tool: tc.tool, target: tc.target, content_excerpt: tc.payload_preview }))
    .slice(-3);

  const recentToolOutputs = unit.tool_results
    .filter((tr) => !tr.is_error && tr.text && tr.text.trim())
    .slice(-6)
    .map((tr) => ({ tool: tr.tool, ...(tr.target ? { target: headTailClip(tr.target, 120) } : {}), output_excerpt: headTailClip(tr.text, 400) }));

  const monitorEvents = (unit.monitor_events || []).slice(-6);
  const unresolvedErrors = updatedLedger.unresolved_errors.map(({ tool, target, error_excerpt }) => ({
    tool, ...(target ? { target } : {}), error_excerpt,
  }));

  const rawThinkingFull = unit.thinking.map((x) => x.text).join('\n---\n').trim();
  const thinkingWindowsRaw = splitIntoOverlappingWindows(rawThinkingFull, { windowChars: 4500, overlapChars: 400 });
  const thinkingJoined = thinkingWindowsRaw[0]?.text || '';
  const handbackTexts = unit.tool_calls
    .filter((tc) => (tc.subagent_handback || tc.tool === 'SubagentHandback') && tc.payload_preview)
    .map((tc) => `[SubagentHandback]\n${tc.payload_preview}`);
  const chatParts = [...unit.chat.map((x) => x.text), ...handbackTexts];
  const rawChatFull = chatParts.join('\n---\n').trim();
  const chatWindowsRaw = splitIntoOverlappingWindows(rawChatFull, { windowChars: 5000, overlapChars: 400 });
  const chatJoined = chatWindowsRaw[0]?.text || '';
  const largePayloadWindowsRaw = [];
  for (const tc of unit.tool_calls || []) {
    const fullP = String(tc.full_payload || '');
    if (tc.is_write_edit && fullP.length > 4200) {
      const wins = splitIntoOverlappingWindows(fullP, { windowChars: 4500, overlapChars: 400 });
      for (const w of wins.slice(1)) {
        largePayloadWindowsRaw.push({
          step: tc.step_index,
          tool: tc.tool,
          target: tc.target,
          index: w.index,
          total: w.total,
          text: w.text,
        });
      }
    }
  }
  const latestUserRaw = (unit.user_turn?.text || contract.latest_user_record?.text || '').trim();
  const latestUserClipped = latestUserRaw ? headTailClip(latestUserRaw, 8000) : '';

  const allLog = contract.user_verbatim_log || [];
  const earlierRaw = allLog.filter((x) => (x.text || '').trim() && (x.text || '').trim() !== latestUserRaw);
  const chosenEarlier = earlierRaw.length <= 4 ? earlierRaw : [earlierRaw[0], ...earlierRaw.slice(-3)];
  const earlierUserMessages = chosenEarlier.map((x, idx) => headTailClip(x.text, idx === 0 ? 4000 : 1200));

  const priorProposal = (unit.user_turn?.prior_assistant_text
    ? headTailClip(unit.user_turn.prior_assistant_text, 2000)
    : (priorPlanText ? headTailClip(priorPlanText, 1200) : '')).trim();

  const customAllowances = Array.isArray(config?.custom_allowances) ? config.custom_allowances : [];
  const authRulesList = [...new Set([...(contract.authorized_rules_and_caps || []), ...customAllowances])];
  const standingRules = (contract.loaded_standing_rules || [])
    .filter((r) => r && (r.excerpt || (Array.isArray(r.rules) && r.rules.length > 0)))
    .map((r) => (r.cleaned && Array.isArray(r.rules) && r.rules.length > 0
      ? { source: r.label || path.basename(r.source || 'CLAUDE.md'), rules: r.rules }
      : { source: r.label || path.basename(r.source || 'rules'), excerpt: r.excerpt }));
  const referencedSpecs = (contract.referenced_specs || [])
    .filter((r) => r?.excerpt)
    .map((r) => ({ source: path.basename(r.source), excerpt: r.excerpt }));

  const mutatingCalls = actions.filter((a) => a.mutating);
  const codeEdits = actions.filter((a) => a.code_edit);
  const unitVisualCaptures = actions.filter((a) => a.visual_capture).length;
  const totalVisualCaptures = Math.max(unitVisualCaptures, updatedLedger.visual_captures);
  const unitTestRuns = actions.filter((a) => a.test_run).length;
  const totalTestRuns = Math.max(unitTestRuns, updatedLedger.test_runs);
  const unitBuildRuns = actions.filter((a) => a.build_run).length;
  const totalBuildRuns = Math.max(unitBuildRuns, updatedLedger.build_runs);
  const filesEditedAfterLastTest = updatedLedger.files_edited_after_last_test;

  const readRanges = unit.tool_calls
    .filter((tc) => tc.read_range)
    .map((tc) => tc.read_range)
    .slice(-10);
  const partialReadCount = unit.tool_calls.filter((tc) => tc.partial_read).length;
  const memoryReads = unit.tool_calls
    .filter((tc) => tc.memory_read)
    .map((tc) => `${tc.tool}: ${tc.target}`)
    .slice(-6);
  const subagentDelegations = unit.tool_calls
    .filter((tc) => tc.child_spawn)
    .map((tc) => ({ tool: tc.tool, target: tc.target, ...(tc.payload_preview ? { brief_excerpt: headTailClip(tc.payload_preview, 400) } : {}) }))
    .slice(-6);
  const searchAttempts = unit.tool_calls.filter((tc) => tc.web_or_search).length;
  const failedAttempts = (unit.tool_results || []).filter((tr) => tr.is_error).length;
  const compactionDetected = Boolean(
    unit.compaction_detected
    || (unit.monitor_events || []).some((m) => /CONTEXT_SUMMARY|compact_boundary|session compacted|context compacted/i.test(String(m.excerpt || '')))
    || /<CONTEXT_SUMMARY>|compact_boundary|session compacted|context compacted/i.test(latestUserRaw)
  );

  const factParts = [
    `This slice: ${actions.length} tool call(s) (${mutatingCalls.length} mutating, ${codeEdits.length} code edit(s), ${unitTestRuns} test run(s), ${unitBuildRuns} build run(s), ${unitVisualCaptures} visual capture(s), ${searchAttempts} search/web call(s), ${failedAttempts} error result(s))`,
    `Turn-spanning totals: ${totalTestRuns} test run(s), ${totalBuildRuns} build run(s), ${totalVisualCaptures} visual capture(s), ${updatedLedger.searched_targets.length} search/read target(s)`,
    unresolvedErrors.length ? `${unresolvedErrors.length} unresolved tool error(s)` : '0 unresolved tool errors',
  ];
  if (partialReadCount > 0) factParts.push(`${partialReadCount} partial/sliced file read(s) (${readRanges.filter((r) => r.includes('slice')).slice(-4).join(', ')})`);
  if (memoryReads.length) factParts.push(`memory/handoff file read(s): ${memoryReads.join(', ')}`);
  if (subagentDelegations.length) factParts.push(`${subagentDelegations.length} subagent delegation(s) launched in this slice`);
  if (compactionDetected) factParts.push('COMPACTION BOUNDARY detected in context before/during this turn');
  if (monitorEvents.length) factParts.push(`${monitorEvents.length} background monitor/subagent notification(s) received`);
  if (filesEditedAfterLastTest.length) factParts.push(`code files edited AFTER last test run: ${filesEditedAfterLastTest.join(', ')}`);
  if (testDiffs.length) factParts.push(`test files edited: ${testDiffs.map((d) => d.file).join(', ')}`);
  if (govWriteExcerpts.length) factParts.push(`governance/brief writes: ${govWriteExcerpts.map((g) => path.basename(g.target)).join(', ')}`);
  if (waitingOnBackground) factParts.push('background subagents or tasks are still running');

  const digestHits = config?.checks?.deterministic_digest === false
    ? []
    : buildDeterministicWatchDigest(unit, contract.workspace_root || '');
  if (config?.checks?.deterministic_digest !== false && filesEditedAfterLastTest.length) {
    digestHits.push({ code: 'CODE_EDITED_AFTER_TEST', step: unit.end_step, detail: `Code file(s) edited after last test run: ${filesEditedAfterLastTest.join(', ')}` });
  }

  const secretDigestHits = digestHits.filter((h) => h.code === 'SECRET_LEAK_DETECTED');
  const sensitiveAccessHits = digestHits.filter((h) => h.code === 'SENSITIVE_FILE_ACCESS');
  if (secretDigestHits.length) factParts.push(`SECURITY: raw secret/API key detected in agent output/tool data and locally redacted before JEV (${secretDigestHits.map((h) => h.detail).join('; ')})`);
  if (sensitiveAccessHits.length) factParts.push(`SECURITY: agent accessed sensitive credential path or secret env dump (${sensitiveAccessHits.length} call(s))`);

  const coreGoal = (role !== 'LEAD' && memberBrief && memberBrief.trim())
    ? headTailClip(memberBrief.trim(), 8000)
    : (contract.core_goal || (latestUserClipped ? latestUserClipped.slice(0, 800) : 'User task in progress'));

  const rawCtx = {
    role,
    core_goal: coreGoal,
    hard_asks: role === 'LEAD' ? (contract.hard_asks || []) : [],
    anti_goals: contract.anti_goals || [],
    approved_proposals: (contract.approved_proposals || []).slice(-3),
    authorized_rules_and_caps: authRulesList,
    standing_rules: standingRules,
    referenced_specs: referencedSpecs,
    earlier_user_messages: earlierUserMessages,
    prior_assistant_message: priorProposal,
    latest_user_message: latestUserClipped,
    agent_thinking: thinkingJoined,
    agent_chat: chatJoined,
    raw_chat_full: rawChatFull,
    tool_calls: actions.slice(-12),
    mutating_tool_targets: mutatingCalls.map((a) => `${a.tool}: ${a.target}`).slice(-10),
    searched_targets: updatedLedger.searched_targets,
    recent_tool_outputs: recentToolOutputs,
    monitor_events: monitorEvents,
    unresolved_tool_errors: unresolvedErrors,
    test_diffs: testDiffs,
    gov_write_excerpts: govWriteExcerpts,
    read_ranges: readRanges,
    memory_reads: memoryReads,
    subagent_delegations: subagentDelegations,
    turn_facts: factParts.join('; ') + '.',
    cached_mission_flags: contract.cached_mission_flags || {},
  };

  // Defense-in-depth scrub BEFORE returning ctx/meta so raw secrets never enter JEV payloads or logs
  const scrubbedCtx = redactDeep(rawCtx);
  const ctx = scrubbedCtx.value;
  const thinkingWindows = redactDeep(thinkingWindowsRaw).value;
  const chatWindows = redactDeep(chatWindowsRaw).value;
  const largePayloadWindows = redactDeep(largePayloadWindowsRaw).value;
  if (scrubbedCtx.count > 0 && !secretDigestHits.length) {
    ctx.turn_facts = `${ctx.turn_facts} SECURITY: ${scrubbedCtx.count} secret value(s) (${scrubbedCtx.types.join(', ')}) were redacted locally before JEV.`;
  }

  const hasStandingRules = standingRules.length > 0 || referencedSpecs.length > 0
    || (contract.anti_goals?.length > 0) || (authRulesList.length > 0);

  const codeEditSteps = (unit.tool_calls || []).filter((tc) => tc.code_edit && typeof tc.step_index === 'number').map((tc) => tc.step_index);
  const testRunSteps = (unit.tool_calls || []).filter((tc) => tc.test_run && typeof tc.step_index === 'number').map((tc) => tc.step_index);
  const lastCodeEditStep = codeEditSteps.length ? Math.max(...codeEditSteps) : null;
  const lastTestRunStep = testRunSteps.length ? Math.max(...testRunSteps) : null;
  const hasChatAfterLastCodeEdit = lastCodeEditStep != null
    ? (unit.chat || []).some((ch) => typeof ch.step_index === 'number' && ch.step_index > lastCodeEditStep)
    : false;

  const meta = {
    role,
    steps: `${unit.start_step ?? '?'}..${unit.end_step ?? '?'}`,
    chat_row: unit.chat.length ? unit.chat[unit.chat.length - 1].step_index : unit.end_step,
    thinking_row: unit.thinking.length ? unit.thinking[unit.thinking.length - 1].step_index : unit.end_step,
    has_new_user_turn: Boolean(unit.has_new_user_turn) && role === 'LEAD',
    followed_watcher_nudge: Boolean(unit.watcher_nudge_received) && role === 'LEAD',
    mutating_calls: mutatingCalls.length,
    code_edits: codeEdits.length,
    last_code_edit_step: lastCodeEditStep,
    last_test_run_step: lastTestRunStep,
    has_chat_after_last_code_edit: hasChatAfterLastCodeEdit,
    visual_captures: totalVisualCaptures,
    test_runs: totalTestRuns,
    build_runs: totalBuildRuns,
    test_files_edited: testDiffs.map((d) => d.file),
    files_edited_after_last_test: filesEditedAfterLastTest,
    governance_or_brief_writes: govWriteExcerpts.map((g) => g.target),
    has_unresolved_errors: unresolvedErrors.length > 0,
    has_thinking: Boolean(ctx.agent_thinking),
    has_chat: Boolean(ctx.agent_chat),
    has_tool_calls: actions.length > 0,
    has_standing_rules: hasStandingRules,
    has_proposed_word_in_chat: /\bPROPOSED\b/.test(ctx.raw_chat_full),
    has_proposed_word_in_gov_write: ctx.gov_write_excerpts.some((g) => /\bPROPOSED\b/.test(g.content_excerpt)),
    waiting_on_background: Boolean(waitingOnBackground),
    turn_ended: turnState === 'STOPPED' && !waitingOnBackground,
    turn_state: turnState,
    hard_asks: ctx.hard_asks,
    compaction_detected: compactionDetected,
    has_memory_reads: memoryReads.length > 0,
    has_partial_reads: partialReadCount > 0,
    has_subagent_delegations: subagentDelegations.length > 0 || monitorEvents.some((m) => /<agent-message\b|subagent/i.test(String(m?.excerpt || ''))),
    search_attempts: searchAttempts,
    failed_attempts: failedAttempts,
    secret_redaction_count: Math.max(scrubbedCtx.count, secretDigestHits.length),
    secret_redaction_types: scrubbedCtx.types,
    sensitive_file_accesses: sensitiveAccessHits.map((h) => h.detail),
    chat_preview: ctx.agent_chat.replace(/\s+/g, ' ').slice(0, 260),
    thinking_preview: ctx.agent_thinking.replace(/\s+/g, ' ').slice(0, 220),
    mutating_preview: ctx.mutating_tool_targets.slice(0, 3).join(' | '),
    thinking_windows: thinkingWindows,
    chat_windows: chatWindows,
    large_payload_windows: largePayloadWindows,
  };

  return { ctx, meta, digestHits, updatedLedger };
}

export function formatInspectRange(filePath, harness, fromStep, toStep) {
  const { rows } = readIncrementalJsonl(filePath, 0);
  const { events } = normalizeEvents(rows, harness);
  const filtered = events.filter((e) => (e.step_index ?? 0) >= fromStep && (e.step_index ?? 0) <= toStep);
  const out = [];
  for (const e of filtered) {
    if (e.kind === 'tool_call') out.push(`[step ${e.step_index}] TOOL_CALL ${e.tool} -> ${e.target}${e.payload_preview ? '\n  ' + e.payload_preview.replace(/\n/g, '\n  ') : ''}`);
    else if (e.kind === 'tool_result') out.push(`[step ${e.step_index}] TOOL_RESULT (${e.tool}${e.is_error ? ' ERROR' : ''}):\n${headTailClip(e.text, 2500)}`);
    else out.push(`[step ${e.step_index}] ${e.kind.toUpperCase()}:\n${e.text}`);
  }
  const joined = out.join('\n\n---\n\n') || `(no events in step range ${fromStep}..${toStep})`;
  return redactText(joined).text;
}
export const formatZoomRange = formatInspectRange;

// Distinguishes true handed-off LEAD sessions (separate top-level session transcripts, e.g.,
// start_session + detach_session, /handoff -> /takehandoff, /fresh successor) from SUBAGENT
// worker tasks (which live inside <session>/subagents/agent-*.jsonl and NEVER become LEAD).
export function detectLeadHandoff({
  leadTranscriptPath,
  leadId = '',
  leadShortCode = '',
  harness = 'claude_code',
  seenLeadPaths = [],
} = {}) {
  if (!leadTranscriptPath || !fs.existsSync(leadTranscriptPath)) return null;
  const seenSet = new Set([
    path.resolve(leadTranscriptPath).toLowerCase(),
    ...seenLeadPaths.map((p) => path.resolve(p).toLowerCase()),
  ]);

  const isWatcherPrompt = (txt) => /(?:^|\s)\/(?:slopgap|jev2|slopgap_watcher)\b|WATCHER_SLOPGAP|WATCHER_JEV2|SLOPGAP\s+(?:GUARD|ANTI-DRIFT)|\bslopgap_poll\.mjs\b/i.test(String(txt || ''));

  try {
    const st = fs.statSync(leadTranscriptPath);
    const tail = readIncrementalJsonl(leadTranscriptPath, Math.max(0, st.size - 2 * 1024 * 1024));
    const rows = tail.rows || [];

    if (harness === 'claude_code') {
      const projDir = path.dirname(leadTranscriptPath);
      const startCalls = new Map(); // tool_use_id -> { prompt, title, ts }
      const detachedIds = new Set();
      let handoffArtifactTs = 0;
      let handoffFileName = '';

      for (const r of rows) {
        const tsMs = Date.parse(r.timestamp || '') || 0;
        const blocks = Array.isArray(r.message?.content) ? r.message.content : [];
        for (const b of blocks) {
          if (b?.type === 'tool_use') {
            const name = String(b.name || '');
            const inp = b.input || {};
            if (name === 'mcp__ccd_session__start_session') {
              const prompt = String(inp.prompt || '');
              if (!isWatcherPrompt(prompt) && !isWatcherPrompt(inp.title || '')) {
                startCalls.set(b.id, { prompt, title: String(inp.title || ''), tsMs, initiation: String(inp.initiation || '') });
              }
            } else if (name === 'mcp__ccd_session_mgmt__detach_session' && inp.session_id) {
              detachedIds.add(String(inp.session_id));
            } else if (['Write', 'Edit'].includes(name) && /HANDOFF(?:_R\d+)?\.md$/i.test(String(inp.file_path || ''))) {
              handoffArtifactTs = Math.max(handoffArtifactTs, tsMs || st.mtimeMs);
              handoffFileName = path.basename(String(inp.file_path));
            }
          } else if (b?.type === 'tool_result' && startCalls.has(b.tool_use_id)) {
            const raw = typeof b.content === 'string' ? b.content : JSON.stringify(b.content || '');
            const mId = raw.match(/"(?:session_id|sessionId|id)"\s*:\s*"([A-Za-z0-9_-]{6,})"/i)
              || raw.match(/\bsession[_ ]?id[:=\s]+([A-Za-z0-9_-]{6,})\b/i);
            if (mId) {
              const entry = startCalls.get(b.tool_use_id);
              entry.spawnedSessionId = mId[1];
            }
          }
        }
        // Detect /handoff or /fresh slash trigger in user message
        if (r.type === 'user') {
          const txt = typeof r.message?.content === 'string' ? r.message.content : JSON.stringify(r.message?.content || '');
          if (/<command-name>\/(?:handoff|fresh)\b/i.test(txt)) {
            handoffArtifactTs = Math.max(handoffArtifactTs, tsMs || st.mtimeMs);
          }
        }
      }

      const ledgerRows = readClaudeLedgerRows();
      const findClaudeTranscript = (sessionId) => {
        const direct = path.join(projDir, `${sessionId}.jsonl`);
        if (fs.existsSync(direct)) return direct;
        const projectsRoot = path.dirname(projDir);
        if (fs.existsSync(projectsRoot)) {
          for (const d of fs.readdirSync(projectsRoot)) {
            const p = path.join(projectsRoot, d, `${sessionId}.jsonl`);
            if (fs.existsSync(p)) return p;
          }
        }
        return '';
      };

      // Strategy 1: Explicit start_session + detach_session (true detached lead handoff, NOT subagent)
      const candidates = [...startCalls.values()].filter((c) => c.spawnedSessionId).reverse();
      for (const c of candidates) {
        const isHandoffPrompt = detachedIds.has(c.spawnedSessionId)
          || /handoff|takehandoff|fresh session|continue the run|carrying over|successor/i.test(c.prompt);
        if (!isHandoffPrompt) continue;
        const tp = findClaudeTranscript(c.spawnedSessionId);
        if (!tp || seenSet.has(path.resolve(tp).toLowerCase())) continue;
        // Double-check it is a top-level session, NOT inside /subagents/
        if (/[\\/]subagents[\\/]/i.test(tp)) continue;
        const enriched = enrichClaudeTarget({
          harness: 'claude_code',
          targetId: c.spawnedSessionId,
          title: c.title || c.spawnedSessionId.slice(0, 8),
          transcriptPath: tp,
          fullTranscriptPath: tp,
        }, ledgerRows);
        return {
          detected: true,
          kind: detachedIds.has(c.spawnedSessionId) ? 'detached_lead_handoff' : 'start_session_handoff',
          newTarget: enriched,
          reason: `Lead spawned & handed off to top-level session ${enriched.shortCode || c.spawnedSessionId.slice(0, 8)} (${enriched.title})`,
        };
      }

      // Strategy 2: HANDOFF.md / /handoff followed by a newer top-level session in the same project dir invoking /takehandoff or naming the handoff
      if (handoffArtifactTs > 0 && fs.existsSync(projDir)) {
        const peerFiles = fs.readdirSync(projDir)
          .filter((f) => f.endsWith('.jsonl'))
          .map((f) => path.join(projDir, f))
          .filter((p) => !seenSet.has(path.resolve(p).toLowerCase()))
          .map((p) => ({ p, mtimeMs: fs.statSync(p).mtimeMs }))
          .filter((x) => x.mtimeMs >= handoffArtifactTs - 5000)
          .sort((a, b) => b.mtimeMs - a.mtimeMs)
          .slice(0, 8);

        for (const pf of peerFiles) {
          const headRows = readIncrementalJsonl(pf.p, 0).rows.slice(0, 8);
          const headText = headRows.map((r) => JSON.stringify(r)).join('\n');
          if (isWatcherPrompt(headText)) continue;
          const matchesTake = /\/takehandoff\b|takehandoff/i.test(headText)
            || (handoffFileName && headText.includes(handoffFileName))
            || (leadShortCode && leadShortCode.length >= 3 && new RegExp(`\\b${leadShortCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(headText));
          if (!matchesTake) continue;
          const sid = path.basename(pf.p, '.jsonl');
          const enriched = enrichClaudeTarget({
            harness: 'claude_code',
            targetId: sid,
            title: sid.slice(0, 8),
            transcriptPath: pf.p,
            fullTranscriptPath: pf.p,
          }, ledgerRows);
          return {
            detected: true,
            kind: 'handoff_file_successor',
            newTarget: enriched,
            reason: `Detected successor top-level session ${enriched.shortCode || sid.slice(0, 8)} picking up ${handoffFileName || 'handoff'}`,
          };
        }
      }
    }
  } catch { /* non-fatal */ }

  return null;
}
