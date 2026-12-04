#!/usr/bin/env node
// slopgap_wizard.mjs - Zero-dependency, cross-platform (macOS · Windows · Linux) localhost Web Setup Wizard
// for /slopgap (Optik Media and Design).
//
// Features:
//   - Zero Apple Gatekeeper blocks, zero macOS App Translocation crashes, zero Windows SmartScreen alerts.
//   - Opens in a compact native-looking browser app box (--app=http://127.0.0.1:<port>) when Chrome/Edge/Brave
//     is installed, or cleanly in the user's default browser otherwise.
//   - 4 numbered setup pages (1. Install Skill -> 2. Create JEV Account -> 3. Create API Key -> 4. Paste Key & Start)
//     with Back/Next navigation and a private masked key paste box + copyable quick-start paste block on Page 4.
//   - Pure Web Audio API 118 BPM mellow dream-chip soundtrack (zero external audio files) with top-right Sound/Mute toggle.
//
// Security hardening:
//   - Strictly bound to 127.0.0.1 on an ephemeral OS-assigned port (unreachable from LAN).
//   - Per-launch 256-bit CSPRNG session token verified via timingSafeEqual (stripped from URL history immediately).
//   - Strict Host & Origin header enforcement on every request (immune to DNS rebinding and cross-site CSRF).
//   - Strict CSP, X-Frame-Options: DENY, Cache-Control: no-store, X-Content-Type-Options: nosniff.
//   - Never returns or echoes any saved API key value to the browser or stdout.
//   - Auto-shuts down on Finish/Close or after 15 minutes of inactivity.

import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_SKILL_DIR = path.resolve(SCRIPT_DIR, '..');

const { applyConfigChange, DEFAULT_TYPESAFE_ENDPOINT, estimateJevSpendUsd, getSlopgapHome, JEV_SPEND_LEVELS, loadConfig, normalizeJevSpendLevel, parseJevSpendLevel } = await import(new URL('./slopgap_config.mjs', import.meta.url));
const {
  checkAccountStatus,
  getApiKeyStatus,
  saveApiKeyLocally,
} = await import(new URL('./slopgap_client.mjs', import.meta.url));

const MAX_BODY_BYTES = 16 * 1024;
const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const ALLOWED_EXTERNAL_URLS = new Set([
  'https://console.typesafe.ai',
  'https://console.typesafe.ai/keys',
  'https://typesafe.ai/legal/privacy-policy',
]);

function getDefaultClaudeConfigDir() {
  const envDir = String(process.env.CLAUDE_CONFIG_DIR || '').trim();
  if (envDir) return path.resolve(envDir.replace(/^~(?=$|[\\/])/, os.homedir()));
  return path.join(os.homedir(), '.claude');
}

export function assertSafeUninstallTarget(destDir, sourceRoots = [path.resolve(SOURCE_SKILL_DIR, '..'), SOURCE_SKILL_DIR]) {
  const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const resolvedDest = norm(destDir);
  if (path.basename(resolvedDest).toLowerCase() !== 'slopgap') {
    throw new Error(`Refusing to remove unexpected path: ${destDir}`);
  }
  for (const root of sourceRoots) {
    if (!root) continue;
    const r = norm(root);
    const destWithSep = resolvedDest.endsWith(path.sep) ? resolvedDest : `${resolvedDest}${path.sep}`;
    const rootWithSep = r.endsWith(path.sep) ? r : `${r}${path.sep}`;
    if (resolvedDest === r || r.startsWith(destWithSep) || resolvedDest.startsWith(rootWithSep)) {
      throw new Error(`Refusing to remove Slopgap source folder: ${destDir}`);
    }
  }
  if (!fs.existsSync(path.join(destDir, 'SKILL.md')) || !fs.existsSync(path.join(destDir, 'scripts', 'slopgap_poll.mjs'))) {
    throw new Error(`Refusing to remove "${destDir}": missing installed /slopgap markers (SKILL.md and scripts/slopgap_poll.mjs).`);
  }
}

export function resolveCustomSkillDir(rawPath) {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed) throw new Error('Custom install path cannot be empty.');
  if (trimmed.includes('\0')) throw new Error('Invalid null byte in install path.');
  const expanded = trimmed.replace(/^~(?=$|[\\/])/, os.homedir());
  const abs = path.resolve(expanded);
  const parsed = path.parse(abs);
  if (abs === parsed.root) {
    throw new Error('Refusing to install directly at the filesystem root. Choose a subfolder.');
  }
  const base = path.basename(abs).toLowerCase();
  let dest;
  if (base === 'slopgap') dest = abs;
  else if (base === 'skills') dest = path.join(abs, 'slopgap');
  else if (base === '.claude' || base === '.codex') dest = path.join(abs, 'skills', 'slopgap');
  else if (base === '.gemini') dest = path.join(abs, 'config', 'skills', 'slopgap');
  else dest = path.join(abs, 'slopgap');
  if (path.basename(dest).toLowerCase() !== 'slopgap') {
    throw new Error(`Refusing unexpected destination path: ${dest}`);
  }
  return dest;
}

function pickFolderNative() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      const psScript = [
        'Add-Type -AssemblyName System.Windows.Forms',
        '$f = New-Object System.Windows.Forms.Form',
        '$f.TopMost = $true',
        '$f.WindowState = "Minimized"',
        '$f.ShowInTaskbar = $false',
        '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
        '$dlg.Description = "Choose install folder for /slopgap (e.g. .claude\\\\skills or a project folder)"',
        '$dlg.ShowNewFolderButton = $true',
        'if ($dlg.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dlg.SelectedPath) }',
        '$f.Dispose()',
      ].join('; ');
      execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], { timeout: 120000, windowsHide: true }, (err, stdout) => {
        if (err) return resolve({ ok: false, error: 'Folder picker unavailable — type or paste a folder path directly.' });
        const picked = String(stdout || '').trim();
        if (!picked) return resolve({ ok: true, canceled: true });
        resolve({ ok: true, path: picked });
      });
      return;
    }
    if (process.platform === 'darwin') {
      execFile('osascript', ['-e', 'POSIX path of (choose folder with prompt "Choose install folder for /slopgap")'], { timeout: 120000 }, (err, stdout, stderr) => {
        if (err) {
          if (/User canceled|-128/i.test(String(stderr || err.message || ''))) {
            return resolve({ ok: true, canceled: true });
          }
          return resolve({ ok: false, error: 'Folder picker unavailable — type or paste a folder path directly.' });
        }
        const picked = String(stdout || '').trim().replace(/\/+$/, '');
        if (!picked) return resolve({ ok: true, canceled: true });
        resolve({ ok: true, path: picked });
      });
      return;
    }
    execFile('zenity', ['--file-selection', '--directory', '--title=Choose install folder for /slopgap'], { timeout: 120000 }, (err, stdout) => {
      if (err) {
        if (err.code === 1) return resolve({ ok: true, canceled: true });
        return resolve({ ok: false, error: 'Folder picker unavailable — type or paste a folder path directly.' });
      }
      const picked = String(stdout || '').trim();
      if (!picked) return resolve({ ok: true, canceled: true });
      resolve({ ok: true, path: picked });
    });
  });
}

function getHarnessTargets() {
  const claudeBase = getDefaultClaudeConfigDir();
  const isCustomEnv = Boolean(String(process.env.CLAUDE_CONFIG_DIR || '').trim());
  return [
    {
      id: 'claude',
      label: isCustomEnv ? 'Claude Code Desktop (CLAUDE_CONFIG_DIR)' : 'Claude Code Desktop (Global)',
      detectPath: claudeBase,
      destDir: path.join(claudeBase, 'skills', 'slopgap'),
    },
  ];
}

function copyDirRecursive(src, dest) {
  const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  if (norm(src) === norm(dest)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc')) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

function safeTokenEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch { reject(new Error('Invalid JSON payload')); }
    });
    req.on('error', reject);
  });
}

function buildStateSnapshot() {
  const cfg = loadConfig();
  const keyInfo = getApiKeyStatus({ forProvider: 'typesafe' });
  const targets = getHarnessTargets().map((t) => ({
    id: t.id,
    label: t.label,
    detected: fs.existsSync(t.detectPath),
    installed: fs.existsSync(path.join(t.destDir, 'SKILL.md')),
    destDisplay: t.destDir.replace(os.homedir(), '~'),
  }));
  return {
    platform: process.platform,
    nodeVersion: process.version,
    skillSourceReady: fs.existsSync(path.join(SOURCE_SKILL_DIR, 'SKILL.md')),
    provider: cfg.provider || 'typesafe',
    endpoint: cfg.endpoint,
    preset: cfg.preset,
    jevSpendLevel: normalizeJevSpendLevel(cfg.jev_spend_level),
    jevSpendEstimate: estimateJevSpendUsd(cfg),
    jevSpendLevels: JEV_SPEND_LEVELS,
    mode: cfg.mode,
    workerCorrectionMode: cfg.worker_correction_mode || 'NUDGE',
    keyPresent: keyInfo.present,
    keySource: keyInfo.source,
    targets,
  };
}

