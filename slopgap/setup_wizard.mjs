#!/usr/bin/env node
// setup_wizard.mjs - Convenience launcher for the /slopgap cross-platform localhost Web Setup Wizard.
// Delegates directly to skill/scripts/slopgap_wizard.mjs so the same wizard works both before and after install.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWizardServer, runWizardCli } from './skill/scripts/slopgap_wizard.mjs';

export { createWizardServer, runWizardCli };

const normMainPath = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const isMain = process.argv[1] && normMainPath(process.argv[1]) === normMainPath(fileURLToPath(import.meta.url));
if (isMain) {
  await runWizardCli(process.argv.slice(2));
}
