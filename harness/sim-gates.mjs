#!/usr/bin/env node
/**
 * harness/sim-gates.mjs — the rules gates of a game whose only sim is the C# one its engine ships (engine/<game>/Assets/Sim).
 * They play it with .NET (tools/SimCli play), no editor and no licence. scripts/new-unity-game.mjs writes them into
 * game/<game>/studio.gates.json as the game's required checks.
 *   node harness/sim-gates.mjs golden   <project> [--update]   every recorded game ends the same: outcome, tick, state hash
 *   node harness/sim-gates.mjs playtest <project>              the start-to-win policy wins on each seed and breaks no rule
 *   node harness/sim-gates.mjs soak     <project>              nobody plays: no rule breaks, and no tick makes garbage
 * No .NET SDK is a failure that says what to install: these are the game's rules, and a check that cannot run proves nothing.
 * A studio lane copy has no copy of a game that is a repository of its own: there the engine lane's own tree is judged, or
 * nothing is (NOT RUN). Never the main checkout's, which is another tree.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readJson } from './fsafe.mjs';
import { git, realOrResolved } from './helpers.mjs';
import { mainRoot } from './worktree.mjs';

const SEEDS = Object.freeze({ golden: '1,2,3,1337', playtest: '1,2,3,4,5,6,7,8', soak: '11,12,13' });
const TICKS = Object.freeze({ golden: 600, playtest: 600, soak: 3000 });
const GOLDEN = 'golden.json';
/** The numbers somebody chose (Assets/Sim/SimTuning.cs): the gates play with them, as the build does. */
export const TUNING = 'Assets/Game/Resources/StudioTuning.json';
const NO_DOTNET = 'the .NET SDK is not here: install .NET 8 (https://dotnet.microsoft.com/download) or set STUDIO_DOTNET';
const endOf = (g) => `${g.outcome || 'open'} at tick ${g.tick} (${g.hash.slice(0, 12)})`;
const same = (a, b) => a.outcome === b.outcome && a.tick === b.tick && a.hash === b.hash;

const commonDir = (dir) => {
  const r = fs.existsSync(dir) ? git(dir, 'rev-parse', '--git-common-dir') : null;
  return r?.status === 0 ? realOrResolved(path.resolve(dir, r.stdout.trim())) : '';
};

/**
 * The folder of `rel` that this checkout may judge: { dir, from, done() } or { why }. `from` names a folder that is not here.
 * apart: the lane has no part of the game, so nothing it changes can change the rules; the land judges the game's own tree.
 * In a lane copy without the project: the engine lane's work copy (STUDIO_ENGINE_LANE_DIR), else the branch of the task
 * this session is pinned to (its work copy, or a throwaway checkout of its last commit, which done() removes).
 */
