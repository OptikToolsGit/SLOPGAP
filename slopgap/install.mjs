#!/usr/bin/env node
// install.mjs - Friendly zero-dependency CLI installer & uninstaller for /slopgap.
// Works on Windows, macOS, and Linux for Claude Code Desktop.
// Never touches unrelated files, never sends telemetry, and never echoes your API key.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_SKILL_DIR = path.join(SCRIPT_DIR, 'skill');

// Load Slopgap helpers directly from the bundled skill folder (zero external deps)
const { applyConfigChange, createTheme, estimateJevSpendUsd, isSelfHostedProvider, loadConfig, normalizeJevSpendLevel } = await import(new URL('./skill/scripts/slopgap_config.mjs', import.meta.url));
const { getApiKeyStatus } = await import(new URL('./skill/scripts/slopgap_client.mjs', import.meta.url));
const { resolveCustomSkillDir } = await import(new URL('./skill/scripts/slopgap_wizard.mjs', import.meta.url));

function parseFlags(argv) {
  const opts = {
    uninstall: false,
    dryRun: false,
    yes: false,
    skipJev: false,
    harnesses: null,
    projectDir: '',
    destDir: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--uninstall') opts.uninstall = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--yes' || a === '-y') opts.yes = true;
    else if (a === '--skip-jev') opts.skipJev = true;
    else if (a === '--harnesses') opts.harnesses = String(argv[++i] || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    else if (a === '--project') opts.projectDir = path.resolve(argv[++i] || process.cwd());
    else if (a === '--dest' || a === '--dir') opts.destDir = String(argv[++i] || '').trim();
  }
  return opts;
}

function getHarnessTargets(projectDir = '', customDest = '') {
  if (customDest) {
    const resolved = resolveCustomSkillDir(customDest);
    return [
      { id: 'custom', label: 'Custom Install Folder', detectPath: path.dirname(resolved), destDir: resolved },
    ];
  }
  const home = os.homedir();
  if (projectDir) {
    return [
      { id: 'claude', label: 'Claude Code Desktop (Project)', detectPath: path.join(projectDir, '.claude'), destDir: path.join(projectDir, '.claude', 'skills', 'slopgap') },
    ];
  }
  const envClaude = String(process.env.CLAUDE_CONFIG_DIR || '').trim();
  const claudeBase = envClaude ? path.resolve(envClaude.replace(/^~(?=$|[\\/])/, home)) : path.join(home, '.claude');
  return [
    {
      id: 'claude',
      label: envClaude ? 'Claude Code Desktop (CLAUDE_CONFIG_DIR)' : 'Claude Code Desktop (Global)',
      detectPath: claudeBase,
      destDir: path.join(claudeBase, 'skills', 'slopgap'),
    },
  ];
}

