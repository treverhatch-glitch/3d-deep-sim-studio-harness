#!/usr/bin/env node
/**
 * scripts/setup.mjs — `npm run setup`: packages (npm ci) when they are missing, .env from .env.example, the git hooks. Safe to run again.
 *   --install   the packages again, exactly as package-lock.json says
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = (f) => path.join(root, f);
const run = (cmd, args, o = {}) => spawnSync(cmd, args, { cwd: root, stdio: 'inherit', windowsHide: true, ...o }).status === 0;

fs.mkdirSync(at('.studio'), { recursive: true });
if (!fs.existsSync(at('.env')) && fs.existsSync(at('.env.example'))) {
  fs.writeFileSync(at('.env'), fs.readFileSync(at('.env.example')), { mode: 0o600 });
  console.log('[setup] wrote .env from .env.example (git never takes it)');
}
let ok = true;
if (process.argv.includes('--install') || !fs.existsSync(at('node_modules')))
  ok = run('npm', ['ci', '--no-audit', '--no-fund'], { shell: true }) && ok;
ok = run(process.execPath, ['scripts/install-hooks.mjs']) && ok;
console.log(`[setup] ${ok ? 'done' : 'NOT done: see above'}. Next: npm run preflight, then npm run new-game <name>`);
if (process.platform === 'win32') console.log('[setup] PowerShell blocks npm.ps1? Say npm.cmd run <command>.');
process.exitCode = ok ? 0 : 1;