export async function gateProject(rel, { root = mainRoot(), cwd = process.cwd(), env = process.env } = {}) {
  const here = path.resolve(cwd, rel);
  const found = (dir, from = '', done = () => {}) => ({ dir, from, done });
  if (fs.existsSync(here) || realOrResolved(root) === realOrResolved(cwd)) return found(here);
  const no = (why) => ({ why: `${rel} is not in this lane copy, and ${why}.`
    + ' The main checkout\'s game is another tree, so it is not judged' });
  const main = path.resolve(root, rel);
  const game = commonDir(main);
  if (!game) return no('there is no repository of the game to find the engine lane in');
  const inside = path.relative(realOrResolved(git(main, 'rev-parse', '--show-toplevel').stdout.trim()), realOrResolved(main));
  const copyIn = (top) => (top && commonDir(top) === game && fs.existsSync(path.join(top, inside)) ? path.join(top, inside) : '');
  const named = copyIn(env.STUDIO_ENGINE_LANE_DIR);
  if (named) return found(named, named);
  const task = String(env.STUDIO_TASK_PIN || '').trim();
  if (!task) return { ...no('no engine lane is known (no STUDIO_ENGINE_LANE_DIR and no task)'), apart: true };
  const { engineTask } = await import('./engine-tracks.mjs');
  const branch = engineTask(task, { root })?.branch;
  if (!branch) return { ...no(`${task} has no engine branch`), apart: true };
  const own = path.join(root, '.lanes', 'engine', task);
  if (copyIn(own) && git(own, 'symbolic-ref', '--short', 'HEAD').stdout.trim() === branch) return found(copyIn(own), copyIn(own));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-sim-'));
  const top = path.join(tmp, 'w');
  const done = () => {
    git(main, 'worktree', 'remove', '--force', top);
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  const added = git(main, '-c', 'core.longpaths=true', 'worktree', 'add', '-q', '--detach', top, `refs/heads/${branch}`);
  if (added.status === 0 && copyIn(top)) return { ...found(copyIn(top), `the last commit of ${branch}`, done), temporary: true };
  done();
  return no(`the branch ${branch} of ${task} cannot be checked out`);
}

/** The games SimCli played: { games } or { error }. */
export function play(project, { seeds, ticks, idle = false, env = process.env } = {}) {
  const cli = path.join(project, 'tools', 'SimCli');
  const verb = path.join(cli, 'Play.cs');
  if (!fs.existsSync(verb)) return { error: `${verb} is missing: copy it from engine/_unity/tools/SimCli` };
  const args = ['run', '--project', cli, '-c', 'Release', '--', 'play', '--seeds', seeds, '--ticks', String(ticks),
    ...(idle ? ['--idle'] : []), '--tuning', path.join(project, TUNING)];
  const r = spawnSync(env.STUDIO_DOTNET || 'dotnet', args, { encoding: 'utf8', windowsHide: true, env, timeout: 10 * 60000,
    maxBuffer: 64 * 1024 * 1024 });
  if (r.error?.code === 'ENOENT') return { error: NO_DOTNET };
  const games = String(r.stdout || '').split(/\r?\n/).filter((l) => l.startsWith('{"seed"')).map((l) => JSON.parse(l));
  if (r.status === 0 && games.length === seeds.split(',').length) return { games };
  const said = `${r.stdout || ''}${r.stderr || ''}`.split(/\r?\n/).filter((l) => /error|exception/i.test(l));
  const how = r.error?.code || `exit ${r.status}`;
  return { error: `SimCli ended with ${how}: ${[...new Set(said)].slice(0, 3).join(' | ') || 'no output'}` };
}

const broke = (g) => g.findings.map((f) => `seed ${g.seed}, tick ${g.tick}: ${f}`);

/** What a rules gate that had no game to judge here adds to its row: not run, which is never a pass. */
export const simNotRun = (r) => {
  const why = r.status === 0 && /^\[sim-gate\] NOT RUN \S+ (.*)$/m.exec(`${r.stdout || ''}${r.stderr || ''}`)?.[1];
  return why ? { notRun: true, why } : {};
};

export const wordOf = (row) => (row.notRun ? 'NOT RUN' : row.ok ? 'PASS' : row.required === false ? 'WARN' : 'FAIL');

export const JUDGES = Object.freeze({
  golden(games, project, { update }) {
    const file = path.join(project, GOLDEN);
    const now = games.map(({ seed, outcome, tick, hash }) => ({ seed, outcome, tick, hash }));
    if (update) { fs.writeFileSync(file, `${JSON.stringify({ policy: 'start-to-win', games: now }, null, 2)}\n`); return []; }
    const kept = readJson(file)?.games;
    if (!Array.isArray(kept) || !kept.length) return [`${GOLDEN} is missing: record it with --update and commit it`];
    return now.filter((g) => !kept.some((k) => k.seed === g.seed && same(k, g))).map((g) => {
      const k = kept.find((x) => x.seed === g.seed);
      return `seed ${g.seed} ended ${endOf(g)}, recorded ${k ? endOf(k) : 'nothing'}:`
        + ' a rule changed; if it was meant to, record it with --update in the same commit';
    });
  },
  playtest: (games) => games.flatMap((g) => [...broke(g),
    ...(g.outcome === 'won' ? [] : [`seed ${g.seed}: the start-to-win policy ended ${g.outcome || 'with no result'} at tick ${g.tick}`])]),
  soak: (games) => games.flatMap((g) => [...broke(g),
    ...(g.worstTickBytes > 0 ? [`seed ${g.seed}: an idle tick made ${g.worstTickBytes} bytes of garbage: change it in place`] : [])]),
});

export function simGate(gate, project, { update = false, env = process.env, player = play } = {}) {
  const r = player(project, { seeds: SEEDS[gate], ticks: TICKS[gate], idle: gate === 'soak', env });
  if (r.error) return { ok: false, problems: [r.error], games: [] };
  const problems = JUDGES[gate](r.games, project, { update });
  return { ok: !problems.length, problems, games: r.games };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [gate, project] = process.argv.slice(2);
  if (!Object.hasOwn(JUDGES, gate || '')
    || !project) { console.error('Usage: node harness/sim-gates.mjs golden|playtest|soak <project> [--update]'); process.exit(2); }
  const update = process.argv.includes('--update');
  gateProject(project).then((at) => {
    if (at.why || (update && at.temporary)) {
      console.error(`[sim-gate] NOT RUN ${gate}: ${at.why || `--update would write into a checkout that is thrown away (${at.from})`}`);
      at.done?.();
      process.exitCode = at.apart && !update ? 0 : 1; // game-gates.mjs writes it down as not run, never as a pass
      return;
    }
    try {
      const r = simGate(gate, at.dir, { update });
      const of = at.from ? ` (of ${at.from})` : '';
      for (const p of r.problems) console.error(`[sim-gate] FAIL ${gate}: ${p}${of}`);
      const ends = r.games.map((g) => `${g.outcome || 'open'}@${g.tick}`).join(' ');
      if (r.ok) console.log(`[sim-gate] PASS ${gate}: ${r.games.length} game(s) of the C# sim, ${ends}${of}`);
      process.exitCode = r.ok ? 0 : 1;
    } finally { at.done(); }
  });
}
