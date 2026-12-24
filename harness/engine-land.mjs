/**
 * harness/engine-land.mjs — one run of a game's land command (studio/game.json engines.<x>.land; harness/land.mjs for a game
 * the harness made), through the machine's door, with a time limit, and what it said read once:
 *   runLand({ engine, branches, ... }) -> { status, why, failures, stages, report, log, code }
 * status: pass (the target moved), red, conflict, refused (busy), not-run (the machine, not the work), error, killed.
 * The contract of a land command: exit 0 landed, 1 red, 2 conflict, 3 busy, 4 it could not run. Nothing here moves a branch.
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent, REPO_ROOT } from './event.mjs';
import { engineFolder, engineRepo, enginesConfig } from './engine-tracks.mjs';
import { gameEngine } from './engines/contract.mjs';
import { editorOf } from './engines/editor.mjs';
import { projectOf } from './engines/project.mjs';
import { acquireHeavy } from './heavy.mjs';
import { git, num, slash, stdoutOf as out } from './helpers.mjs';
import { readJson } from './fsafe.mjs';
import { runLimitedSync } from './run-limited.mjs';
import { failingTests } from './test-names.mjs';
import { mainRoot } from './main-root.mjs';

export { failingTests };
const EXIT = { 0: 'pass', 1: 'red', 2: 'conflict', 3: 'refused', 4: 'error' };
const WORDS = {
  pass: 'passed and landed',
  red: 'red: a check failed',
  conflict: 'the branch does not merge into the target',
  refused: 'busy: not a failure of the work',
  error: 'it could not run',
};
const KILLED = [1073807364, 3221225786]; // Windows: a reboot or log-off, Ctrl+C

/** engines.<x> when it has a land command, else null. */
export const landConfig = (root = mainRoot(), engine = gameEngine(root)) => {
  const c = enginesConfig(root)[engine];
  return String(c?.land || '').trim() ? c : null;
};
export const safeRefName = (s) =>
  typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(s) && !s.includes('..') && !s.endsWith('.lock') && !s.endsWith('/');
/** The command that takes several branches, or ''. */
export const manyCommand = (cfg) => [cfg?.landMany, cfg?.land].find((c) => String(c || '').includes('{branches}')) || '';

/** The source files named in compiler errors ("Assets/Tests/Foo.cs(12,5): error CS0117: …"): forward slashes, unique, 20 at most. */
export function compileErrorFiles(text) {
  const files = new Set();
  for (const l of String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')) {
    const m = /^\s*(?:\[[^\]]*\]\s*)?((?:[A-Za-z]:)?[^\s():*?"<>|][^():*?"<>|\n]*\.[A-Za-z0-9]{1,8})\(\d+,\d+\):\s*error\b/.exec(l);
    if (m) files.add(m[1].trim().replace(/\\/g, '/'));
    if (files.size >= 20) break;
  }
  return [...files];
}

/** "[land-stage] <name> <status> <seconds>" lines and the report's own list, as [{ name, status, seconds }]. */
function stagesOf(report, text) {
  const own = Object.entries(report?.stages || {}).map(([name, s]) => ({ name, status: s.status, seconds: s.seconds }));
  return own.length
    ? own
    : [...text.matchAll(/^\[land-stage\]\s+(\S+)\s+(\S+)(?:\s+([0-9.]+))?\s*$/gm)].map((m) => ({
        name: m[1],
        status: m[2],
        seconds: Number(m[3]) || 0,
      }));
}

function verdict(r, { text, failures, timeoutMin, engine }) {
  if (r.error?.code === 'ETIMEDOUT') return { status: 'error', why: `stopped after ${timeoutMin} min (engines.<x>.timeoutMin)` };
  if (r.error) return { status: 'error', why: `could not start: ${r.error.message}` };
  if (r.status === null || KILLED.includes(r.status >>> 0))
    return { status: 'killed', why: "ended from outside (a reboot, a log-off or somebody's kill): not a failure of the work" };
  const status = EXIT[r.status];
  if (!status)
    return {
      status: 'error',
      why: `exited ${r.status}, which a land command never means (0 landed, 1 red, 2 conflict, 3 busy, 4 could not run)`,
    };
  // Red with no failing test and the machine's own fault in its words: nothing was judged.
  const infra = ['red', 'error'].includes(status) && !failures.length ? projectOf(engine).notTheWork(text) : '';
  return infra ? { status: 'not-run', why: `not a failure of the work: ${infra}` } : { status, why: WORDS[status] };
}

