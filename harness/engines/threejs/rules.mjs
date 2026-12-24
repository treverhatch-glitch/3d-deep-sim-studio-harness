/** harness/engines/threejs/rules.mjs — the rules of a Three.js game without a browser: their tests, and whole games on fixed seeds. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { files, RULES } from './layout.mjs';
import { purity } from './statics.mjs';

const PLAYER = fileURLToPath(new URL('./rules-play.mjs', import.meta.url));
const LIMIT_MS = 10 * 60000;

/** '' when the rules can be played here, else what is missing. */
export const ready = () =>
  process.features.typescript ? '' : `Node ${process.versions.node} does not read TypeScript: install Node 22.18 or newer`;

/** Whole games, one a seed: { games } or { error }. harness/sim-gates.mjs judges them. */
export function play(project, { seeds, ticks = 0, idle = false, env = process.env } = {}) {
  if (ready()) return { error: ready() };
  if (!fs.existsSync(path.join(project, RULES))) return { error: `${RULES} is missing` };
  const dir = fs.realpathSync(project);
  const may = ['--permission', `--allow-fs-read=${path.join(dir, 'src', 'sim')}${path.sep}*`, `--allow-fs-read=${PLAYER}`];
  const r = spawnSync(
    process.execPath,
    [...may, '--no-warnings', PLAYER, dir, String(seeds), String(ticks || 0), idle ? 'idle' : 'policy'],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: LIMIT_MS,
      maxBuffer: 64 * 1024 * 1024,
      env: { PATH: env.PATH, SystemRoot: env.SystemRoot },
    },
  );
  const games = String(r.stdout || '')
    .split(/\r?\n/)
    .filter((l) => l.startsWith('{"seed"'))
    .map((l) => JSON.parse(l));
  if (r.status === 0 && games.length === String(seeds).split(',').length) return { games };
  const said = String(r.stderr || '')
    .split(/\r?\n/)
    .filter((l) => /error/i.test(l))
    .slice(0, 3)
    .join(' | ');
  return { error: `the rules ended with ${r.error?.code || `exit ${r.status}`}: ${said || 'no output'}` };
}

/** What `node --test` counted, from its own report. */
export function counted(text) {
  const n = (what) => Number(new RegExp(String.raw`^# ${what} (\d+)`, 'm').exec(text)?.[1] || 0);
  const failures = [...text.matchAll(/^\s*not ok \d+ - (.*?)(?: # .*)?$/gm)].map((m) => m[1]).filter((x) => !/\.test\.ts$/.test(x));
  const skipped = n('skipped') + n('todo') + n('cancelled');
  return { total: n('tests'), passed: n('pass'), failed: n('fail'), skipped, failures: [...new Set(failures)] };
}
/** Tests in Node of one folder: { ok, total, passed, skipped, failures, problems }. */
export function nodeTests(dir, at, { log = () => {} } = {}) {
  const list = files(dir, ['.test.ts']).filter((f) => f.startsWith(`${at}/`));
  const none = { ok: false, total: 0, passed: 0, skipped: 0, failed: 0, failures: [] };
  if (ready()) return { ...none, problems: [ready()] };
  if (!list.length) return { ...none, empty: true, problems: [`no test in ${at}: an empty run is not a check`] };
  const r = spawnSync(process.execPath, ['--no-warnings', '--test', '--test-reporter=tap', ...list], {
    cwd: dir,
    encoding: 'utf8',
    windowsHide: true,
    timeout: LIMIT_MS,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, NODE_TEST_CONTEXT: undefined },
  });
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  const c = counted(text);
  const why = [...text.matchAll(/^\s*error: (.*)$/gm)]
    .map((m) => m[1].replace(/^['|>-]+|'$/g, '').trim())
    .filter(Boolean)
    .slice(0, 4);
  const last = why.join(' | ') || text.trim().split('\n').slice(-3).join(' | ');
  const problems = [];
  if (c.failures.length)
    problems.push(`${c.failed} of ${c.total} test(s) in ${at} failed: ${c.failures.slice(0, 5).join('; ')} (${why.join(' | ')})`);
  else if (r.status !== 0) problems.push(`the tests in ${at} ended with ${r.error?.code || `exit ${r.status}`}: ${last}`);
  else if (!c.total) problems.push(`no test ran in ${at}`);
  log(`[threejs] ${at}: ${c.passed} of ${c.total} passed`);
  return { ...c, ok: !problems.length, problems };
}

/** The rules are pure and their tests pass. */
export function sim(dir, { log = console.log } = {}) {
  const p = purity(dir);
  if (!p.ok) return { ok: false, step: 'purity', problems: p.problems, total: 0 };
  log(`[threejs] rules: ${p.files.length} file(s) in src/sim, nothing from outside`);
  return { step: 'tests', ...nodeTests(dir, 'tests/sim', { log }) };
}
