/**
 * qa/selftest-c2-clear.mjs — C2: a plain two-phase clear drops the red post-land record (H4); the $ per landed point line (H5c).
 * H4-1 the clear (CLI) leaves no hold and keeps the landing unverified; H4-2 three ticks after it keep the hold null, and no
 * check runs; H4-3 a new red after the clear holds again. H5c-1 costPerLandedPoint sums; H5c-2 no sized task: MISSING.
 * The state file is the copy dir's; the engine repository is a small one of the test's own; no engine run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 'tester', GIT_AUTHOR_EMAIL: 'tester@example.invalid', GIT_COMMITTER_NAME: 'tester', GIT_COMMITTER_EMAIL: 'tester@example.invalid' };
const git = (dir, ...args) => spawnSync('git', args, { cwd: dir, env: GIT_ENV, encoding: 'utf8', windowsHide: true });

export async function selftestC2Clear({ dir, report, tmpRoot }) {
  const tp = await import(pathToFileURL(path.join(dir, 'harness', 'two-phase.mjs')).href);
  const dg = await import(pathToFileURL(path.join(dir, 'harness', 'digest.mjs')).href);
  const cfg = { twoPhase: { on: true } };
  const stFile = tp.stateFile(dir, 'unity');
  // The engine repository of this test is its own small repository: the copy dir need not be one.
  const repo = path.join(tmpRoot, `c2-clear-repo-${process.pid}`);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '--no-verify', '-q', '-m', 'C2 base');
  const tipOf = () => git(repo, 'rev-parse', 'main').stdout.trim();
  const writeState = (st) => { fs.mkdirSync(path.dirname(stFile), { recursive: true }); fs.writeFileSync(stFile, JSON.stringify(st, null, 2)); };
  // The state a red post-land check leaves: one landing unverified (not bisectable), the tip's red result, and the hold it made.
  const redState = (tip) => {
    const at = new Date().toISOString();
    return {
      entries: [{ train: 'c2-train', at, from: tip, to: tip, merge: null, deferred: ['build'], lanes: [{ task: 'C2-LANE', agent: null, branch: null, head: tip }], bisect: false }],
      verify: { tip, results: [{ k: 1, commit: tip, status: 'red', failures: ['C2 test'], redStages: ['build'], at }], at },
      hold: { at, kind: 'nobisect', tip, why: 'the tip is red after landing (C2 test) and its lanes cannot be bisected', tests: ['C2 test'] },
      pending: null, playRestAck: false, history: [],
    };
  };
  const passLand = async () => ({ status: 'pass', text: '[post-land] green\n' });
  const redLand = async () => ({ status: 'red', text: '[post-land] red\n', failures: ['C2 new test'] });
  const tick = (land) => tp.twoPhaseTick({ root: dir, engine: 'unity', cfg, repo, target: 'main', queued: 0, id: 'c2', log: () => {}, env: process.env, deps: { land }, refPrefix: 'unity-train/' });

  // H4-1: the CLI clear
  const tip0 = tipOf();
  writeState(redState(tip0));
  const cli = spawnSync(process.execPath, [path.join(dir, 'harness', 'two-phase.mjs'), 'clear', '--by', 'tester'], { cwd: dir, env: { ...process.env, STUDIO_MAIN_ROOT: dir }, encoding: 'utf8', windowsHide: true });
  const afterClear = tp.readState(dir, 'unity');
  report('C2 H4-1: a plain clear after a red post-land check leaves no hold and keeps the landing unverified', cli.status === 0 && afterClear.hold === null && afterClear.entries.length === 1, `exit ${cli.status}, hold ${JSON.stringify(afterClear.hold)}, entries ${afterClear.entries.length}\n${cli.stderr || ''}`);

  // H4-2: three ticks after the clear; the hold stays null and the tip is not checked again (the red record is cleared, not derived from)
  const calls = [];
  const landCounted = async (o) => { calls.push(o.label); return passLand(); };
  const ticks = [];
  for (let i = 0; i < 3; i += 1) ticks.push(await tick(landCounted));
  const held = tp.readState(dir, 'unity').hold;
  report('C2 H4-2: three ticks after the clear do not recreate the hold', ticks.every((r) => r.go === true) && held === null, `go ${JSON.stringify(ticks.map((r) => r.go))}, hold ${JSON.stringify(held)}, checks run ${calls.length}`);

  // H4-3: a new red after the clear (a new tip, checked and red again) holds. The red is there before the stack too (the
  // stand-in is red at every commit), so it is pinned outside the landings: no lane is reverted, a person decides.
  git(repo, '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '--no-verify', '-q', '-m', 'C2 new tip');
  const r3 = await tick(redLand);
  const h3 = tp.readState(dir, 'unity').hold;
  report('C2 H4-3: a new red recorded after the clear holds again', r3.go === false && h3 !== null && h3.kind === 'pinned-outside', `go ${r3.go}, hold ${JSON.stringify(h3)}`);

  // H5c-1: the pure function on two session ends (1.50, 2.50 USD) and two done tasks (sizes 3, 5)
  const dayStart = Date.parse('2026-12-15T00:00:00Z');
  const dayEnd = dayStart + 86400000;
  const ts = '2026-12-15T10:00:00Z';
  const sizes = { 'C2-A': 3, 'C2-B': 5 };
  const evs = [
    { type: 'agent.session.end', ts, meta: { costUsd: 1.5 } },
    { type: 'agent.session.end', ts, meta: { costUsd: 2.5 } },
    { type: 'task.done', ts, task: 'C2-A' },
    { type: 'task.done', ts, task: 'C2-B' },
  ];
  const r51 = dg.costPerLandedPoint({ events: evs, sizeOf: (t) => sizes[t], dayStart, dayEnd });
  report('C2 H5c-1: $ per landed point is session dollars over the sizes of the tasks done that day', r51.usd === 4 && r51.points === 8 && r51.perPoint === 0.5, JSON.stringify(r51));

  // H5c-2: no sized task finished: perPoint null, and the digest line says MISSING TELEMETRY
  const r52 = dg.costPerLandedPoint({ events: evs, sizeOf: () => null, dayStart, dayEnd });
  const now = new Date();
  now.setHours(12, 0, 0, 0);
  const localEvs = [
    { type: 'agent.session.end', ts: new Date(now.getTime() - 1000).toISOString(), meta: { costUsd: 1 } },
    { type: 'task.done', ts: new Date(now.getTime() - 1000).toISOString(), task: 'C2-C' },
  ];
  const lines = dg.sessionCostLines(localEvs, now.getTime());
  const missing = lines.some((l) => l.includes('$ per landed point: MISSING TELEMETRY'));
  report('C2 H5c-2: no sized task finished today: perPoint null and the digest line says MISSING TELEMETRY', r52.perPoint === null && r52.points === 0 && missing, `${JSON.stringify(r52)}; lines ${JSON.stringify(lines)}`);
}