function assertSafeUninstallTarget(destDir, sourceRoots = []) {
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

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc')) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

function ask(rl, prompt, { hidden = false } = {}) {
  return new Promise((resolve) => {
    if (!hidden || !process.stdin.isTTY) {
      rl.question(prompt, (ans) => resolve(ans));
      return;
    }
    const orig = rl._writeToOutput;
    rl._writeToOutput = (str) => {
      if (str.includes('\n') || str.includes('\r') || str === prompt) rl.output.write(str);
      else rl.output.write('*');
    };
    rl.question(prompt, (ans) => {
      rl._writeToOutput = orig;
      rl.output.write('\n');
      resolve(ans);
    });
  });
}

async function main() {
  const opts = parseFlags(process.argv.slice(2));
  const th = createTheme(loadConfig());

  if (!fs.existsSync(path.join(SOURCE_SKILL_DIR, 'SKILL.md'))) {
    console.error('ERROR: Could not find bundled skill/SKILL.md next to install.mjs.');
    process.exit(1);
  }

  console.log('');
  console.log(th.orangeBold('● SLOPGAP // SKILL INSTALLER'));
  console.log(th.muted('  Live Watcher for Claude Code Desktop'));
  console.log(th.rule(70));
  console.log(th.soft('  Privacy: Zero tracking, zero telemetry, zero npm dependencies.'));
  console.log(th.muted('  Outbound network calls go ONLY to api.typesafe.ai by default (opt-in self-hosted in /slopgap settings).'));
  console.log(th.rule(70));

  const targets = getHarnessTargets(opts.projectDir, opts.destDir);
  const detected = targets.filter((t) => fs.existsSync(t.detectPath));

  if (opts.uninstall) {
    const toRemove = opts.harnesses
      ? targets.filter((t) => opts.harnesses.includes(t.id))
      : targets.filter((t) => fs.existsSync(t.destDir));
    if (!toRemove.length) {
      console.log('  No installed /slopgap skill folders found to remove.');
      return;
    }
    console.log('  Will remove /slopgap skill folder(s):');
    for (const t of toRemove) console.log(`    - ${t.label}: ${t.destDir}`);
    if (opts.dryRun) {
      console.log(th.orange('  [DRY RUN] No files modified.'));
      return;
    }
    const rl = !opts.yes && process.stdin.isTTY ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
    try {
      if (rl) {
        const ok = (await ask(rl, '  Proceed with removing ONLY these slopgap skill folders? (y/N): ')).trim().toLowerCase();
        if (ok !== 'y' && ok !== 'yes') { console.log('  Canceled.'); return; }
      }
      for (const t of toRemove) {
        if (fs.existsSync(t.destDir)) {
          assertSafeUninstallTarget(t.destDir, [SCRIPT_DIR, SOURCE_SKILL_DIR]);
          fs.rmSync(t.destDir, { recursive: true, force: true });
          console.log(`  ${th.orange('Removed')} ${t.destDir}`);
        }
      }
      console.log(th.muted('  Note: ~/.slopgap/ config and spend logs were kept intact (remove manually if desired).'));
    } finally {
      rl?.close();
    }
    return;
  }

  console.log(th.soft('  Reinstalling or updating? Re-running this installer refreshes skill files'));
  console.log(th.muted('  safely while keeping ~/.slopgap/ settings, API key, and spend logs intact.'));
  console.log(th.rule(70));
  console.log(th.white('  [ STEP 1 OF 3 ] SELECT AI AGENT APPS'));
  targets.forEach((t, idx) => {
    const installed = fs.existsSync(path.join(t.destDir, 'SKILL.md'));
    const status = installed ? th.orangeBold('INSTALLED (will update)') : (fs.existsSync(t.detectPath) ? th.orange('DETECTED') : th.dim('not detected'));
    console.log(`    [${idx + 1}] ${t.label.padEnd(24)} (${status}) -> ${th.muted(t.destDir)}`);
  });

  let selected = [];
  const rl = !opts.yes && process.stdin.isTTY ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    if (opts.harnesses) {
      selected = targets.filter((t) => opts.harnesses.includes(t.id));
    } else if (opts.yes || !rl) {
      selected = detected.length ? detected : targets;
    } else {
      const allIdx = targets.map((_, i) => i + 1).join(',');
      const defLabel = detected.length ? detected.map((d) => targets.indexOf(d) + 1).join(',') : allIdx;
      const ans = (await ask(rl, `\n  Install into which app(s)? Enter number (e.g. ${allIdx}) or press Enter for [${defLabel}]: `)).trim();
      const picks = (ans || defLabel).split(/[,\s]+/).map((x) => Number(x) - 1).filter((i) => i >= 0 && i < targets.length);
      selected = [...new Set(picks)].map((i) => targets[i]);
    }

    if (!selected.length) {
      console.log(th.mag('  No apps selected. Exiting without making changes.'));
      return;
    }

    console.log('');
    for (const t of selected) {
      if (opts.dryRun) {
        console.log(`  ${th.orange('[DRY RUN]')} Would install /slopgap -> ${t.destDir}`);
      } else {
        copyDirRecursive(SOURCE_SKILL_DIR, t.destDir);
        console.log(`  ${th.orangeBold('INSTALLED')} ${t.label} -> ${t.destDir}`);
      }
    }

    // STEP 2: Starting Sensitivity Preset
    if (!opts.dryRun && rl) {
      console.log('');
      console.log(th.orange('              |'));
      console.log(th.orange('              v'));
      console.log(th.rule(70));
      console.log(th.white('  [ STEP 2 OF 3 ] STARTING SENSITIVITY PRESET'));
      console.log('    [1] Balanced (Recommended) - catches real drift, quiet on normal work');
      console.log('    [2] Strict                 - tighter bands for high-stakes or overnight runs');
      console.log('    [3] Relaxed                - fewer borderline nudges during early drafts');
      const pAns = (await ask(rl, '\n  Choose preset [1/2/3, default 1]: ')).trim();
      const map = { '1': 'balanced', '2': 'strict', '3': 'relaxed', balanced: 'balanced', strict: 'strict', relaxed: 'relaxed' };
      const curCfg = loadConfig();
      const chosen = map[pAns] || curCfg.preset || 'balanced';
      if (chosen !== curCfg.preset) {
        applyConfigChange('preset', chosen);
        console.log(`  ${th.orangeBold('PRESET SET')} -> ${chosen}`);
      } else {
        console.log(`  ${th.orangeBold('PRESET KEPT')} -> ${chosen} (existing threshold overrides preserved)`);
      }
      console.log('');
      console.log(th.white('  [ JEV SPEND SETTING ] CHECK DEPTH & EST. USD SPEND'));
      console.log('    [1] HIGH/DEFAULT (225 checks · est. ~$0.0032/turn) - full coverage (default)');
      console.log('    [2] MEDIUM       (118 checks · est. ~$0.0025/turn) - strips 107 least-triggered checks');
      console.log('    [3] LOW          ( 53 checks · est. ~$0.0018/turn) - core thinking, headline, rules & scope');
      console.log('    [4] VERY LOW     ( 27 checks · est. ~$0.0008/turn) - tightest high-trigger core checks');
      console.log('    [5] JEV OFF      (  0 checks · $0.00 — no calls out) - offline deterministic checks only');
      const sAns = (await ask(rl, '\n  Choose JEV spend setting [1/2/3/4/5, default 1]: ')).trim().toLowerCase();
      const sMap = {
        '1': 'high', high: 'high', default: 'high',
        '2': 'medium', medium: 'medium', med: 'medium',
        '3': 'low', low: 'low',
        '4': 'very_low', very_low: 'very_low', 'very low': 'very_low', vlow: 'very_low',
        '5': 'off', off: 'off', jev_off: 'off', 'jev off': 'off',
      };
      const curSpend = normalizeJevSpendLevel(curCfg.jev_spend_level);
      const chosenSpend = sMap[sAns] || curSpend || 'high';
      if (chosenSpend !== curSpend) {
        const sRes = applyConfigChange('jev_spend_level', chosenSpend);
        console.log(`  ${th.orangeBold('JEV SPEND SETTING')} -> ${sRes.summary}`);
      } else {
        const est = estimateJevSpendUsd(curCfg);
        console.log(`  ${th.orangeBold('JEV SPEND SETTING KEPT')} -> ${est.label} (${est.checks} checks · est. ${est.perTurnLabel})`);
      }
    }

    // STEP 3: Separate JEV Key Wizard pointer (skipped when --skip-jev is passed)
    if (!opts.skipJev) {
      const curInstallCfg = loadConfig();
      const existingTypesafeKey = getApiKeyStatus({ forProvider: 'typesafe' });
      console.log('');
      console.log(th.orange('              |'));
      console.log(th.orange('              v'));
      console.log(th.rule(70));
      console.log(th.orangeBold('● [ STEP 3 OF 3 ] CONNECT YOUR TYPESAFE JEV KEY (WHEN READY)'));
      if (isSelfHostedProvider(curInstallCfg)) {
        console.log(`  ${th.orange('Self-hosted backend configured:')} ${curInstallCfg.endpoint || '(endpoint unset)'} (model: ${curInstallCfg.model})`);
        console.log('  Verify anytime with: node slopgap/skill/scripts/slopgap_poll.mjs --status --probe');
      }
      if (existingTypesafeKey.present) {
        console.log(`  ${th.orange('Existing TypeSafe JEV API key detected:')} ${existingTypesafeKey.source}`);
        console.log('  To update or verify your key anytime in the local Web Setup Wizard, run:');
      } else {
        console.log('  When you are ready to sign up at typesafe.ai and paste your JEV API key,');
        console.log('  open the visual guide and launch the private localhost Web Setup Wizard:');
      }
      console.log(`    ${th.white('Guide:')}      docs/STEP2_JEV_GUIDE.pdf   (visual JEV guide - works on Windows & Mac)`);
      console.log(`    ${th.white('Web Wizard:')} node slopgap/setup_wizard.mjs --key   (small browser window, Win & Mac)`);
      console.log(`    ${th.white('Terminal:')}   node slopgap/skill/scripts/slopgap_poll.mjs --setup`);
      console.log(th.muted('  (Never paste API keys into chat. Without a key, /slopgap still works offline via `--dry-run`.)'));
    }

    console.log('');
    console.log(th.rule(70));
    console.log(th.orangeBold('● SLOPGAP SKILL INSTALLED!'));
    console.log('  Open Claude Code Desktop and try:');
    console.log(`    ${th.white('/slopgap')}           Quick-launch a watcher on your active session`);
    console.log(`    ${th.white('/slopgap status')}    Check JEV connection & detected harnesses`);
    console.log(`    ${th.white('/slopgap spend')}     See exact token usage & USD spend meter`);
    console.log(`    ${th.white('/slopgap settings')}  Tune presets, check toggles & spend alerts`);
    console.log(`    ${th.white('/slopgap audit')}     Audit your recent turns (--dry-run for offline)`);
    console.log(`    ${th.white('/slopgap watch')}     Monitor a live AI agent session continuously`);
    console.log(th.rule(70));
  } finally {
    rl?.close();
  }
}

await main();