/** The game's land command with this land's branches, task and folders in it, and where it runs. */
function commandOf(cfg, { branches, task, root, engine }) {
  const folder = engineFolder(engine, { root }) || root;
  const cwd = cfg.cwd ? path.resolve(root, cfg.cwd) : /harness[/\\]land\.mjs/.test(cfg.land) ? root : folder;
  const fill = {
    branches: branches.join(' '),
    branch: branches[0] || '',
    task,
    target: cfg.target || '',
    folder: slash(folder),
    flags: '',
  };
  const command = Object.entries({ ...fill, studio: slash(REPO_ROOT) }).reduce(
    (s, [k, v]) => s.replaceAll(`{${k}}`, v),
    manyCommand(cfg) || cfg.land,
  );
  return { cwd, command };
}

export function runLand({
  root = mainRoot(),
  engine = gameEngine(root),
  branches = [],
  task = '',
  label = '',
  env = process.env,
  log = () => {},
}) {
  const cfg = landConfig(root, engine);
  if (!cfg) return { status: 'error', why: `no land command is set (studio/game.json engines.${engine}.land)`, failures: [], stages: [] };
  const bad = branches.find((b) => !safeRefName(b));
  if (bad) return { status: 'error', why: `"${bad}" is not a plain branch name`, failures: [], stages: [] };
  const { cwd, command } = commandOf(cfg, { branches, task, root, engine });
  const timeoutMin = Number(cfg.timeoutMin) || num(env.STUDIO_UNITY_GATE_TIMEOUT_MIN, 120);
  const dir = path.join(root, '.studio', 'gates');
  const resultFile = path.join(dir, `${engine}-land.json`);
  fs.mkdirSync(path.join(dir, 'out'), { recursive: true });
  fs.rmSync(resultFile, { force: true });
  let place;
  try {
    place = acquireHeavy(root, label || `${engine} land`, {
      kind: editorOf(engine).heavy,
      log,
      env: { ...env, STUDIO_GATE_PRIORITY: 'landing' },
    });
  } catch (e) {
    if (e.code !== 'HEAVY_BUSY') throw e;
    return { status: 'refused', why: e.message, failures: [], stages: [] };
  }
  const t0 = Date.now();
  const repo = engineRepo(engine, { root }) || root;
  const tip = () => (safeRefName(cfg.target) ? out(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${cfg.target}`)) : '');
  const before = tip();
  let r;
  try {
    r = runLimitedSync(command, {
      cwd,
      timeoutMs: timeoutMin * 60000,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      env: { ...env, STUDIO_LAND_RESULT: resultFile, STUDIO_HEAVY_HELD: '1' },
    });
  } finally {
    place.release();
  }
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  const logFile = path.join(dir, 'out', `${engine}-land.log`);
  fs.writeFileSync(logFile, text);
  const report = readJson(resultFile);
  const failures = r.status === 0 ? [] : [...new Set([...(report?.failures || []), ...failingTests(text)])];
  let v = verdict(r, { text, failures, timeoutMin, engine });
  const probe = env.STUDIO_LAND_PROBE === '1';
  if (v.status === 'pass' && !probe && before && before === tip())
    v = { status: 'error', why: `the land command said it landed, but ${cfg.target} did not move` };
  const why = v.status === 'pass' ? v.why : report?.why || v.why;
  const res = {
    ...v,
    why,
    failures,
    stages: stagesOf(report, text),
    report,
    code: r.status,
    ms: Date.now() - t0,
    log: slash(path.relative(root, logFile)),
    compile: compileErrorFiles(text),
  };
  const said = probe && res.status === 'pass' ? 'the target passed; nothing landed' : `${res.status}: ${why}`;
  emitEvent({
    type: 'engine.land',
    agent: env.STUDIO_LOCK_OWNER || 'train',
    track: `engine:${engine}`,
    status: res.status === 'pass' ? 'ok' : 'warn',
    durationMs: res.ms,
    msg: `${engine} land${task ? ` (${task})` : ''}: ${said}`.slice(0, 600),
    meta: { status: res.status, branches, stages: res.stages, failures: failures.slice(0, 40), ms: res.ms },
  });
  return res;
}