function buildHtmlPage({ token, initialTab = 'install' }) {
  const startPage = initialTab === 'key' ? 4 : (['1', '2', '3', '4'].includes(String(initialTab)) ? Number(initialTab) : 1);
  const safeTokenJson = JSON.stringify(token);
  const safeStartPage = JSON.stringify(startPage);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Slopgap // Setup Wizard</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' fill='%23060606'/%3E%3Crect x='4' y='4' width='56' height='56' fill='none' stroke='%23DA704C' stroke-width='4'/%3E%3Ctext x='32' y='46' font-family='monospace' font-weight='bold' font-size='38' fill='%23DA704C' text-anchor='middle'%3ES%3C/text%3E%3C/svg%3E" />
<style>
  :root {
    --bg: #0D0F14;
    --panel: #161A23;
    --card: #1C212C;
    --border: #2B3242;
    --orange: #DA704C;
    --orange-hover: #E3815F;
    --orange-soft: #F0B9A4;
    --mag: #E0526D;
    --white: #FFFFFF;
    --text: #EEF1F6;
    --muted: #B6BFCE;
    --dim: #929CAE;
    --ok: #3AD29F;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  input[type="checkbox"], input[type="radio"] {
    accent-color: var(--orange);
    width: 15px;
    height: 15px;
    flex-shrink: 0;
    cursor: pointer;
  }
  body {
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    font-size: 13.5px;
    line-height: 1.4;
    min-height: 100vh;
    display: flex;
    flex-direction: column;
  }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  header {
    background: #10131A;
    border-bottom: 1.5px solid rgba(218, 112, 76, 0.55);
    padding: 10px 20px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }
  .brand-row { display: flex; align-items: center; gap: 8px; margin-bottom: 1px; }
  .kicker { color: var(--orange); font-size: 10.5px; font-weight: 700; letter-spacing: 0.1em; }
  h1 { color: var(--white); font-size: 18px; font-weight: 800; letter-spacing: -0.01em; line-height: 1.2; }
  .sub { color: var(--muted); font-size: 12px; }
  .hdr-right { display: flex; flex-direction: column; align-items: flex-end; gap: 5px; }
  .pill {
    border: 1px solid var(--border);
    background: #171B24;
    border-radius: 5px;
    padding: 3px 9px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: var(--muted);
  }
  .sound-bar { display: flex; align-items: stretch; gap: 4px; }
  .btn-track {
    cursor: pointer;
    border: 1px solid var(--border);
    border-radius: 5px;
    background: #171B24;
    color: var(--muted);
    padding: 5px 8px;
    font-size: 11px;
    font-weight: 800;
    line-height: 1;
  }
  .btn-track:hover { border-color: var(--orange); color: var(--orange); }
  .track-label {
    border: 1px solid var(--border);
    border-radius: 5px;
    background: #131720;
    color: var(--muted);
    padding: 4px 7px;
    font-size: 11px;
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 34px;
  }
  .btn-sound {
    cursor: pointer;
    border: 1px solid var(--orange);
    border-radius: 5px;
    background: #211715;
    color: var(--orange-soft);
    padding: 5px 11px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
  }
  .btn-sound.muted { border-color: var(--border); background: #171B24; color: var(--muted); }

  .stepper {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    background: #10131A;
    border-bottom: 1px solid var(--border);
    padding: 7px 20px;
    gap: 8px;
  }
  .step-pill {
    cursor: pointer;
    background: #161A23;
    border: 1px solid var(--border);
    border-radius: 6px;
    color: var(--muted);
    padding: 6px 9px;
    font-size: 11.5px;
    font-weight: 700;
    text-align: left;
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .step-pill .num {
    width: 20px; height: 20px;
    border-radius: 4px;
    border: 1px solid var(--border);
    display: inline-flex; align-items: center; justify-content: center;
    font-size: 11px; flex-shrink: 0;
  }
  .step-pill.active {
    border-color: var(--orange);
    background: #221816;
    color: var(--white);
  }
  .step-pill.active .num {
    border-color: var(--orange);
    background: var(--orange);
    color: #120B09;
  }
  .step-pill.done .num {
    border-color: var(--ok);
    color: var(--ok);
  }

  main { flex: 1; padding: 12px 20px 10px; max-width: 740px; width: 100%; margin: 0 auto; }
  .page { display: none; }
  .page.active { display: block; }
  .page-head {
    display: flex; justify-content: space-between; align-items: baseline;
    margin-bottom: 9px;
  }
  .page-title { color: var(--white); font-size: 15.5px; font-weight: 800; letter-spacing: -0.01em; }
  .page-num { color: var(--orange-soft); font-size: 11px; font-weight: 700; letter-spacing: 0.08em; }

  .sec-title {
    color: var(--orange-soft);
    font-size: 11.5px;
    font-weight: 700;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    margin: 0 0 8px;
  }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 13px 15px;
    margin-bottom: 12px;
  }
  .step-zone {
    background: #171B24;
    border: 1px solid #2F3748;
    border-left: 3.5px solid var(--orange);
    border-radius: 9px;
    padding: 11px 15px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);
  }
  .step-zone-head {
    display: flex;
    align-items: center;
    gap: 9px;
    margin-bottom: 8px;
    padding-bottom: 6px;
    border-bottom: 1px solid #252C3B;
  }
  .step-badge {
    background: var(--orange);
    color: #120B09;
    font-size: 10.5px;
    font-weight: 800;
    letter-spacing: 0.06em;
    padding: 2px 7px;
    border-radius: 5px;
    flex-shrink: 0;
  }
  .step-zone-title {
    color: var(--white);
    font-size: 13.5px;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .step-zone-sub {
    color: var(--dim);
    font-size: 11.5px;
    margin-left: auto;
  }
  .step-zone .card {
    background: transparent;
    border: none;
    border-radius: 0;
    padding: 0;
    margin-bottom: 0;
  }
  .step-arrow {
    display: flex;
    align-items: center;
    justify-content: center;
    margin: 4px 0;
    user-select: none;
  }
  .step-arrow-badge {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: #1E1716;
    border: 1px solid rgba(218, 112, 76, 0.6);
    color: var(--orange);
    font-size: 12.5px;
    font-weight: 800;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    line-height: 1;
  }
  .reinstall-note {
    background: #201917;
    border: 1px solid #4A3129;
    border-radius: 6px;
    padding: 7px 10px;
    margin: 0 0 9px;
    font-size: 12px;
    color: var(--text);
    line-height: 1.4;
  }
  .reinstall-note strong { color: var(--orange-soft); }
  .custom-loc {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid #252C3B;
  }
  .custom-loc-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 5px;
    font-size: 12.5px;
    color: var(--text);
  }
  .custom-loc-head label { cursor: pointer; display: flex; align-items: center; gap: 7px; }
  .custom-loc-row { display: flex; gap: 7px; align-items: stretch; }
  .custom-loc-row input[type="text"] { padding: 6px 10px; font-size: 12px; }
  .custom-loc-row button { padding: 6px 11px; font-size: 12px; white-space: nowrap; }
  .custom-loc-hint { color: var(--dim); font-size: 11px; margin-top: 4px; overflow-wrap: anywhere; }
  .check-row {
    display: flex; align-items: center; gap: 10px;
    padding: 6px 10px;
    border-radius: 6px;
    background: #12151D;
    border: 1px solid #252C3B;
  }
  .check-row + .check-row { margin-top: 6px; }
  .check-row label { flex: 1; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .target-info { display: flex; flex-direction: column; gap: 1px; }
  .target-info strong { color: var(--white); font-size: 13px; }
  .tag { font-size: 10.5px; font-weight: 700; padding: 2px 7px; border-radius: 5px; border: 1px solid var(--border); color: var(--muted); flex-shrink: 0; }
  .tag.inst { border-color: var(--ok); color: var(--ok); background: rgba(58, 210, 159, 0.08); }
  .tag.det { border-color: var(--orange); color: var(--orange-soft); background: rgba(218, 112, 76, 0.1); }
  .path-hint { color: var(--muted); font-size: 11.5px; }
  .radio-row {
    display: flex; align-items: flex-start; gap: 9px;
    padding: 4px 8px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 13px;
    color: var(--muted);
    transition: background 0.12s ease;
  }
  .radio-row:hover { background: rgba(255, 255, 255, 0.03); }
  .radio-row input { margin-top: 2px; }
  .radio-row strong { color: var(--white); }

  .btn-row { display: flex; flex-wrap: wrap; gap: 8px; margin: 7px 0; }
  button.primary, a.btn-link {
    cursor: pointer;
    background: var(--orange);
    color: #120B09;
    border: 1px solid var(--orange);
    border-radius: 6px;
    padding: 7px 15px;
    font-weight: 800;
    font-size: 13px;
    text-decoration: none;
    display: inline-block;
  }
  button.primary:hover, a.btn-link:hover { background: var(--orange-hover); border-color: var(--orange-hover); text-decoration: none; }
  button.secondary {
    cursor: pointer;
    background: #202532;
    color: var(--text);
    border: 1px solid #353E52;
    border-radius: 6px;
    padding: 7px 13px;
    font-weight: 700;
    font-size: 12.5px;
  }
  button.secondary:hover { border-color: var(--orange); color: var(--white); }
  button.danger {
    cursor: pointer;
    background: #1C1820;
    color: var(--mag);
    border: 1px solid #592634;
    border-radius: 6px;
    padding: 7px 13px;
    font-weight: 700;
    font-size: 12.5px;
  }
  button.danger:hover { background: #281B22; border-color: var(--mag); }
  button:disabled { opacity: 0.4; cursor: not-allowed; }

  .log-box {
    background: #0B0D12;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 9px 11px;
    margin-top: 8px;
    max-height: 120px;
    overflow-y: auto;
    font-size: 12px;
    color: var(--muted);
    white-space: pre-wrap;
  }
  .log-box:empty { display: none; }
  .status-line { font-weight: 600; font-size: 12.5px; margin-top: 4px; color: var(--muted); }
  .status-line.ok { color: var(--ok); }
  .status-line.err { color: var(--mag); }

  .steps-list { list-style: none; counter-reset: st; }
  .steps-list li {
    counter-increment: st;
    padding: 7px 0 7px 32px;
    position: relative;
    font-size: 13.5px;
    color: var(--text);
  }
  .steps-list li::before {
    content: counter(st);
    position: absolute; left: 0; top: 7px;
    width: 21px; height: 21px;
    border-radius: 5px;
    border: 1px solid var(--orange);
    color: var(--orange-soft);
    font-size: 11px; font-weight: 700;
    display: inline-flex; align-items: center; justify-content: center;
    font-family: ui-monospace, monospace;
  }
  a { color: var(--orange-soft); text-decoration: none; }
  a:hover { text-decoration: underline; }
  code { color: var(--orange-soft); background: #222836; border-radius: 4px; padding: 2px 6px; font-size: 12px; }

  .key-input-wrap { display: flex; gap: 8px; margin-top: 8px; }
  input[type="password"], input[type="text"] {
    flex: 1;
    background: #0E1118;
    border: 1px solid #30384A;
    border-radius: 6px;
    color: var(--white);
    padding: 9px 11px;
    font-size: 13px;
    outline: none;
  }
  input[type="password"]::placeholder, input[type="text"]::placeholder { color: #7C879B; }
  input[type="password"]:focus, input[type="text"]:focus { border-color: var(--orange); }

  .paste-block {
    background: #0E1118;
    border: 1px solid #45302A;
    border-left: 3px solid var(--orange);
    border-radius: 6px;
    padding: 11px 13px;
    font-size: 12.5px;
    color: #F1F3F6;
    white-space: pre-wrap;
    margin: 8px 0 10px;
    user-select: all;
  }
  .privacy-note {
    font-size: 12.5px;
    color: var(--muted);
    border-left: 2.5px solid var(--orange);
    padding-left: 11px;
    margin-top: 12px;
  }
  .jev-warn-card {
    background: #1C1615;
    border: 1px solid #59352A;
    border-left: 3.5px solid var(--orange);
    border-radius: 9px;
    padding: 10px 13px;
    margin-top: 8px;
  }
  .jev-warn-head {
    color: var(--orange-soft);
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 0.06em;
    margin-bottom: 5px;
  }
  .jev-jack-quote {
    color: var(--text);
    font-size: 12px;
    line-height: 1.4;
  }
  .jev-jack-quote p + p { margin-top: 5px; }
  .jev-policy-box {
    background: #12141B;
    border: 1px solid #2A3140;
    border-radius: 6px;
    padding: 7px 10px;
    margin-top: 7px;
  }
  .jev-policy-meta {
    color: var(--muted);
    font-size: 10.5px;
    font-weight: 700;
    margin-bottom: 5px;
  }
  .jev-policy-quotes {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .jev-policy-quotes li {
    font-size: 11px;
    line-height: 1.35;
    color: var(--muted);
    border-left: 2px solid #4A3630;
    padding-left: 8px;
  }
  .jev-policy-link {
    margin-top: 6px;
    font-size: 11.5px;
    font-weight: 700;
  }

  .pager {
    background: #10131A;
    border-top: 1px solid var(--border);
    padding: 9px 20px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
  }
  .pager-left, .pager-right { display: flex; align-items: center; gap: 9px; }
  .pager-meta { font-size: 11.5px; color: var(--dim); }
</style>
</head>
<body>
<header>
  <div>
    <div class="brand-row">
      <span class="kicker mono">LOCAL SETUP WIZARD</span>
    </div>
    <h1>/slopgap Watcher Setup</h1>
    <div class="sub">Localhost only (127.0.0.1) &middot; Claude Code Desktop</div>
  </div>
  <div class="hdr-right">
    <div id="nodePill" class="pill mono">NODE READY</div>
    <div class="sound-bar">
      <button id="prevTrackBtn" class="btn-track mono" type="button" aria-label="Previous track">&lt;</button>
      <span id="trackLabel" class="track-label mono">1/3</span>
      <button id="nextTrackBtn" class="btn-track mono" type="button" aria-label="Next track">&gt;</button>
      <button id="soundBtn" class="btn-sound mono" type="button">&#9834; SOUND: ON</button>
    </div>
  </div>
</header>

<nav class="stepper mono" aria-label="Setup steps">
  <button id="stepBtn1" class="step-pill" type="button" data-page="1"><span class="num">1</span><span>Install</span></button>
  <button id="stepBtn2" class="step-pill" type="button" data-page="2"><span class="num">2</span><span>JEV Account</span></button>
  <button id="stepBtn3" class="step-pill" type="button" data-page="3"><span class="num">3</span><span>Make Key</span></button>
  <button id="stepBtn4" class="step-pill" type="button" data-page="4"><span class="num">4</span><span>Paste &amp; Go</span></button>
</nav>

<main>
  <!-- PAGE 1: INSTALL SKILL -->
  <section id="page1" class="page">
    <div class="page-head">
      <div class="page-title">Install or Update /slopgap Into Claude Code Desktop</div>
      <div class="page-num mono">PAGE 1 OF 4</div>
    </div>

    <div class="step-zone">
      <div class="step-zone-head">
        <span class="step-badge mono">STEP 1</span>
        <span class="step-zone-title">Choose Install Location</span>
        <span class="step-zone-sub">Confirm target app is checked</span>
      </div>
      <div id="targetsCard" class="card"></div>
      <div class="custom-loc">
        <div class="custom-loc-head">
          <label for="cbCustomDir"><input id="cbCustomDir" type="checkbox" /> <strong>Custom / Project Folder (Optional)</strong></label>
          <span class="sub">for non-default installs or per-repo skills</span>
        </div>
        <div class="custom-loc-row">
          <input id="customDirInput" class="mono" type="text" autocomplete="off" spellcheck="false" placeholder="Optional: paste or browse a folder (e.g. ~/.claude/skills or a repo/.claude)" />
          <button id="btnBrowseDir" class="secondary mono" type="button">Browse&hellip;</button>
          <button id="btnClearDir" class="secondary mono" type="button" style="display:none;">Clear</button>
        </div>
        <div id="customDirPreview" class="custom-loc-hint mono">Auto-detects CLAUDE_CONFIG_DIR when set. Installs into a dedicated /slopgap subfolder.</div>
      </div>
    </div>

    <div class="step-arrow" aria-hidden="true">
      <span class="step-arrow-badge">&#8595;</span>
    </div>

    <div class="step-zone">
      <div class="step-zone-head">
        <span class="step-badge mono">STEP 2</span>
        <span class="step-zone-title">Pick Sensitivity &amp; JEV Spend Setting</span>
        <span class="step-zone-sub">Change anytime via /slopgap settings or SLOPGAP_SPEND</span>
      </div>
      <div class="card">
        <label class="radio-row"><input type="radio" name="preset" value="balanced" checked /> <span><strong>Balanced (Recommended):</strong> catches real drift and secret leaks, quiet on normal work.</span></label>
        <label class="radio-row"><input type="radio" name="preset" value="strict" /> <span><strong>Strict:</strong> tighter alerts for high-stakes or overnight runs.</span></label>
        <label class="radio-row"><input type="radio" name="preset" value="relaxed" /> <span><strong>Relaxed:</strong> fewer borderline alerts while brainstorming.</span></label>
      </div>
      <div class="card" style="margin-top:8px;">
        <div class="sec-title mono" style="margin-bottom:6px;">JEV Spend Setting (checks per turn &amp; est. USD spend)</div>
        <label class="radio-row"><input type="radio" name="jevSpendLevel" value="high" checked /> <span><strong>HIGH/DEFAULT (225 checks &middot; est. ~$0.0032/turn):</strong> full 225-check coverage + sliding windows (default).</span></label>
        <label class="radio-row"><input type="radio" name="jevSpendLevel" value="medium" /> <span><strong>MEDIUM (118 checks &middot; est. ~$0.0025/turn):</strong> strips the 107 least-triggered checks across real runs.</span></label>
        <label class="radio-row"><input type="radio" name="jevSpendLevel" value="low" /> <span><strong>LOW (53 checks &middot; est. ~$0.0018/turn):</strong> top core thinking, headline eyes, 2-hop rule/cap &amp; scope checks.</span></label>
        <label class="radio-row"><input type="radio" name="jevSpendLevel" value="very_low" /> <span><strong>VERY LOW (27 checks &middot; est. ~$0.0008/turn):</strong> tightest high-trigger core (thinking rule/cap/goal, early-stop, headline eyes).</span></label>
        <label class="radio-row"><input type="radio" name="jevSpendLevel" value="off" /> <span><strong>JEV OFF (0 checks &middot; $0.00 &mdash; no calls out):</strong> zero outbound JEV API calls; offline deterministic checks only.</span></label>
      </div>
    </div>

    <div class="step-arrow" aria-hidden="true">
      <span class="step-arrow-badge">&#8595;</span>
    </div>

    <div class="step-zone">
      <div class="step-zone-head">
        <span class="step-badge mono">STEP 3</span>
        <span class="step-zone-title">Install or Update Skill Files</span>
        <span class="step-zone-sub">Then click Next: Page 2 below</span>
      </div>
      <div class="reinstall-note">
        <strong>Updating or reinstalling?</strong> Just click <strong>Install / Update /slopgap</strong> &mdash; no need to uninstall first. Your <code>~/.slopgap/</code> settings and API key stay untouched. (Use <strong>Uninstall Selected</strong> only to remove <code>/slopgap</code>.)
      </div>
      <div class="btn-row" style="margin-top:0;">
        <button id="btnInstall" class="primary" type="button">Install / Update /slopgap</button>
        <button id="btnUninstall" class="danger" type="button">Uninstall Selected</button>
      </div>
      <div class="card">
        <div id="installStatus" class="status-line">Ready. Click Install / Update /slopgap, then press Next.</div>
        <div id="installLog" class="log-box mono"></div>
      </div>
    </div>
  </section>

  <!-- PAGE 2: CREATE TYPESAFE JEV ACCOUNT -->
  <section id="page2" class="page">
    <div class="page-head">
      <div class="page-title">Set Up Your Free TypeSafe JEV Account</div>
      <div class="page-num mono">PAGE 2 OF 4</div>
    </div>

    <div class="card">
      <div class="sec-title mono">Why TypeSafe JEV?</div>
      <p style="margin-bottom:10px; color:var(--text);">
        Slopgap scores your agent with <strong>TypeSafe JEV</strong> (a fast Decision Model, not a chat LLM). It runs in ~0.2 sec and costs about <strong>$0.001 per turn</strong> ($0.042 per 1M input tokens; output tokens are free).
      </p>
      <ol class="steps-list">
        <li>Open the TypeSafe Console using the orange button below and sign in (or create a free account).</li>
        <li>Click <strong>Billing</strong> in the left sidebar and add a <strong>$5 prepaid pack</strong> (covers roughly 5,000+ audited turns and does not expire).</li>
        <li>Come back to this window and click <strong>Next: Page 3</strong> to create your API key.</li>
      </ol>
      <div class="btn-row" style="margin-top:12px;">
        <a class="btn-link mono" href="https://console.typesafe.ai" target="_blank" rel="noopener noreferrer">Open console.typesafe.ai &#8599;</a>
      </div>
      <div class="privacy-note">
        <strong>Want to try offline first?</strong> Skip straight to Page 4. You can run <code>/slopgap audit latest --dry-run</code> with zero API key and zero network traffic.<br />
        <strong>Power users (self-hosted):</strong> Normal online TypeSafe JEV is the default. To point at your own self-hosted <code>/v1/systemone</code> or <code>/v1/decisions</code> engine (Ollaya, Ollama, sys1, vLLM, LiteLLM, Bifrost), configure it anytime in <code>/slopgap settings</code>.
      </div>
    </div>

    <div class="jev-warn-card">
      <div class="jev-warn-head mono">&#9888; DATA &amp; PRIVACY WARNING &middot; TYPESAFE.AI SERVERS</div>
      <div class="jev-jack-quote">
        <p><strong>Jack note:</strong> Obviously your data already goes to the squid gods, but using JEV also hits typesafe.ai servers. This may be a concern if you have very sensitive data! Use good judgment. Personally, I've read the documentation and I feel more comfortable sending data there than Anthropic, but I'm just some random dude with opinions - read their documentation yourself.</p>
        <p>I DID try some local model JEV alternatives that seemed really promising, but I was just getting objectively less accurate results in A/B testing compared to the cloud flavor, and this thing burns pennies, so cloud made sense here. This may change over time, and may be a fun project to try out!</p>
      </div>
      <div class="jev-policy-box">
        <div class="jev-policy-meta mono">TypeSafe AI Privacy Policy quotes (Policy updated Nov 19, 2025 &middot; Captured Dec 1, 2026):</div>
        <ul class="jev-policy-quotes">
          <li>&ldquo;We collect the personal data you provide when you use the Services, including your prompts, data, instructions, and other input (&ldquo;Input&rdquo;). We will not train or fine tune any artificial intelligence or machine learning models on your prompts or other Input.&rdquo;</li>
          <li>&ldquo;We (1) will not train or fine tune any artificial intelligence or machine learning models on Input, and (2) will not disclose any Input to a third party other than our service providers.&rdquo;</li>
          <li>&ldquo;We do not &ldquo;sell&rdquo; personal data nor &ldquo;share&rdquo; personal data for cross-contextual behavioral advertising.&rdquo;</li>
          <li>&ldquo;We retain personal data about you for as long as reasonably necessary to provide you with the Services, or otherwise in support of our business or commercial purposes. When you request that we do so, we take measures to delete your personal data or keep it in a form that does not permit identifying you when this personal data is no longer reasonably necessary for the purposes for which we process it, unless we are required by law to keep this data for a longer period.&rdquo;</li>
        </ul>
        <div class="jev-policy-link">
          Full policy: <a href="https://typesafe.ai/legal/privacy-policy" target="_blank" rel="noopener noreferrer">https://typesafe.ai/legal/privacy-policy &#8599;</a>
        </div>
      </div>
    </div>
  </section>

  <!-- PAGE 3: CREATE JEV API KEY -->
  <section id="page3" class="page">
    <div class="page-head">
      <div class="page-title">Generate Your TypeSafe JEV API Key</div>
      <div class="page-num mono">PAGE 3 OF 4</div>
    </div>

    <div class="card">
      <div class="sec-title mono">Step-by-Step Key Creation</div>
      <ol class="steps-list">
        <li>Open the <strong>API Keys</strong> page at TypeSafe using the button below.</li>
        <li>Click <strong>Create API Key</strong> and name it <code class="mono">slopgap-local</code>.</li>
        <li>Copy the key right away (TypeSafe displays a new key only once).</li>
        <li>Click <strong>Next: Page 4</strong> below to paste it safely into this local window. <strong>Never paste API keys into an AI chat window.</strong></li>
      </ol>
      <div class="btn-row" style="margin-top:12px;">
        <a class="btn-link mono" href="https://console.typesafe.ai/keys" target="_blank" rel="noopener noreferrer">Open API Keys Page &#8599;</a>
      </div>
      <div class="privacy-note">
        <strong>Privacy &amp; Local Scrubbing:</strong> Slopgap tracks nothing and scrubs API keys, private keys, and <code>.env</code> secrets locally before sending anything to <code>https://api.typesafe.ai</code>. <a href="https://typesafe.ai/legal/privacy-policy" target="_blank" rel="noopener noreferrer">TypeSafe Privacy Policy</a>.
      </div>
    </div>
  </section>

  <!-- PAGE 4: PASTE KEY & QUICK-START PASTE BLOCK -->
  <section id="page4" class="page">
    <div class="page-head">
      <div class="page-title">Paste Your JEV Key &amp; Start Watching</div>
      <div class="page-num mono">PAGE 4 OF 4</div>
    </div>

    <div class="step-zone">
      <div class="step-zone-head">
        <span class="step-badge mono">STEP 1</span>
        <span class="step-zone-title">Paste &amp; Test Your TypeSafe JEV API Key</span>
        <span class="step-zone-sub">Saved privately on this machine</span>
      </div>
      <div class="card">
        <div id="keyCurrent" class="sub" style="margin-bottom:6px;">Checking existing key...</div>
        <div class="key-input-wrap">
          <input id="keyInput" class="mono" type="password" autocomplete="off" spellcheck="false" placeholder="Paste your TypeSafe JEV API key here..." />
          <button id="btnToggleKey" class="secondary mono" type="button">Show</button>
        </div>
        <div id="macKeychainWrap" style="display:none; margin-top:8px;">
          <label style="cursor:pointer; font-size:11.5px; color:var(--muted);">
            <input id="chkKeychain" type="checkbox" /> Save into macOS Keychain instead of <code class="mono">~/.slopgap/credentials.json</code> (0600)
          </label>
        </div>
        <div class="btn-row">
          <button id="btnSaveKey" class="primary" type="button">Save &amp; Test Key</button>
          <button id="btnTestKey" class="secondary" type="button">Test Existing Key</button>
        </div>
        <div id="keyStatus" class="status-line mono">No key submitted yet.</div>
        <div id="keyLog" class="log-box mono"></div>
      </div>
    </div>

    <div class="step-arrow" aria-hidden="true">
      <span class="step-arrow-badge">&#8595;</span>
    </div>

    <div class="step-zone">
      <div class="step-zone-head">
        <span class="step-badge mono">STEP 2</span>
        <span class="step-zone-title">Paste Into Claude Code Desktop</span>
        <span class="step-zone-sub">Open a fresh chat tab first</span>
      </div>
      <div class="card">
        <div class="sub">Copy either command below and paste it into Claude Code Desktop:</div>
        <pre id="pasteBlock" class="paste-block mono">/slopgap status
# Or type inside any active working chat to launch a live watcher:
/slopgap</pre>
        <div class="btn-row" style="margin:0;">
          <button id="btnCopyPaste" class="secondary mono" type="button">Copy /slopgap Commands</button>
          <span id="copyConfirm" class="sub mono" style="align-self:center; color:var(--ok);"></span>
        </div>
      </div>
    </div>
  </section>
</main>

<div class="pager mono">
  <div class="pager-left">
    <button id="btnBack" class="secondary mono" type="button">&larr; Back</button>
    <span id="pagerMeta" class="pager-meta">PAGE 1 / 4 &middot; OPTIK MEDIA AND DESIGN</span>
  </div>
  <div class="pager-right">
    <button id="btnNext" class="primary mono" type="button">Next &rarr;</button>
    <button id="btnClose" class="secondary mono" type="button">Finish &amp; Close</button>
  </div>
</div>

<script>
(() => {
  'use strict';
  const TOKEN = ${safeTokenJson};
  const START_PAGE = ${safeStartPage};
  // Scrub token from browser address bar immediately
  try { window.history.replaceState({}, '', '/'); } catch {}

  // --- 3-Track Switchable Web Audio API Chiptune Engine (zero external files) ---
  const TRACK_COUNT = 3;
  const TRACK_VOL = [0.20, 0.14, 0.21];
  const T1_STEP_DUR = 60 / (172 * 4);
  const T2_STEP_DUR = 60 / (138 * 4);
  const BPM = 118;
  const STEP_DUR = 60 / (BPM * 4);
  const TRACK_STEP_DUR = [T1_STEP_DUR, T2_STEP_DUR, STEP_DUR];
  const TRACK_LOOP_STEPS = [256, 128, 256];
  const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

  let audioCtx = null, masterGain = null, trackBus = null, noiseBuf = null, lfsrNoiseBuf = null;
  let pulse125Wave = null, pulse25Wave = null, crushCurve = null;
  let t1ChipBus = null, t1Comp = null;
  let mixBus = null, delaySend = null, t3DelayWet = null;
  let stepTimer = null, nextNoteTime = 0, stepIdx = 0, lastLeadMidi = 0;
  let currentTrack = 0, activePipelineTrack = -1;
  let soundOn = false, wantSound = true, userMuted = false, playGen = 0;

  const soundBtn = document.getElementById('soundBtn');
  const prevTrackBtn = document.getElementById('prevTrackBtn');
  const nextTrackBtn = document.getElementById('nextTrackBtn');
  const trackLabel = document.getElementById('trackLabel');

  function updateTrackLabel() {
    if (trackLabel) trackLabel.textContent = (currentTrack + 1) + '/' + TRACK_COUNT;
  }

  function updateSoundBtn() {
    if (!soundBtn) return;
    if (wantSound && !userMuted) {
      soundBtn.textContent = '\u266A SOUND: ON';
      soundBtn.classList.remove('muted');
    } else {
      soundBtn.textContent = '\u266A SOUND: OFF';
      soundBtn.classList.add('muted');
    }
  }

  function makePanner(ctx, panVal) {
    if (typeof ctx.createStereoPanner === 'function') {
      const p = ctx.createStereoPanner();
      p.pan.value = panVal;
      return p;
    }
    return ctx.createGain();
  }

  function makePulseWave(ctx, duty) {
    const harmonics = 32;
    const real = new Float32Array(harmonics + 1);
    const imag = new Float32Array(harmonics + 1);
    for (let k = 1; k <= harmonics; k++) {
      real[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * duty);
    }
    return ctx.createPeriodicWave(real, imag);
  }

  function buildBitcrushCurve(levels) {
    const n = 2048;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = Math.round(x * levels) / levels;
    }
    return curve;
  }

  function buildLfsrNoiseBuffer(ctx) {
    const sr = ctx.sampleRate;
    const len = Math.floor(sr * 0.40);
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const hold = Math.max(1, Math.round(sr / 18000));
    let lfsr = 0x7FFF;
    let val = 1;
    for (let i = 0; i < len; i++) {
      if (i % hold === 0) {
        const bit = ((lfsr & 1) ^ ((lfsr >> 1) & 1)) & 1;
        lfsr = (lfsr >> 1) | (bit << 14);
        val = (lfsr & 1) ? 1.0 : -1.0;
      }
      d[i] = val;
    }
    return buf;
  }

  function ensureAudio() {
    if (audioCtx) return audioCtx;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return null;
    audioCtx = new AudioContext();

    masterGain = audioCtx.createGain();
    masterGain.gain.value = 0.0001;
    masterGain.connect(audioCtx.destination);

    noiseBuf = audioCtx.createBuffer(1, Math.floor(audioCtx.sampleRate * 0.16), audioCtx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    lfsrNoiseBuf = buildLfsrNoiseBuffer(audioCtx);
    pulse125Wave = makePulseWave(audioCtx, 0.125);
    pulse25Wave = makePulseWave(audioCtx, 0.25);
    crushCurve = buildBitcrushCurve(20);
    return audioCtx;
  }

  function teardownTrackPipeline(now) {
    if (trackBus) {
      const oldBus = trackBus;
      const oldWet = t3DelayWet;
      try {
        oldBus.gain.cancelScheduledValues(now);
        oldBus.gain.setValueAtTime(Math.max(0.0001, oldBus.gain.value), now);
        oldBus.gain.linearRampToValueAtTime(0.0001, now + 0.012);
      } catch {}
      setTimeout(() => {
        try { oldBus.disconnect(); } catch {}
        if (oldWet) { try { oldWet.disconnect(); } catch {} }
      }, 25);
    }
    trackBus = null;
    t1ChipBus = null;
    t1Comp = null;
    mixBus = null;
    delaySend = null;
    t3DelayWet = null;
  }

  function buildTrackPipeline(trackIdx) {
    if (!audioCtx || !masterGain) return;
    const now = audioCtx.currentTime;
    teardownTrackPipeline(now);

    trackBus = audioCtx.createGain();
    trackBus.gain.value = 1.0;
    trackBus.connect(masterGain);

    if (trackIdx === 0) {
      const comp = audioCtx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 8;
      comp.ratio.value = 6;
      comp.attack.value = 0.003;
      comp.release.value = 0.09;
      comp.connect(trackBus);
      t1Comp = comp;

      const preCrush = audioCtx.createGain();
      preCrush.gain.value = 1.25;
      const crusher = audioCtx.createWaveShaper();
      crusher.curve = crushCurve;
      crusher.oversample = 'none';
      const postCrush = audioCtx.createGain();
      postCrush.gain.value = 0.85;

      preCrush.connect(crusher);
      crusher.connect(postCrush);
      postCrush.connect(comp);
      t1ChipBus = preCrush;
    } else if (trackIdx === 2) {
      const comp = audioCtx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 18;
      comp.ratio.value = 3;
      comp.attack.value = 0.008;
      comp.release.value = 0.18;

      mixBus = audioCtx.createGain();
      mixBus.gain.value = 1.0;

      delaySend = audioCtx.createGain();
      delaySend.gain.value = 1.0;
      const delayWet = audioCtx.createGain();
      delayWet.gain.value = 0.38;
      t3DelayWet = delayWet;

      const dotted8th = STEP_DUR * 3;
      const delayL = audioCtx.createDelay(1.5);
      const delayR = audioCtx.createDelay(1.5);
      delayL.delayTime.value = dotted8th;
      delayR.delayTime.value = dotted8th;

      const fltL = audioCtx.createBiquadFilter();
      fltL.type = 'lowpass';
      fltL.frequency.value = 2400;
      fltL.Q.value = 0.7;

      const fltR = audioCtx.createBiquadFilter();
      fltR.type = 'lowpass';
      fltR.frequency.value = 2100;
      fltR.Q.value = 0.7;

      const fbA = audioCtx.createGain();
      fbA.gain.value = 0.54;
      const fbB = audioCtx.createGain();
      fbB.gain.value = 0.48;

      const panL = makePanner(audioCtx, -0.58);
      const panR = makePanner(audioCtx, 0.58);

      delaySend.connect(delayL);
      delayL.connect(fltL);
      fltL.connect(panL);
      panL.connect(delayWet);

      fltL.connect(fbA);
      fbA.connect(delayR);
      delayR.connect(fltR);
      fltR.connect(panR);
      panR.connect(delayWet);

      fltR.connect(fbB);
      fbB.connect(delayL);

      delayWet.connect(mixBus);
      mixBus.connect(comp);
      comp.connect(trackBus);
    }
    activePipelineTrack = trackIdx;
  }

  // --- TRACK 1 (DEFAULT): Dirty Glitchy 172 BPM DnB Keygen Chiptune (F minor, 16 bars / 256 steps) ---
  const T1_CHORDS = [
    { root: 41, arp: [65, 68, 72] },
    { root: 37, arp: [61, 65, 68] },
    { root: 39, arp: [63, 67, 70] },
    { root: 36, arp: [60, 64, 67, 70] },
    { root: 41, arp: [65, 68, 72] },
    { root: 34, arp: [58, 61, 65] },
    { root: 37, arp: [61, 65, 68] },
    { root: 36, arp: [60, 64, 67, 70] },
    { root: 44, arp: [68, 72, 75] },
    { root: 39, arp: [63, 67, 70] },
    { root: 41, arp: [65, 68, 72] },
    { root: 37, arp: [61, 65, 68] },
    { root: 34, arp: [58, 61, 65] },
    { root: 36, arp: [60, 65, 68] },
    { root: 37, arp: [61, 65, 68] },
    { root: 36, arp: [60, 64, 67, 70] }
  ];
  const T1_LEAD = [
    77,0,80,0, 84,0,80,77, 79,0,77,75, 72,0,75,0,
    73,0,77,0, 80,0,77,73, 75,0,73,72, 68,0,72,0,
    75,0,79,0, 82,0,79,75, 77,0,75,73, 70,0,75,0,
    76,0,79,0, 84,82,79,76, 79,76,72,76, 79,82,84,0,
    84,0,80,0, 77,0,80,84, 82,0,80,79, 77,0,72,0,
    82,0,77,0, 73,0,77,82, 80,0,77,75, 73,0,70,0,
    77,0,73,0, 80,0,77,73, 85,0,84,80, 77,0,73,0,
    79,76,72,0, 76,79,82,0, 84,82,79,76, 72,76,79,84,
    80,0,84,0, 87,0,84,80, 82,0,80,79, 75,0,80,0,
    79,0,82,0, 87,0,82,79, 80,0,79,77, 75,0,79,0,
    84,0,80,0, 89,0,87,84, 82,0,80,77, 80,0,84,0,
    85,0,80,0, 77,0,80,85, 84,80,77,73, 77,80,85,0,
    82,0,85,0, 89,0,85,82, 84,0,82,80, 77,0,82,0,
    80,0,84,0, 87,0,84,80, 77,0,80,84, 80,0,77,0,
    77,0,80,0, 85,0,80,77, 84,0,80,77, 73,0,77,0,
    79,76,72,76, 79,82,84,82, 79,76,72,76, 79,84,88,84
  ];
  const T1_BASS_PAT = [0, -1, -1, 12, -1, -1, 7, -1, 0, -1, 12, -1, 7, -1, 12, 7];

  function playT1Lead(midi, start, dur, vol, vibrato) {
    if (!t1ChipBus) return;
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.setPeriodicWave(pulse125Wave);
    osc.frequency.setValueAtTime(midiHz(midi), start);

    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(vol, start + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    let lfo = null;
    if (vibrato && dur >= 0.12) {
      lfo = audioCtx.createOscillator();
      const lfoG = audioCtx.createGain();
      lfo.type = 'sine';
      lfo.frequency.value = 8.5;
      lfoG.gain.setValueAtTime(0.0001, start);
      lfoG.gain.linearRampToValueAtTime(22, start + 0.045);
      lfo.connect(lfoG);
      lfoG.connect(osc.detune);
    }

    osc.connect(g);
    g.connect(t1ChipBus);
    osc.start(start);
    if (lfo) lfo.start(start);
    osc.stop(start + dur + 0.01);
    if (lfo) lfo.stop(start + dur + 0.01);
  }

  function playT1TrackerArp(arpNotes, start, dur, vol) {
    if (!t1ChipBus) return;
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.setPeriodicWave(pulse25Wave);

    const stepMs = 0.029;
    const ticks = Math.max(3, Math.floor(dur / stepMs));
    for (let k = 0; k < ticks; k++) {
      osc.frequency.setValueAtTime(midiHz(arpNotes[k % arpNotes.length]), start + k * stepMs);
    }

    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(vol, start + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    osc.connect(g);
    g.connect(t1ChipBus);
    osc.start(start);
    osc.stop(start + dur + 0.01);
  }

  function playT1Bass(midi, start, dur, slideToMidi) {
    if (!t1ChipBus) return;
    const f1 = midiHz(midi);
    const saw = audioCtx.createOscillator();
    const sq = audioCtx.createOscillator();
    const gSaw = audioCtx.createGain();
    const gSq = audioCtx.createGain();
    const flt = audioCtx.createBiquadFilter();
    const env = audioCtx.createGain();

    saw.type = 'sawtooth';
    sq.setPeriodicWave(pulse25Wave);
    saw.detune.value = -6;
    sq.detune.value = 6;
    saw.frequency.setValueAtTime(f1, start);
    sq.frequency.setValueAtTime(f1, start);
    if (slideToMidi > 0) {
      const f2 = midiHz(slideToMidi);
      saw.frequency.exponentialRampToValueAtTime(f2, start + dur * 0.85);
      sq.frequency.exponentialRampToValueAtTime(f2, start + dur * 0.85);
    }

    flt.type = 'lowpass';
    flt.Q.value = 3.0;
    flt.frequency.setValueAtTime(1650, start);
    flt.frequency.exponentialRampToValueAtTime(240, start + Math.min(dur, 0.14));

    gSaw.gain.value = 0.56;
    gSq.gain.value = 0.44;
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(0.38, start + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    saw.connect(gSaw);
    sq.connect(gSq);
    gSaw.connect(flt);
    gSq.connect(flt);
    flt.connect(env);
    env.connect(t1ChipBus);

    saw.start(start);
    sq.start(start);
    saw.stop(start + dur + 0.01);
    sq.stop(start + dur + 0.01);
  }

  function playT1GlitchDive(start, dur) {
    if (!t1ChipBus) return;
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.setPeriodicWave(pulse125Wave);
    osc.frequency.setValueAtTime(1450, start);
    osc.frequency.exponentialRampToValueAtTime(155, start + dur);
    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(0.22, start + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(g);
    g.connect(t1ChipBus);
    osc.start(start);
    osc.stop(start + dur + 0.01);
  }

  function playT1Drum(kind, start, accent, rateMult) {
    if (!t1Comp) return;
    if (kind === 'kick') {
      const osc = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(accent ? 160 : 140, start);
      osc.frequency.exponentialRampToValueAtTime(42, start + 0.068);
      g.gain.setValueAtTime(accent ? 0.62 : 0.42, start);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.088);
      osc.connect(g);
      g.connect(t1Comp);
      osc.start(start);
      osc.stop(start + 0.095);
    } else if (kind === 'snare') {
      const src = audioCtx.createBufferSource();
      const flt = audioCtx.createBiquadFilter();
      const g = audioCtx.createGain();
      src.buffer = lfsrNoiseBuf;
      src.playbackRate.value = rateMult || (accent ? 1.05 : 1.25);
      flt.type = 'bandpass';
      flt.frequency.value = accent ? 2200 : 2650;
      flt.Q.value = 0.85;
      const dur = accent ? 0.095 : 0.048;
      g.gain.setValueAtTime(accent ? 0.34 : 0.14, start);
      g.gain.exponentialRampToValueAtTime(0.001, start + dur);
      src.connect(flt);
      flt.connect(g);
      g.connect(t1Comp);
      src.start(start);
      src.stop(start + dur + 0.01);

      const body = audioCtx.createOscillator();
      const bg = audioCtx.createGain();
      body.type = 'triangle';
      body.frequency.setValueAtTime(accent ? 215 : 250, start);
      body.frequency.exponentialRampToValueAtTime(125, start + 0.04);
      bg.gain.setValueAtTime(accent ? 0.24 : 0.09, start);
      bg.gain.exponentialRampToValueAtTime(0.001, start + 0.048);
      body.connect(bg);
      bg.connect(t1Comp);
      body.start(start);
      body.stop(start + 0.055);
    } else if (kind === 'glitch') {
      if (!t1ChipBus) return;
      const src = audioCtx.createBufferSource();
      const g = audioCtx.createGain();
      src.buffer = lfsrNoiseBuf;
      src.playbackRate.value = rateMult || 0.72;
      g.gain.setValueAtTime(0.22, start);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.045);
      src.connect(g);
      g.connect(t1ChipBus);
      src.start(start);
      src.stop(start + 0.055);
    } else {
      const src = audioCtx.createBufferSource();
      const hp = audioCtx.createBiquadFilter();
      const g = audioCtx.createGain();
      src.buffer = lfsrNoiseBuf;
      src.playbackRate.value = 1.65;
      hp.type = 'highpass';
      hp.frequency.value = 6200;
      const dur = accent ? 0.032 : 0.018;
      g.gain.setValueAtTime(accent ? 0.11 : 0.055, start);
      g.gain.exponentialRampToValueAtTime(0.001, start + dur);
      src.connect(hp);
      hp.connect(g);
      g.connect(t1Comp);
      src.start(start);
      src.stop(start + dur + 0.01);
    }
  }

  function scheduleStep1(s, t) {
    const bar = Math.floor(s / 16);
    const inBar = s % 16;
    const isB = bar >= 8;
    const isTurn = bar % 4 === 3;
    const chord = T1_CHORDS[bar];

    // 1. Sharp 12.5% NES pulse lead + micro-stutters
    const leadMidi = T1_LEAD[s];
    if (leadMidi > 0) {
      const isAcc = inBar === 0 || inBar === 4 || inBar === 8;
      const dur = (inBar === 0 || inBar === 2 || inBar === 4) ? T1_STEP_DUR * 1.45 : T1_STEP_DUR * 0.85;
      const vol = (isB ? 0.24 : 0.21) * (isAcc ? 1.12 : 0.94);
      if (inBar === 8 && (bar === 2 || bar === 6 || bar === 10 || bar === 14)) {
        playT1Lead(leadMidi, t, T1_STEP_DUR * 0.44, vol, false);
        playT1Lead(leadMidi, t + T1_STEP_DUR * 0.5, T1_STEP_DUR * 0.44, vol * 0.85, false);
      } else {
        playT1Lead(leadMidi, t, dur, vol, dur > T1_STEP_DUR);
      }
    }

    // 2. Classic 0xx rapid 3-note chord arpeggio bursts (25% C64 pulse, ~29ms per tone)
    if (inBar % 2 === 0 || (isTurn && inBar >= 10)) {
      const arpDur = isTurn && inBar >= 10 ? T1_STEP_DUR * 0.92 : T1_STEP_DUR * 1.75;
      playT1TrackerArp(chord.arp, t, arpDur, isB ? 0.14 : 0.115);
    }

    // 3. Growling saw+square DnB bassline with octave/fifth jumps + turnaround slide
    const bassOff = T1_BASS_PAT[inBar];
    if (bassOff >= 0) {
      const slideTo = (isTurn && inBar === 14) ? chord.root : 0;
      playT1Bass(chord.root + bassOff, t, T1_STEP_DUR * 1.55, slideTo);
    }

    // 4. ~172 BPM DnB breakbeat + breakcore 32nd/64th stutter fills on turnaround bars 3, 7, 11, 15
    if (inBar === 0 || inBar === 10) playT1Drum('kick', t, true);
    else if ((bar % 2 === 0 && inBar === 7) || (!isTurn && inBar === 14)) playT1Drum('kick', t, false);

    if (inBar === 4 || (inBar === 12 && !isTurn)) playT1Drum('snare', t, true, 1.0);
    else if (inBar === 7 || inBar === 9 || (inBar === 15 && !isTurn)) playT1Drum('snare', t, false, 1.25);

    if (isTurn && inBar === 12) {
      // 32nd/64th-note breakcore snare retrigger burst
      playT1Drum('snare', t, true, 1.05);
      playT1Drum('snare', t + T1_STEP_DUR * 0.5, false, 1.22);
      playT1Drum('snare', t + T1_STEP_DUR * 0.75, false, 1.42);
    } else if (isTurn && inBar === 14) {
      // Rapid 64th-note chip+LFSR stutter roll
      for (let k = 0; k < 4; k++) {
        playT1Drum('snare', t + k * T1_STEP_DUR * 0.25, k === 0, 1.15 + k * 0.16);
      }
      if (bar === 7 || bar === 15) playT1GlitchDive(t, T1_STEP_DUR * 0.9);
    } else if (isTurn && inBar === 15) {
      playT1GlitchDive(t, T1_STEP_DUR * 0.95);
      playT1Drum('glitch', t, false, 0.65);
    }

    playT1Drum('hat', t, inBar % 2 === 0);
  }

  // --- TRACK 2: Original 138 BPM Classic Keygen Chiptune (verbatim from original_track1.js) ---
  const T2_LEAD = [
    74,0,77,81,86,0,81,0,79,77,76,77,74,0,69,0,
    82,0,81,79,77,0,74,0,77,0,79,81,82,0,81,79,
    76,0,79,84,88,0,84,0,81,79,76,79,84,0,79,0,
    85,0,81,79,76,0,73,0,76,79,81,85,88,85,81,76,
    86,0,86,84,81,0,77,0,74,77,81,86,89,0,86,81,
    82,0,86,82,79,0,74,0,79,82,86,89,86,0,82,79,
    81,0,77,74,82,0,81,77,84,0,79,76,88,0,84,79,
    85,81,79,76,85,81,79,76,73,76,79,81,85,81,85,88
  ];
  const T2_BASS_OFF = [0,12,0,12,0,12,7,12,0,12,0,12,0,7,12,7];
  const T2_ARP = {
    Dm: [62,65,69], Bb: [58,62,65], C: [60,64,67], A7: [57,61,64,67], Gm: [55,58,62]
  };
  const getT2Chord = (step) => {
    const bar = Math.floor(step / 16), inBar = step % 16;
    if (bar === 0 || bar === 4) return { root: 38, arp: T2_ARP.Dm };
    if (bar === 1) return { root: 34, arp: T2_ARP.Bb };
    if (bar === 2) return { root: 36, arp: T2_ARP.C };
    if (bar === 3 || bar === 7) return { root: 33, arp: T2_ARP.A7 };
    if (bar === 5) return { root: 43, arp: T2_ARP.Gm };
    return inBar < 8 ? { root: 34, arp: T2_ARP.Bb } : { root: 36, arp: T2_ARP.C };
  };

  function playT2Note(freq, type, start, dur, vol) {
    if (!trackBus) return;
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(vol, start + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(g);
    g.connect(trackBus);
    osc.start(start);
    osc.stop(start + dur + 0.01);
  }

  function playT2Drum(kind, start) {
    if (!trackBus) return;
    if (kind === 'kick') {
      const osc = audioCtx.createOscillator(), g = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(145, start);
      osc.frequency.exponentialRampToValueAtTime(38, start + 0.085);
      g.gain.setValueAtTime(0.55, start);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.095);
      osc.connect(g); g.connect(trackBus);
      osc.start(start); osc.stop(start + 0.1);
    } else {
      const src = audioCtx.createBufferSource(), flt = audioCtx.createBiquadFilter(), g = audioCtx.createGain();
      src.buffer = noiseBuf;
      flt.type = kind === 'snare' ? 'bandpass' : 'highpass';
      flt.frequency.value = kind === 'snare' ? 1800 : 7000;
      g.gain.setValueAtTime(kind === 'snare' ? 0.24 : 0.09, start);
      g.gain.exponentialRampToValueAtTime(0.001, start + (kind === 'snare' ? 0.09 : 0.03));
      src.connect(flt); flt.connect(g); g.connect(trackBus);
      src.start(start); src.stop(start + 0.1);
    }
  }

  function scheduleStep2(s, t) {
    const inBar = s % 16;
    const { root, arp } = getT2Chord(s);
    const leadNote = T2_LEAD[s];
    if (leadNote > 0) playT2Note(midiHz(leadNote), 'square', t, T2_STEP_DUR * 1.35, 0.26);
    playT2Note(midiHz(root + T2_BASS_OFF[inBar]), 'triangle', t, T2_STEP_DUR * 0.85, 0.36);
    playT2Note(midiHz(arp[s % arp.length]), 'sawtooth', t, T2_STEP_DUR * 0.55, 0.11);
    if (inBar === 0 || inBar === 6 || inBar === 8) playT2Drum('kick', t);
    if (inBar === 4 || inBar === 12) playT2Drum('snare', t);
    if (inBar % 2 === 1) playT2Drum('hat', t);
  }

  // --- TRACK 3: 118 BPM Mellow Dream-Chip Track (Royal Road, pure Web Audio API) ---
  // 16-bar progression in D Major (Section A: Bars 0-7 intimate; Section B: Bars 8-15 uplifting)
  const CHORDS = [
    { root: 43, pad: [55, 59, 62, 66], arp: [62, 66, 69, 71, 74, 78] }, // 0:  Gmaj7
    { root: 45, pad: [57, 61, 64, 66], arp: [64, 66, 69, 73, 76, 78] }, // 1:  A6
    { root: 47, pad: [59, 62, 66, 69], arp: [62, 66, 69, 73, 74, 78] }, // 2:  Bm9
    { root: 42, pad: [54, 57, 61, 64], arp: [61, 64, 66, 69, 73, 76] }, // 3:  F#m7
    { root: 43, pad: [55, 59, 62, 66], arp: [62, 66, 69, 71, 74, 78] }, // 4:  Gmaj7
    { root: 45, pad: [57, 61, 64, 71], arp: [64, 69, 71, 73, 76, 81] }, // 5:  Aadd9
    { root: 38, pad: [50, 57, 62, 66], arp: [62, 64, 66, 69, 74, 78] }, // 6:  Dadd9
    { root: 42, pad: [54, 57, 62, 66], arp: [61, 62, 66, 69, 74, 78] }, // 7:  D/F#
    { root: 43, pad: [55, 59, 66, 69], arp: [66, 69, 71, 74, 78, 81] }, // 8:  Gmaj9
    { root: 45, pad: [57, 61, 64, 69], arp: [64, 69, 73, 76, 78, 81] }, // 9:  A6/add9
    { root: 47, pad: [59, 62, 66, 73], arp: [66, 69, 73, 74, 78, 81] }, // 10: Bm9
    { root: 42, pad: [54, 57, 62, 66], arp: [62, 66, 69, 73, 74, 78] }, // 11: D/F#
    { root: 40, pad: [52, 55, 59, 66], arp: [62, 64, 66, 67, 71, 74] }, // 12: Em9
    { root: 43, pad: [55, 59, 62, 66], arp: [62, 66, 71, 74, 78, 81] }, // 13: Gmaj7
    { root: 38, pad: [50, 57, 61, 64], arp: [62, 64, 66, 69, 73, 76] }, // 14: Dmaj9
    { root: 45, pad: [57, 62, 64, 69], arp: [64, 69, 71, 74, 76, 81] }  // 15: Asus4 -> A
  ];

  // Expressive bittersweet lead: [globalStep, midiNote, durSteps]
  const LEAD_EVENTS = [
    [0, 78, 5], [6, 76, 3], [10, 74, 4], [14, 71, 2],
    [16, 73, 6], [22, 76, 4], [26, 78, 5],
    [32, 81, 3], [35, 78, 3], [38, 76, 4], [42, 74, 6],
    [48, 73, 6], [56, 69, 5],
    [64, 78, 5], [70, 76, 3], [74, 74, 3], [78, 78, 2],
    [80, 76, 6], [86, 73, 3], [90, 71, 4], [94, 73, 2],
    [96, 74, 6], [102, 76, 4], [106, 78, 6],
    [112, 81, 6], [120, 78, 3], [124, 81, 2], [126, 83, 2],
    [128, 81, 5], [134, 78, 3], [138, 74, 3], [142, 76, 2],
    [144, 78, 5], [150, 76, 3], [154, 73, 3], [158, 76, 2],
    [160, 78, 3], [163, 81, 3], [166, 83, 4], [170, 81, 3], [174, 78, 2],
    [176, 81, 6], [182, 78, 4], [186, 76, 5],
    [192, 78, 5], [198, 79, 3], [202, 78, 3], [206, 74, 2],
    [208, 71, 3], [211, 74, 3], [214, 78, 4], [218, 81, 5],
    [224, 78, 6], [230, 76, 4], [234, 74, 6],
    [240, 76, 6], [248, 73, 4]
  ];
  const LEAD_MAP = {};
  for (let i = 0; i < LEAD_EVENTS.length; i++) {
    LEAD_MAP[LEAD_EVENTS[i][0]] = LEAD_EVENTS[i];
  }

  const ARP_PAT_A = [0, 2, 4, -1, 3, 5, 4, 2, 1, 3, 5, -1, 4, 3, 2, 1];
  const ARP_PAT_B = [0, 2, 3, 5, 4, 2, 3, 5, 1, 3, 4, 5, 4, 3, 2, 1];
  const ARP_VEL = [0.92, 0.56, 0.72, 0.62, 0.85, 0.58, 0.78, 0.64, 0.88, 0.58, 0.76, 0.62, 0.82, 0.60, 0.70, 0.54];
  const BASS_PAT_A = [0, -1, -1, 0, -1, -1, 0, -1, 0, -1, -1, 0, -1, -1, 7, -1];
  const BASS_PAT_B = [0, -1, 12, 0, -1, 12, 0, -1, 0, -1, 12, 0, -1, 7, 12, -1];

  function playLead(midi, start, dur, vol, isB, prevMidi) {
    const freq = midiHz(midi);
    const oscSq = audioCtx.createOscillator();
    const oscTri = audioCtx.createOscillator();
    const gSq = audioCtx.createGain();
    const gTri = audioCtx.createGain();
    const flt = audioCtx.createBiquadFilter();
    const env = audioCtx.createGain();
    const send = audioCtx.createGain();

    oscSq.type = 'square';
    oscTri.type = 'triangle';
    oscSq.detune.value = -4;
    oscTri.detune.value = 5;
    gSq.gain.value = 0.44;
    gTri.gain.value = 0.56;

    if (prevMidi > 0 && prevMidi !== midi && Math.abs(midi - prevMidi) <= 9) {
      const scoop = freq * Math.pow(2, (prevMidi > midi ? 0.35 : -0.35) / 12);
      oscSq.frequency.setValueAtTime(scoop, start);
      oscSq.frequency.exponentialRampToValueAtTime(freq, start + 0.024);
      oscTri.frequency.setValueAtTime(scoop, start);
      oscTri.frequency.exponentialRampToValueAtTime(freq, start + 0.024);
    } else {
      oscSq.frequency.setValueAtTime(freq, start);
      oscTri.frequency.setValueAtTime(freq, start);
    }

    flt.type = 'lowpass';
    flt.Q.value = 1.1;
    flt.frequency.setValueAtTime(isB ? 2850 : 2300, start);
    flt.frequency.exponentialRampToValueAtTime(isB ? 1600 : 1220, start + Math.min(dur, 0.32));

    const atk = 0.016;
    const holdEnd = start + Math.max(atk + 0.02, dur * 0.85);
    const relEnd = holdEnd + Math.max(0.16, dur * 0.28);

    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(vol, start + atk);
    env.gain.linearRampToValueAtTime(vol * 0.78, holdEnd);
    env.gain.exponentialRampToValueAtTime(0.0001, relEnd);

    let lfo = null;
    if (dur >= 0.32) {
      lfo = audioCtx.createOscillator();
      const lfoG = audioCtx.createGain();
      lfo.type = 'sine';
      lfo.frequency.value = 5.2;
      lfoG.gain.setValueAtTime(0.0001, start);
      lfoG.gain.linearRampToValueAtTime(0.0001, start + 0.13);
      lfoG.gain.linearRampToValueAtTime(6.5, start + Math.min(dur, 0.44));
      lfo.connect(lfoG);
      lfoG.connect(oscSq.detune);
      lfoG.connect(oscTri.detune);
    }

    send.gain.value = 0.44;
    oscSq.connect(gSq);
    oscTri.connect(gTri);
    gSq.connect(flt);
    gTri.connect(flt);
    flt.connect(env);
    env.connect(mixBus);
    env.connect(send);
    send.connect(delaySend);

    oscSq.start(start);
    oscTri.start(start);
    if (lfo) lfo.start(start);
    oscSq.stop(relEnd + 0.02);
    oscTri.stop(relEnd + 0.02);
    if (lfo) lfo.stop(relEnd + 0.02);
  }

  function playShimmerArp(midi, start, dur, vol, panPos) {
    const freq = midiHz(midi);
    const oscTri = audioCtx.createOscillator();
    const oscBell = audioCtx.createOscillator();
    const oscSq = audioCtx.createOscillator();
    const gTri = audioCtx.createGain();
    const gBell = audioCtx.createGain();
    const gSq = audioCtx.createGain();
    const hp = audioCtx.createBiquadFilter();
    const lp = audioCtx.createBiquadFilter();
    const env = audioCtx.createGain();
    const pan = makePanner(audioCtx, panPos);
    const send = audioCtx.createGain();

    oscTri.type = 'triangle';
    oscTri.frequency.setValueAtTime(freq, start);
    gTri.gain.value = 0.62;

    oscBell.type = 'sine';
    oscBell.frequency.setValueAtTime(freq * 2, start);
    gBell.gain.value = 0.26;

    oscSq.type = 'square';
    oscSq.frequency.setValueAtTime(freq, start);
    oscSq.detune.value = 6;
    gSq.gain.value = 0.12;

    hp.type = 'highpass';
    hp.frequency.value = 380;
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(4600, start);
    lp.frequency.exponentialRampToValueAtTime(1950, start + dur);

    const relEnd = start + dur;
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(Math.max(0.0002, vol), start + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, relEnd);

    send.gain.value = 0.68;
    oscTri.connect(gTri);
    oscBell.connect(gBell);
    oscSq.connect(gSq);
    gTri.connect(hp);
    gBell.connect(hp);
    gSq.connect(hp);
    hp.connect(lp);
    lp.connect(env);
    env.connect(pan);
    pan.connect(mixBus);
    env.connect(send);
    send.connect(delaySend);

    oscTri.start(start);
    oscBell.start(start);
    oscSq.start(start);
    oscTri.stop(relEnd + 0.02);
    oscBell.stop(relEnd + 0.02);
    oscSq.stop(relEnd + 0.02);
  }

  function playPad(notes, start, dur, isB) {
    const flt = audioCtx.createBiquadFilter();
    const env = audioCtx.createGain();
    const send = audioCtx.createGain();

    flt.type = 'lowpass';
    flt.Q.value = 0.65;
    flt.frequency.setValueAtTime(isB ? 720 : 580, start);
    flt.frequency.exponentialRampToValueAtTime(isB ? 1280 : 1040, start + dur * 0.52);
    flt.frequency.exponentialRampToValueAtTime(isB ? 780 : 640, start + dur + 0.45);

    const peak = isB ? 0.048 : 0.038;
    const relEnd = start + dur + 0.50;
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(peak, start + 0.42);
    env.gain.linearRampToValueAtTime(peak * 0.88, start + dur);
    env.gain.exponentialRampToValueAtTime(0.0001, relEnd);

    send.gain.value = 0.18;
    flt.connect(env);
    env.connect(mixBus);
    env.connect(send);
    send.connect(delaySend);

    for (let i = 0; i < notes.length; i++) {
      const f = midiHz(notes[i]);
      const saw = audioCtx.createOscillator();
      const tri = audioCtx.createOscillator();
      const gs = audioCtx.createGain();
      const gt = audioCtx.createGain();
      saw.type = 'sawtooth';
      tri.type = 'triangle';
      saw.frequency.setValueAtTime(f, start);
      tri.frequency.setValueAtTime(f, start);
      saw.detune.value = -7 + (i % 2) * 2;
      tri.detune.value = 7 - (i % 2) * 2;
      gs.gain.value = 0.48;
      gt.gain.value = 0.52;
      saw.connect(gs);
      tri.connect(gt);
      gs.connect(flt);
      gt.connect(flt);
      saw.start(start);
      tri.start(start);
      saw.stop(relEnd + 0.02);
      tri.stop(relEnd + 0.02);
    }
  }

  function playBass(midi, start, dur, isRoot) {
    const freq = midiHz(midi);
    const tri = audioCtx.createOscillator();
    const flt = audioCtx.createBiquadFilter();
    const env = audioCtx.createGain();

    tri.type = 'triangle';
    tri.frequency.setValueAtTime(freq, start);
    flt.type = 'lowpass';
    flt.frequency.value = 500;
    flt.Q.value = 0.8;

    const vol = isRoot ? 0.25 : 0.17;
    const relEnd = start + dur;
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(vol, start + 0.010);
    env.gain.exponentialRampToValueAtTime(0.0001, relEnd);

    tri.connect(flt);
    flt.connect(env);
    env.connect(mixBus);
    tri.start(start);
    tri.stop(relEnd + 0.02);

    if (isRoot) {
      const sub = audioCtx.createOscillator();
      const subEnv = audioCtx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(midi >= 42 ? freq * 0.5 : freq, start);
      subEnv.gain.setValueAtTime(0.0001, start);
      subEnv.gain.linearRampToValueAtTime(0.11, start + 0.014);
      subEnv.gain.exponentialRampToValueAtTime(0.0001, relEnd);
      sub.connect(subEnv);
      subEnv.connect(mixBus);
      sub.start(start);
      sub.stop(relEnd + 0.02);
    }
  }

  function playPerc(kind, start, accent) {
    if (kind === 'kick') {
      const osc = audioCtx.createOscillator();
      const flt = audioCtx.createBiquadFilter();
      const env = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(106, start);
      osc.frequency.exponentialRampToValueAtTime(42, start + 0.11);
      flt.type = 'lowpass';
      flt.frequency.value = 220;
      const vol = accent ? 0.39 : 0.33;
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(vol, start + 0.005);
      env.gain.exponentialRampToValueAtTime(0.0001, start + 0.175);
      osc.connect(flt);
      flt.connect(env);
      env.connect(mixBus);
      osc.start(start);
      osc.stop(start + 0.19);
    } else if (kind === 'snare') {
      const src = audioCtx.createBufferSource();
      const flt = audioCtx.createBiquadFilter();
      const env = audioCtx.createGain();
      const send = audioCtx.createGain();
      src.buffer = noiseBuf;
      flt.type = 'bandpass';
      flt.frequency.value = accent ? 1650 : 2100;
      flt.Q.value = 1.1;
      const dur = accent ? 0.115 : 0.055;
      const vol = accent ? 0.095 : 0.045;
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(vol, start + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      send.gain.value = 0.22;
      src.connect(flt);
      flt.connect(env);
      env.connect(mixBus);
      env.connect(send);
      send.connect(delaySend);
      src.start(start);
      src.stop(start + dur + 0.015);

      const body = audioCtx.createOscillator();
      const bEnv = audioCtx.createGain();
      body.type = 'triangle';
      body.frequency.setValueAtTime(accent ? 205 : 240, start);
      body.frequency.exponentialRampToValueAtTime(135, start + 0.045);
      bEnv.gain.setValueAtTime(0.0001, start);
      bEnv.gain.linearRampToValueAtTime(accent ? 0.048 : 0.025, start + 0.003);
      bEnv.gain.exponentialRampToValueAtTime(0.0001, start + 0.058);
      body.connect(bEnv);
      bEnv.connect(mixBus);
      body.start(start);
      body.stop(start + 0.07);
    } else {
      const src = audioCtx.createBufferSource();
      const hp = audioCtx.createBiquadFilter();
      const lp = audioCtx.createBiquadFilter();
      const env = audioCtx.createGain();
      src.buffer = noiseBuf;
      hp.type = 'highpass';
      hp.frequency.value = 7800;
      lp.type = 'lowpass';
      lp.frequency.value = 11500;
      const vol = accent ? 0.028 : 0.015;
      const dur = accent ? 0.038 : 0.022;
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(vol, start + 0.003);
      env.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      src.connect(hp);
      hp.connect(lp);
      lp.connect(env);
      env.connect(mixBus);
      src.start(start);
      src.stop(start + dur + 0.015);
    }
  }

  function scheduleStep3(s, t) {
    if (!mixBus || !delaySend) return;
    const bar = Math.floor(s / 16);
    const inBar = s % 16;
    const isB = bar >= 8;
    const chord = CHORDS[bar];

    if (inBar === 0) playPad(chord.pad, t, STEP_DUR * 16, isB);

    const arpIdx = (isB ? ARP_PAT_B : ARP_PAT_A)[inBar];
    if (arpIdx >= 0) {
      let arpMidi = chord.arp[arpIdx];
      if (bar === 15 && inBar >= 12 && arpMidi === 74) arpMidi = 73;
      const arpVol = (isB ? 0.088 : 0.068) * ARP_VEL[inBar];
      const arpPan = ((inBar % 4) - 1.5) * 0.24;
      playShimmerArp(arpMidi, t, STEP_DUR * (isB ? 1.85 : 1.65), arpVol, arpPan);
    }

    const bassOff = (isB ? BASS_PAT_B : BASS_PAT_A)[inBar];
    if (bassOff >= 0) {
      const isRoot = bassOff === 0;
      playBass(chord.root + bassOff, t, STEP_DUR * (isRoot ? 2.15 : 1.15), isRoot);
    }

    const leadEv = LEAD_MAP[s];
    if (leadEv) {
      playLead(leadEv[1], t, leadEv[2] * STEP_DUR, isB ? 0.23 : 0.20, isB, lastLeadMidi);
      lastLeadMidi = leadEv[1];
    }

    if (isB) {
      if (inBar === 0 || inBar === 4 || inBar === 8 || inBar === 12) playPerc('kick', t, true);
      if (inBar === 4 || inBar === 12) playPerc('snare', t, true);
      if (bar === 15 && inBar === 15) playPerc('snare', t, false);
      if (inBar === 2 || inBar === 6 || inBar === 10 || inBar === 14) playPerc('hat', t, true);
      else if (inBar === 7 || inBar === 15) playPerc('hat', t, false);
    } else {
      if (inBar === 0 || inBar === 6 || inBar === 10) playPerc('kick', t, false);
      if (inBar === 4 || inBar === 12) playPerc('snare', t, true);
      if (bar === 7 && inBar === 15) playPerc('snare', t, false);
      if (inBar === 2 || inBar === 6 || inBar === 10 || inBar === 14) playPerc('hat', t, false);
    }
  }

  function runScheduler() {
    if (!soundOn || !audioCtx) return;
    if (activePipelineTrack !== currentTrack || !trackBus) {
      buildTrackPipeline(currentTrack);
    }
    const now = audioCtx.currentTime;
    const stepDur = TRACK_STEP_DUR[currentTrack];
    const loopSteps = TRACK_LOOP_STEPS[currentTrack];
    if (nextNoteTime < now - 0.25) nextNoteTime = now + 0.05;
    while (nextNoteTime < now + 0.12) {
      if (currentTrack === 0) scheduleStep1(stepIdx, nextNoteTime);
      else if (currentTrack === 1) scheduleStep2(stepIdx, nextNoteTime);
      else scheduleStep3(stepIdx, nextNoteTime);
      nextNoteTime += stepDur;
      stepIdx = (stepIdx + 1) % loopSteps;
    }
  }

  let unlockAttached = false;
  function detachUnlock() {
    if (!unlockAttached) return;
    unlockAttached = false;
    document.removeEventListener('pointerdown', handleFirstGesture, true);
    document.removeEventListener('mousedown', handleFirstGesture, true);
    document.removeEventListener('touchstart', handleFirstGesture, true);
    document.removeEventListener('keydown', handleFirstGesture, true);
    document.removeEventListener('click', handleFirstGesture, true);
  }

  function beginPlayback(ctx) {
    if (!ctx || ctx.state !== 'running' || !wantSound || userMuted) return false;
    soundOn = true;
    userMuted = false;
    detachUnlock();
    if (activePipelineTrack !== currentTrack || !trackBus) {
      buildTrackPipeline(currentTrack);
    }
    const now = ctx.currentTime;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setValueAtTime(Math.max(0.0001, masterGain.gain.value), now);
    masterGain.gain.linearRampToValueAtTime(TRACK_VOL[currentTrack], now + 0.08);
    nextNoteTime = now + 0.04;
    if (!stepTimer) {
      runScheduler();
      stepTimer = setInterval(runScheduler, 25);
    }
    updateSoundBtn();
    return true;
  }

  function startSound() {
    const gen = ++playGen;
    wantSound = true;
    userMuted = false;
    updateSoundBtn();
    const ctx = ensureAudio();
    if (!ctx) return Promise.resolve(false);
    if (!ctx._slopgapStateHooked) {
      ctx._slopgapStateHooked = true;
      ctx.addEventListener('statechange', () => {
        if (ctx.state === 'running' && wantSound && !userMuted && !soundOn) {
          beginPlayback(ctx);
        }
      });
    }
    if (ctx.state === 'running') {
      return Promise.resolve(beginPlayback(ctx));
    }
    // Call resume() synchronously inside the active user gesture (required by Safari/macOS & Chrome/Win)
    let resumePromise;
    try {
      resumePromise = ctx.resume();
    } catch {
      return Promise.resolve(false);
    }
    return Promise.resolve(resumePromise).then(() => {
      if (gen !== playGen || !wantSound || userMuted) return false;
      if (ctx.state === 'running') return beginPlayback(ctx);
      soundOn = false;
      updateSoundBtn();
      return false;
    }).catch(() => {
      if (gen === playGen) { soundOn = false; updateSoundBtn(); }
      return false;
    });
  }

  function stopSound() {
    const gen = ++playGen;
    wantSound = false;
    soundOn = false;
    userMuted = true;
    detachUnlock();
    if (stepTimer) { clearInterval(stepTimer); stepTimer = null; }
    if (audioCtx && masterGain) {
      const now = audioCtx.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setValueAtTime(Math.max(0.0001, masterGain.gain.value), now);
      masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.055);
      setTimeout(() => {
        if (gen === playGen && !soundOn && audioCtx && audioCtx.state === 'running') {
          audioCtx.suspend().catch(() => {});
        }
      }, 75);
    }
    updateSoundBtn();
  }

  function switchTrack(delta) {
    currentTrack = (currentTrack + delta + TRACK_COUNT) % TRACK_COUNT;
    stepIdx = 0;
    lastLeadMidi = 0;
    updateTrackLabel();
    if (stepTimer) { clearInterval(stepTimer); stepTimer = null; }
    if (audioCtx) buildTrackPipeline(currentTrack);
    startSound();
  }

  function handleFirstGesture(ev) {
    if (!wantSound || userMuted || soundOn) {
      detachUnlock();
      return;
    }
    const t = ev && ev.target;
    if (t && (
      (soundBtn && (t === soundBtn || soundBtn.contains(t))) ||
      (prevTrackBtn && (t === prevTrackBtn || prevTrackBtn.contains(t))) ||
      (nextTrackBtn && (t === nextTrackBtn || nextTrackBtn.contains(t)))
    )) return;
    // Resume synchronously without cancelling an already-pending resume via playGen churn
    const ctx = ensureAudio();
    if (!ctx) return;
    if (ctx.state === 'running') {
      beginPlayback(ctx);
      return;
    }
    try {
      ctx.resume().then(() => {
        if (wantSound && !userMuted && !soundOn && ctx.state === 'running') {
          beginPlayback(ctx);
        }
      }).catch(() => {});
    } catch {}
  }

  function attachUnlock() {
    if (unlockAttached) return;
    unlockAttached = true;
    document.addEventListener('pointerdown', handleFirstGesture, true);
    document.addEventListener('mousedown', handleFirstGesture, true);
    document.addEventListener('touchstart', handleFirstGesture, true);
    document.addEventListener('keydown', handleFirstGesture, true);
    document.addEventListener('click', handleFirstGesture, true);
  }

  updateTrackLabel();
  updateSoundBtn();
  if (prevTrackBtn) {
    prevTrackBtn.addEventListener('click', () => switchTrack(-1));
  }
  if (nextTrackBtn) {
    nextTrackBtn.addEventListener('click', () => switchTrack(1));
  }
  if (soundBtn) {
    soundBtn.addEventListener('click', () => {
      // Only mute if audio is ACTUALLY playing; if browser autoplay held it suspended, first click starts it immediately
      if (soundOn && audioCtx && audioCtx.state === 'running') stopSound();
      else startSound();
    });
  }
  // Attach gesture unlock immediately (zero delay) AND attempt immediate autoplay on load
  attachUnlock();
  startSound();

  // --- API Helpers ---
  async function apiGet(url) {
    const res = await fetch(url, { headers: { 'X-Slopgap-Token': TOKEN } });
    return res.json();
  }
  async function apiPost(url, payload = {}) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Slopgap-Token': TOKEN },
      body: JSON.stringify(payload),
    });
    return res.json();
  }

  // --- 4-Page Numbered Stepper ---
  let currentPage = START_PAGE;
  const stepBtns = [1, 2, 3, 4].map((n) => document.getElementById('stepBtn' + n));
  const pageEls = [1, 2, 3, 4].map((n) => document.getElementById('page' + n));
  const btnBack = document.getElementById('btnBack');
  const btnNext = document.getElementById('btnNext');
  const pagerMeta = document.getElementById('pagerMeta');

  function fitWindowToContent() {
    try {
      const chromeH = Math.max(36, (window.outerHeight || 0) - (window.innerHeight || 0));
      const chromeW = Math.max(16, (window.outerWidth || 0) - (window.innerWidth || 0));
      const contentH = Math.ceil(document.documentElement.scrollHeight || document.body.scrollHeight || 0);
      if (!contentH) return;
      const targetW = Math.min(780, (window.screen?.availWidth || 1280) - 32);
      const targetH = Math.min(contentH + chromeH + 8, (window.screen?.availHeight || 900) - 32);
      if (targetH > (window.outerHeight || 0) || Math.abs((window.outerHeight || 0) - targetH) > 24) {
        window.resizeTo(Math.max(targetW, 740 + chromeW), targetH);
      }
    } catch { /* ignore in browsers that block resizeTo */ }
  }

  function showPage(n) {
    currentPage = Math.max(1, Math.min(4, Number(n) || 1));
    for (let i = 0; i < 4; i++) {
      const pNum = i + 1;
      pageEls[i].classList.toggle('active', pNum === currentPage);
      stepBtns[i].classList.toggle('active', pNum === currentPage);
      stepBtns[i].classList.toggle('done', pNum < currentPage);
    }
    btnBack.disabled = currentPage === 1;
    btnNext.style.display = currentPage === 4 ? 'none' : 'inline-block';
    btnNext.textContent = 'Next: Page ' + (currentPage + 1) + ' \u2192';
    pagerMeta.textContent = 'PAGE ' + currentPage + ' / 4 \u00B7 OPTIK MEDIA AND DESIGN';
    window.scrollTo(0, 0);
    requestAnimationFrame(fitWindowToContent);
  }

  stepBtns.forEach((btn) => {
    btn.addEventListener('click', () => showPage(Number(btn.getAttribute('data-page'))));
  });
  btnBack.addEventListener('click', () => showPage(currentPage - 1));
  btnNext.addEventListener('click', () => showPage(currentPage + 1));
  showPage(START_PAGE);

  // --- Render State ---
  function renderState(st) {
    document.getElementById('nodePill').textContent = 'NODE ' + st.nodeVersion + ' READY';
    const card = document.getElementById('targetsCard');
    card.replaceChildren();
    const anyDet = st.targets.some((t) => t.detected);
    for (const t of st.targets) {
      const row = document.createElement('div');
      row.className = 'check-row';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = 'cb_' + t.id;
      cb.value = t.id;
      cb.checked = anyDet ? t.detected : true;
      const lbl = document.createElement('label');
      lbl.htmlFor = cb.id;
      const left = document.createElement('span');
      left.className = 'target-info';
      const strong = document.createElement('strong');
      strong.textContent = t.label;
      const hint = document.createElement('span');
      hint.className = 'path-hint mono';
      hint.textContent = t.destDisplay;
      left.appendChild(strong);
      left.appendChild(hint);
      const tag = document.createElement('span');
      tag.className = 'tag mono ' + (t.installed ? 'inst' : t.detected ? 'det' : '');
      tag.textContent = t.installed ? 'INSTALLED' : t.detected ? 'DETECTED' : 'not detected';
      lbl.appendChild(left);
      lbl.appendChild(tag);
      row.appendChild(cb);
      row.appendChild(lbl);
      card.appendChild(row);
    }
    const anyInstalled = st.targets.some((t) => t.installed);
    const btnInst = document.getElementById('btnInstall');
    if (btnInst) {
      btnInst.textContent = anyInstalled ? 'Reinstall / Update /slopgap' : 'Install / Update /slopgap';
    }
    const rad = document.querySelector('input[name="preset"][value="' + st.preset + '"]');
    if (rad) rad.checked = true;
    const spendRad = document.querySelector('input[name="jevSpendLevel"][value="' + (st.jevSpendLevel || 'high') + '"]');
    if (spendRad) spendRad.checked = true;
    document.getElementById('keyCurrent').textContent = st.keyPresent
      ? 'Existing TypeSafe JEV key detected: ' + st.keySource
      : 'No TypeSafe JEV key saved yet. Paste your key below (or use --dry-run offline).';
    if (st.platform === 'darwin') {
      document.getElementById('macKeychainWrap').style.display = 'block';
    }
    requestAnimationFrame(fitWindowToContent);
  }

  async function refresh() {
    const st = await apiGet('/api/state');
    if (st && st.ok) renderState(st.state);
  }

  // --- Custom Install Folder Controls ---
  const cbCustomDir = document.getElementById('cbCustomDir');
  const customDirInput = document.getElementById('customDirInput');
  const btnBrowseDir = document.getElementById('btnBrowseDir');
  const btnClearDir = document.getElementById('btnClearDir');
  const customDirPreview = document.getElementById('customDirPreview');

  function formatCustomPreview(raw) {
    const s = String(raw || '').trim();
    if (!s) return 'Auto-detects CLAUDE_CONFIG_DIR when set. Custom paths always install into a dedicated /slopgap subfolder.';
    const clean = s.replace(/[\\/]+$/, '');
    const sep = clean.includes('\\\\') && !clean.includes('/') ? '\\\\' : '/';
    const parts = clean.split(/[\\/]/).filter(Boolean);
    const tail = (parts[parts.length - 1] || '').toLowerCase();
    let dest;
    if (tail === 'slopgap') dest = clean;
    else if (tail === 'skills') dest = clean + sep + 'slopgap';
    else if (tail === '.claude' || tail === '.codex') dest = clean + sep + 'skills' + sep + 'slopgap';
    else if (tail === '.gemini') dest = clean + sep + 'config' + sep + 'skills' + sep + 'slopgap';
    else dest = clean + sep + 'slopgap';
    return 'Will install into: ' + dest;
  }

  function syncCustomDirUi() {
    const val = customDirInput ? customDirInput.value.trim() : '';
    if (btnClearDir) btnClearDir.style.display = val ? 'inline-block' : 'none';
    if (customDirPreview) customDirPreview.textContent = formatCustomPreview(val);
  }

  if (customDirInput) {
    customDirInput.addEventListener('input', () => {
      const val = customDirInput.value.trim();
      if (cbCustomDir) cbCustomDir.checked = Boolean(val);
      syncCustomDirUi();
    });
  }
  if (btnClearDir) {
    btnClearDir.addEventListener('click', () => {
      if (customDirInput) customDirInput.value = '';
      if (cbCustomDir) cbCustomDir.checked = false;
      syncCustomDirUi();
    });
  }
  if (btnBrowseDir) {
    btnBrowseDir.addEventListener('click', async () => {
      btnBrowseDir.disabled = true;
      btnBrowseDir.textContent = 'Opening...';
      try {
        const res = await apiPost('/api/browse-folder', {});
        if (res.ok && res.path) {
          if (customDirInput) customDirInput.value = res.path;
          if (cbCustomDir) cbCustomDir.checked = true;
          syncCustomDirUi();
        } else if (!res.ok && res.error && customDirPreview) {
          customDirPreview.textContent = res.error;
        }
      } catch {
        if (customDirPreview) customDirPreview.textContent = 'Folder picker unavailable — type or paste a folder path directly.';
      } finally {
        btnBrowseDir.disabled = false;
        btnBrowseDir.textContent = 'Browse\u2026';
      }
    });
  }

  // --- Install / Uninstall ---
  document.getElementById('btnInstall').addEventListener('click', async () => {
    const selected = [...document.querySelectorAll('#targetsCard input[type="checkbox"]:checked')].map((x) => x.value);
    const customDir = (cbCustomDir && cbCustomDir.checked && customDirInput) ? customDirInput.value.trim() : '';
    const preset = document.querySelector('input[name="preset"]:checked')?.value || 'balanced';
    const jevSpendLevel = document.querySelector('input[name="jevSpendLevel"]:checked')?.value || 'high';
    const stEl = document.getElementById('installStatus');
    const logEl = document.getElementById('installLog');
    if (!selected.length && !customDir) {
      stEl.className = 'status-line mono err';
      stEl.textContent = 'Select an AI agent app or enter a custom install folder in Step 1.';
      return;
    }
    stEl.className = 'status-line mono';
    stEl.textContent = 'Installing /slopgap...';
    const res = await apiPost('/api/install', { harnesses: selected, customDir, preset, jevSpendLevel });
    if (res.ok) {
      stEl.className = 'status-line mono ok';
      stEl.textContent = jevSpendLevel === 'off'
        ? '\u25CF INSTALLED (JEV OFF \u2014 zero outbound API calls)! Ready to run /slopgap offline.'
        : '\u25CF INSTALLED! Click Next: Page 2 to connect your TypeSafe JEV key.';
      logEl.textContent = (res.lines || []).join('\\n');
      if (res.state) renderState(res.state);
    } else {
      stEl.className = 'status-line mono err';
      stEl.textContent = 'Install failed: ' + (res.error || 'unknown error');
    }
  });

  document.getElementById('btnUninstall').addEventListener('click', async () => {
    const selected = [...document.querySelectorAll('#targetsCard input[type="checkbox"]:checked')].map((x) => x.value);
    const customDir = (cbCustomDir && cbCustomDir.checked && customDirInput) ? customDirInput.value.trim() : '';
    if (!selected.length && !customDir) return;
    const labels = [...selected, ...(customDir ? ['custom: ' + customDir] : [])];
    if (!window.confirm('Remove ONLY the /slopgap skill folder for: ' + labels.join(', ') + '? (Your ~/.slopgap/ settings stay untouched.)')) return;
    const stEl = document.getElementById('installStatus');
    const logEl = document.getElementById('installLog');
    const res = await apiPost('/api/uninstall', { harnesses: selected, customDir });
    stEl.className = 'status-line mono ' + (res.ok ? 'ok' : 'err');
    stEl.textContent = res.ok ? 'Selected /slopgap skill folders removed.' : ('Uninstall failed: ' + res.error);
    logEl.textContent = (res.lines || []).join('\\n');
    if (res.state) renderState(res.state);
  });

  // --- Key Save & Live Test ---
  const keyInput = document.getElementById('keyInput');
  document.getElementById('btnToggleKey').addEventListener('click', () => {
    const show = keyInput.type === 'password';
    keyInput.type = show ? 'text' : 'password';
    document.getElementById('btnToggleKey').textContent = show ? 'Hide' : 'Show';
  });

  async function showKeyResult(res) {
    const stEl = document.getElementById('keyStatus');
    const logEl = document.getElementById('keyLog');
    if (res.ok && res.account?.connected) {
      stEl.className = 'status-line mono ok';
      stEl.textContent = '\u25CF CONNECTED (' + res.account.latencyMs + 'ms) - Ready for /slopgap!';
    } else if (res.ok) {
      stEl.className = 'status-line mono err';
      stEl.textContent = '\u25CF ' + (res.account?.status || 'NOT CONNECTED');
    } else {
      stEl.className = 'status-line mono err';
      stEl.textContent = 'ERROR: ' + (res.error || 'Failed');
    }
    const lines = [];
    if (res.storedIn) lines.push('Saved locally: ' + res.storedIn);
    if (res.account) {
      lines.push('Status: ' + res.account.status + ' | Endpoint: ' + res.account.endpoint);
      lines.push('Active Model: ' + res.account.activeModel + ' | Key Source: ' + res.account.keySource);
      if (res.account.message) lines.push('Details: ' + res.account.message);
    }
    logEl.textContent = lines.join('\\n');
    if (res.state) renderState(res.state);
  }

  document.getElementById('btnSaveKey').addEventListener('click', async () => {
    const rawKey = keyInput.value.trim();
    const useMacKeychain = Boolean(document.getElementById('chkKeychain')?.checked);
    document.getElementById('keyStatus').className = 'status-line mono';
    document.getElementById('keyStatus').textContent = 'Saving locally & testing live connection to api.typesafe.ai...';
    const res = await apiPost('/api/save-key', { apiKey: rawKey, useMacKeychain });
    if (res.ok) keyInput.value = '';
    await showKeyResult(res);
  });

  document.getElementById('btnTestKey').addEventListener('click', async () => {
    document.getElementById('keyStatus').className = 'status-line mono';
    document.getElementById('keyStatus').textContent = 'Testing live connection to api.typesafe.ai...';
    const res = await apiPost('/api/test-key', {});
    await showKeyResult(res);
  });

  // Route allow-listed external links (TypeSafe console / privacy policy) to the user's main default browser
  // so existing browser logins/passwords work even when the wizard runs in its isolated app window.
  document.querySelectorAll('a[href^="https://"]').forEach((a) => {
    a.addEventListener('click', (ev) => {
      const href = a.getAttribute('href') || '';
      if (!href) return;
      ev.preventDefault();
      apiPost('/api/open-external', { url: href }).catch(() => {
        window.open(href, '_blank', 'noopener,noreferrer');
      });
    });
  });

  // --- Copy Paste Block ---
  document.getElementById('btnCopyPaste').addEventListener('click', async () => {
    const txt = '/slopgap status';
    const conf = document.getElementById('copyConfirm');
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(txt);
      } else {
        const ta = document.createElement('textarea');
        ta.value = txt;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      conf.textContent = 'Copied "/slopgap status" to clipboard!';
      setTimeout(() => { conf.textContent = ''; }, 2500);
    } catch {
      conf.textContent = 'Select the box above and press Ctrl+C / Cmd+C.';
    }
  });

  document.getElementById('btnClose').addEventListener('click', async () => {
    stopSound();
    try { await apiPost('/api/shutdown', {}); } catch {}
    const wrap = document.createElement('div');
    wrap.style.cssText = 'padding:40px;font-family:monospace;color:#DA704C;text-align:center;';
    const h2 = document.createElement('h2');
    h2.textContent = '\u25CF Slopgap Setup Closed';
    const p = document.createElement('p');
    p.style.cssText = 'color:#9BA3B0;margin-top:10px;';
    p.textContent = 'Local setup server stopped cleanly. You can close this window and type /slopgap in your AI agent app.';
    wrap.appendChild(h2);
    wrap.appendChild(p);
    document.body.replaceChildren(wrap);
    try { window.close(); } catch {}
  });

  refresh();
})();
</script>
</body>
</html>`;
}

export function createWizardServer({ initialTab = 'install', idleTimeoutMs = IDLE_TIMEOUT_MS, onShutdown = null } = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  let boundPort = 0;
  let idleTimer = null;

  const bumpIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (idleTimeoutMs > 0) {
      idleTimer = setTimeout(() => {
        server.close(() => { if (onShutdown) onShutdown('idle_timeout'); });
      }, idleTimeoutMs);
      idleTimer.unref?.();
    }
  };

  const setSecurityHeaders = (res, contentType) => {
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:;");
  };

  const sendJson = (res, status, obj) => {
    setSecurityHeaders(res, 'application/json; charset=utf-8');
    res.statusCode = status;
    res.end(JSON.stringify(obj));
  };

  const server = http.createServer(async (req, res) => {
    bumpIdle();
    const expectedHost = `127.0.0.1:${boundPort}`;
    const expectedOrigin = `http://${expectedHost}`;
    const hostHeader = String(req.headers.host || '').toLowerCase();

    if (hostHeader !== expectedHost) {
      sendJson(res, 403, { ok: false, error: 'Forbidden host header' });
      return;
    }

    const reqUrl = new URL(req.url || '/', expectedOrigin);
    const pathname = reqUrl.pathname;

    if (req.method === 'GET' && pathname === '/') {
      const qTok = reqUrl.searchParams.get('token') || '';
      if (!safeTokenEqual(qTok, token)) {
        sendJson(res, 403, { ok: false, error: 'Invalid or missing session token' });
        return;
      }
      const tab = reqUrl.searchParams.get('tab') || initialTab;
      setSecurityHeaders(res, 'text/html; charset=utf-8');
      res.statusCode = 200;
      res.end(buildHtmlPage({ token, initialTab: tab }));
      return;
    }

    const hdrTok = String(req.headers['x-slopgap-token'] || '');
    if (!safeTokenEqual(hdrTok, token)) {
      sendJson(res, 403, { ok: false, error: 'Invalid or missing X-Slopgap-Token' });
      return;
    }
    if (req.method === 'POST') {
      const origin = String(req.headers.origin || '');
      if (origin !== expectedOrigin) {
        sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
        return;
      }
    }

    try {
      if (req.method === 'GET' && pathname === '/api/state') {
        sendJson(res, 200, { ok: true, state: buildStateSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/browse-folder') {
        const picked = await pickFolderNative();
        if (picked.ok && picked.path) {
          let resolved = '';
          try { resolved = resolveCustomSkillDir(picked.path); } catch { /* ignore */ }
          sendJson(res, 200, { ok: true, path: picked.path, resolved });
        } else if (picked.ok && picked.canceled) {
          sendJson(res, 200, { ok: true, canceled: true });
        } else {
          sendJson(res, 200, { ok: false, error: picked.error || 'Folder picker unavailable.' });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/install') {
        const body = await readJsonBody(req);
        const wanted = Array.isArray(body.harnesses) ? body.harnesses.map((x) => String(x).toLowerCase()) : [];
        const targets = getHarnessTargets().filter((t) => wanted.includes(t.id));
        const customRaw = String(body.customDir || '').trim();
        if (customRaw) {
          const customDest = resolveCustomSkillDir(customRaw);
          if (!targets.some((t) => t.destDir.toLowerCase() === customDest.toLowerCase())) {
            targets.push({ id: 'custom', label: 'Custom Folder', detectPath: path.dirname(customDest), destDir: customDest });
          }
        }
        if (!targets.length) {
          sendJson(res, 400, { ok: false, error: 'Select an AI agent app or specify a custom install folder.' });
          return;
        }
        const lines = [];
        for (const t of targets) {
          copyDirRecursive(SOURCE_SKILL_DIR, t.destDir);
          lines.push(`INSTALLED  ${t.label} -> ${t.destDir.replace(os.homedir(), '~')}`);
        }
        const curCfg = loadConfig();
        const preset = ['balanced', 'strict', 'relaxed'].includes(body.preset) ? body.preset : curCfg.preset;
        if (preset !== curCfg.preset) {
          applyConfigChange('preset', preset);
          lines.push(`PRESET SET -> ${preset} (~/.slopgap/config.json)`);
        } else {
          lines.push(`PRESET KEPT -> ${curCfg.preset} (existing threshold overrides preserved)`);
        }
        const reqSpend = body.jevSpendLevel !== undefined ? parseJevSpendLevel(body.jevSpendLevel) : null;
        const curSpend = normalizeJevSpendLevel(curCfg.jev_spend_level);
        if (reqSpend && reqSpend !== curSpend) {
          const spendRes = applyConfigChange('jev_spend_level', reqSpend);
          lines.push(`JEV SPEND SETTING -> ${spendRes.summary}`);
        } else {
          const est = estimateJevSpendUsd(curCfg);
          lines.push(`JEV SPEND SETTING KEPT -> ${est.label} (${est.checks} checks · est. ${est.perTurnLabel})`);
        }
        sendJson(res, 200, { ok: true, lines, state: buildStateSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/uninstall') {
        const body = await readJsonBody(req);
        const wanted = Array.isArray(body.harnesses) ? body.harnesses.map((x) => String(x).toLowerCase()) : [];
        const targets = getHarnessTargets().filter((t) => wanted.includes(t.id));
        const customRaw = String(body.customDir || '').trim();
        if (customRaw) {
          const customDest = resolveCustomSkillDir(customRaw);
          if (!targets.some((t) => t.destDir.toLowerCase() === customDest.toLowerCase())) {
            targets.push({ id: 'custom', label: 'Custom Folder', detectPath: path.dirname(customDest), destDir: customDest });
          }
        }
        const lines = [];
        for (const t of targets) {
          if (fs.existsSync(t.destDir)) {
            assertSafeUninstallTarget(t.destDir);
            fs.rmSync(t.destDir, { recursive: true, force: true });
            lines.push(`REMOVED  ${t.destDir.replace(os.homedir(), '~')}`);
          }
        }
        if (!lines.length) lines.push('No matching installed /slopgap folders found.');
        sendJson(res, 200, { ok: true, lines, state: buildStateSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/save-key') {
        const body = await readJsonBody(req);
        const rawKey = String(body.apiKey || '').trim();
        if (!rawKey) {
          sendJson(res, 400, { ok: false, error: 'Paste your TypeSafe JEV API key first.' });
          return;
        }
        const saved = saveApiKeyLocally(rawKey, { useMacKeychain: Boolean(body.useMacKeychain) });
        const typesafeCheckCfg = { ...loadConfig(), provider: 'typesafe', endpoint: DEFAULT_TYPESAFE_ENDPOINT };
        const account = await checkAccountStatus({ config: typesafeCheckCfg });
        sendJson(res, 200, { ok: true, storedIn: saved.storedIn, account, state: buildStateSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/test-key') {
        const typesafeCheckCfg = { ...loadConfig(), provider: 'typesafe', endpoint: DEFAULT_TYPESAFE_ENDPOINT };
        const account = await checkAccountStatus({ config: typesafeCheckCfg });
        sendJson(res, 200, { ok: true, account, state: buildStateSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/open-external') {
        const body = await readJsonBody(req);
        const targetUrl = String(body.url || '').trim();
        if (!ALLOWED_EXTERNAL_URLS.has(targetUrl)) {
          sendJson(res, 400, { ok: false, error: 'URL not in external allowlist' });
          return;
        }
        openDefaultBrowser(targetUrl);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/shutdown') {
        sendJson(res, 200, { ok: true });
        setTimeout(() => {
          server.close(() => { if (onShutdown) onShutdown('user_closed'); });
        }, 120);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e.message || 'Request failed' });
    }
  });

  return {
    token,
    start() {
      return new Promise((resolve, reject) => {
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          boundPort = addr.port;
          bumpIdle();
          resolve({
            port: boundPort,
            origin: `http://127.0.0.1:${boundPort}`,
            url: `http://127.0.0.1:${boundPort}/?token=${token}`,
          });
        });
      });
    },
    close() {
      if (idleTimer) clearTimeout(idleTimer);
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function findChromiumBinary() {
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    const candidates = [
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      path.join(local, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    ];
    return candidates.find((p) => p && fs.existsSync(p)) || '';
  }
  if (process.platform === 'darwin') {
    const homeApps = path.join(os.homedir(), 'Applications');
    const candidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      path.join(homeApps, 'Google Chrome.app/Contents/MacOS/Google Chrome'),
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      path.join(homeApps, 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'),
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      path.join(homeApps, 'Brave Browser.app/Contents/MacOS/Brave Browser'),
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      path.join(homeApps, 'Chromium.app/Contents/MacOS/Chromium'),
    ];
    return candidates.find((p) => fs.existsSync(p)) || '';
  }
  return '';
}

function spawnDetachedSafe(bin, args, opts = {}, onAsyncError = null) {
  const child = spawn(bin, args, opts);
  child.on('error', (err) => {
    if (typeof onAsyncError === 'function') onAsyncError(err);
  });
  child.unref();
  return child;
}

function openDefaultBrowser(url) {
  if (process.platform === 'darwin') {
    spawnDetachedSafe('open', [url], { detached: true, stdio: 'ignore' });
    return { mode: 'default_browser', binary: 'open' };
  }
  if (process.platform === 'win32') {
    spawnDetachedSafe('explorer.exe', [url], { detached: true, stdio: 'ignore', windowsHide: true });
    return { mode: 'default_browser', binary: 'explorer.exe' };
  }
  spawnDetachedSafe('xdg-open', [url], { detached: true, stdio: 'ignore' });
  return { mode: 'default_browser', binary: 'xdg-open' };
}

function openSmallWindow(url) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/\?token=[a-f0-9]{64}$/.test(url)) {
    throw new Error('Refusing to open non-loopback wizard URL.');
  }
  const chromium = findChromiumBinary();
  if (chromium) {
    try {
      // Dedicated wizard profile ensures a fresh Chromium process honors --autoplay-policy=no-user-gesture-required
      // and --window-size even when the user's main Chrome/Edge browser is already open.
      const profileDir = path.join(getSlopgapHome(), 'wizard_profile');
      try { fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 }); } catch { /* best-effort */ }
      spawnDetachedSafe(
        chromium,
        [
          `--user-data-dir=${profileDir}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-features=Translate',
          '--autoplay-policy=no-user-gesture-required',
          `--app=${url}`,
          '--window-size=780,860',
          '--new-window',
        ],
        { detached: true, stdio: 'ignore' },
        () => {
          try { openDefaultBrowser(url); } catch { /* URL already printed in terminal */ }
        }
      );
      return { mode: 'app_window', binary: path.basename(chromium) };
    } catch { /* fall back to default browser */ }
  }
  return openDefaultBrowser(url);
}

export async function runWizardCli(argv = process.argv.slice(2)) {
  const noOpen = argv.includes('--no-open');
  const selfCheck = argv.includes('--self-check');
  const tabArg = argv.includes('--key') || argv.includes('--tab=key') ? 'key' : 'install';

  const wizard = createWizardServer({
    initialTab: tabArg,
    onShutdown: (reason) => {
      console.log(`Slopgap Web Setup Wizard stopped (${reason}).`);
      process.exit(0);
    },
  });

  const info = await wizard.start();
  if (selfCheck) {
    console.log(`SLOPGAP_WIZARD_SELF_CHECK_OK port=${info.port}`);
    await wizard.close();
    return { wizard, info };
  }
  console.log('');
  console.log('● SLOPGAP // LOCALHOST SETUP WIZARD RUNNING');
  console.log('  Bound strictly to 127.0.0.1 (unreachable from network; auto-closes on Finish or after 15m idle).');
  if (!noOpen) {
    const opened = openSmallWindow(info.url);
    console.log(`  Opened in ${opened.mode} (${opened.binary}).`);
  }
  console.log(`  If the window did not appear, open: ${info.url}`);
  console.log('  Press Ctrl+C anytime to stop.');

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, async () => {
      await wizard.close();
      process.exit(0);
    });
  }
  return { wizard, info };
}

const normMainPath = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const isMain = process.argv[1] && normMainPath(process.argv[1]) === normMainPath(fileURLToPath(import.meta.url));
if (isMain) {
  await runWizardCli(process.argv.slice(2));
}
