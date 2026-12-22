#!/usr/bin/env node
// 2.30g: Stop hook. A launched agent with changed files can't end its turn until the fast (lite) gates pass.
// Fast-only: the whole hook has a hard budget of a few seconds. If the checks don't finish in time they
// are skipped (fail open), so the hook can never hold an agent up; the full gates still run at hand-off.
// NGS-7 (PR-01): every fail-open skip (timeout, runtime error) is appended to .studio/stop-gate-skips.jsonl, and with
// studio/game.json "gates": { "strictStopGate": true } the hook blocks instead of failing open (INV-7.1).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ALLOWED_CHANGE_PREFIXES = ['studio/', '.studio/'];
const GATES_JSON = 'studio/gates.json';
const RUN_GATES_SCRIPT = 'scripts/run-gates.mjs';
const BUDGET_MS = Number(process.env.STUDIO_STOP_GATE_MS) > 0 ? Math.min(Number(process.env.STUDIO_STOP_GATE_MS), 8000) : 6000;
const ROOT = () => process.env.CLAUDE_PROJECT_DIR || process.cwd();

function strictMode() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT(), 'studio', 'game.json'), 'utf8').replace(/^\uFEFF/, ''));
    return cfg?.gates?.strictStopGate === true;
  } catch {
    return false;
  }
}

/** A fail-open path: log the skip, then block (strict) or let the agent stop (default). Never throws. */
function skip(reason) {
  const mode = strictMode() ? 'strict' : 'fail-open';
  try {
    fs.mkdirSync(path.join(ROOT(), '.studio'), { recursive: true });
    const row = { at: new Date().toISOString(), hook: 'stop-gate', reason: String(reason).slice(0, 500), mode };
    fs.appendFileSync(path.join(ROOT(), '.studio', 'stop-gate-skips.jsonl'), JSON.stringify(row) + '\n');
  } catch {}
  if (mode === 'strict') {
    const why = `Stop gate could not finish (${String(reason).slice(0, 300)}) and gates.strictStopGate is on: run the fast checks`;
    fs.writeSync(1, JSON.stringify({ decision: 'block', reason: `${why} (npm run verify) before you stop.` }) + '\n');
  }
  process.exit(0);
}

async function main() {
  try {
    if (process.env.STUDIO_STOP_GATE === 'off' || !process.env.STUDIO_LOCK_OWNER) {
      process.exit(0);
    }

    const input = JSON.parse(await readStdin());
    if (input.stop_hook_active) process.exit(0);

    const gitStatus = await runCommand('git', ['-c', 'core.quotepath=off', 'status', '--porcelain'], 1500);
    if (gitStatus.code !== 0) skip(`git status failed (code ${gitStatus.code})`);

    // Both sides of a rename: the old path's .meta may be left behind.
    const statusPaths = gitStatus.stdout.replace(/\r\n/g, '\n').trimEnd().split('\n').filter(Boolean)
      .map(line => line.slice(3).split(' -> ').map(p => p.replace(/^"|"$/g, '')).filter(Boolean));
    const changedFiles = statusPaths.map(p => p.at(-1)).filter(Boolean);
    const hasUnsafeChanges = changedFiles.some(file => !ALLOWED_CHANGE_PREFIXES.some(prefix => file.startsWith(prefix)));

    if (!hasUnsafeChanges) process.exit(0);

    await unityLint(statusPaths.flat().filter(file => !ALLOWED_CHANGE_PREFIXES.some(prefix => file.startsWith(prefix))));

    const liteGates = getLiteGates();
    if (!liteGates.length) process.exit(0);

    const gateResult = await runCommand('node', [RUN_GATES_SCRIPT, '--only', liteGates.join(',')], Math.max(500, BUDGET_MS - (Date.now() - STARTED) - 500));

    // Passed, or ran out of time / was killed: never block on a check that didn't finish.
    if (gateResult.code === 0) process.exit(0);
    if (gateResult.timedOut) skip(`fast checks timed out after ${BUDGET_MS} ms`);

    let failingGates = [...gateResult.stdout.matchAll(/\[gates\] FAIL (\S+)/g)].map((m) => m[1]) ; if (!failingGates.length) failingGates.push('see the last lines');
    const lastLines = (gateResult.stdout + gateResult.stderr).split('\n').slice(-25).join('\n');
    const reason = `Fast checks failed: ${failingGates.join(', ')}. Fix them (or hand the task back with \`node harness/task.mjs pause …\`) before you stop. Last lines:\n${lastLines}`;

    console.log(JSON.stringify({ decision: 'block', reason }));
  } catch (e) {
    skip(`runtime error: ${e?.message || e}`);
  }
}

/** Changed Unity files are linted first (no editor, well under a second): a problem blocks the stop. */
async function unityLint(files) {
  if (!files.some(file => /(^|\/)(Assets|Packages|ProjectSettings)(\/|$)/.test(file))) return;
  const { lintUnityFiles } = await import(new URL('../../harness/unity-yaml-lint.mjs', import.meta.url).href);
  const res = lintUnityFiles(ROOT(), files);
  if (res.ok) return;
  const how = 'Fix them (or hand the task back with `node harness/task.mjs pause …`) before you stop.';
  console.log(JSON.stringify({ decision: 'block', reason: `Unity pre-lint failed. ${how}\n${res.problems.join('\n')}` }));
  process.exit(0);
}

function getLiteGates() {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_PROJECT_DIR || process.cwd(), GATES_JSON), 'utf8'));
    const lite = config.gates?.filter(g => g.lite).map(g => g.id);
    return (lite?.length) ? lite : ['purity', 'golden', 'regressions'];
  } catch {
    return ['purity', 'golden', 'regressions'];
  }
}

function runCommand(cmd, args, timeout = 30000) {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, { windowsHide: true, timeout, killSignal: 'SIGKILL', shell: false, cwd: process.env.CLAUDE_PROJECT_DIR || process.cwd() });
    let stdout = '', stderr = '';
    proc.stdout.on('data', (c) => (stdout += c));
    proc.stderr.on('data', (c) => (stderr += c));
    proc.on('close', (code, signal) => resolve({ code, stdout, stderr, timedOut: code === null || Boolean(signal) }));
    proc.on('error', () => resolve({ code: -1, stdout, stderr }));
  });
}

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.on('data', chunk => (data += chunk));
    process.stdin.on('end', () => resolve(data));
  });
}

const STARTED = Date.now();
const timeout = setTimeout(() => skip(`hook budget of ${BUDGET_MS} ms ran out`), BUDGET_MS);
main().finally(() => clearTimeout(timeout));
