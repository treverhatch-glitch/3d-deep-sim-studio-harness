#!/usr/bin/env node
// 2.30g: Stop hook. A launched agent can't end its turn while the files it changed fail harness/stop-checks.mjs: text
// checks alone, a second or so also on a busy Windows PC. It no longer runs the lite gates: they took longer than any
// budget a hook can have there, so the hook gave up and let a broken change through. The gates run at hand-off.
// The hook has a hard budget all the same. A check that doesn't finish in it is skipped (fail open), so the hook never holds
// an agent up; every skip is appended to .studio/stop-gate-skips.jsonl, and with studio/game.json
// "gates": { "strictStopGate": true } it blocks instead (INV-7.1).
import fs from 'node:fs';
import path from 'node:path';

const BUDGET_MS = Number(process.env.STUDIO_STOP_GATE_MS) > 0 ? Math.min(Number(process.env.STUDIO_STOP_GATE_MS), 8000) : 8000;
const ROOT = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const HOW = 'Fix them (or hand the task back with `node harness/task.mjs pause …`) before you stop.';
const block = (reason) => fs.writeSync(1, `${JSON.stringify({ decision: 'block', reason })}\n`);

function strictMode() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'studio', 'game.json'), 'utf8').replace(/^\uFEFF/, ''));
    return cfg?.gates?.strictStopGate === true;
  } catch {
    return false;
  }
}

/** A fail-open path: log the skip, then block (strict) or let the agent stop (default). Never throws. */
function skip(reason) {
  const mode = strictMode() ? 'strict' : 'fail-open';
  try {
    fs.mkdirSync(path.join(ROOT, '.studio'), { recursive: true });
    const row = { at: new Date().toISOString(), hook: 'stop-gate', reason: String(reason).slice(0, 500), mode };
    fs.appendFileSync(path.join(ROOT, '.studio', 'stop-gate-skips.jsonl'), `${JSON.stringify(row)}\n`);
  } catch { /* the log is a help, not a condition */ }
  if (mode === 'strict') {
    block(`Stop gate could not finish (${String(reason).slice(0, 300)}) and gates.strictStopGate is on: run the fast checks (npm run verify) before you stop.`);
  }
  process.exit(0);
}

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

async function main() {
  if (process.env.STUDIO_STOP_GATE === 'off' || !process.env.STUDIO_LOCK_OWNER) return;
  const input = JSON.parse(await readStdin());
  if (input.stop_hook_active) return;
  const { stopChecks } = await import(new URL('../../harness/stop-checks.mjs', import.meta.url).href);
  const r = await stopChecks({ root: ROOT, lane: process.env.STUDIO_ENGINE_LANE_DIR || '' });
  if (r.problems.length) block(`Fast checks failed. ${HOW}\n${r.problems.slice(0, 20).join('\n')}`);
}

const timer = setTimeout(() => skip(`hook budget of ${BUDGET_MS} ms ran out`), BUDGET_MS);
main().then(() => process.exit(0), (e) => skip(`runtime error: ${e?.message || e}`)).finally(() => clearTimeout(timer));
