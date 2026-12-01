#!/usr/bin/env node
/**
 * scripts/baseline-run.mjs — npm run baseline -- <folder with the studio's .studio files> [out.json]
 * Runs the frozen measuring script scripts/baseline.py (never edited: its SHA-256 is checked by the self-test).
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'baseline.py');
for (const py of ['python3', 'python']) {
  const r = spawnSync(py, [script, ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true });
  if (r.error?.code !== 'ENOENT') process.exit(r.status ?? 1);
}
console.error('[baseline] Python 3 is not installed (neither python3 nor python is on the PATH): install it to run scripts/baseline.py. Nothing was run.');
process.exit(2);
