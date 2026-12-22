#!/usr/bin/env node
/**
 * harness/sim-gates.mjs — the rules gates of a game whose only sim is the C# one its engine ships (engine/<game>/Assets/Sim).
 * They play it with .NET (tools/SimCli play), no editor and no licence. scripts/new-unity-game.mjs writes them into
 * game/<game>/studio.gates.json as the game's required checks.
 *   node harness/sim-gates.mjs golden   <project> [--update]   every recorded game ends the same: outcome, tick, state hash
 *   node harness/sim-gates.mjs playtest <project>              the start-to-win policy wins on each seed and breaks no rule
 *   node harness/sim-gates.mjs soak     <project>              nobody plays: no rule breaks, and no tick makes garbage
 * No .NET SDK is a failure that says what to install: these are the game's rules, and a check that cannot run proves nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readJson } from './fsafe.mjs';
import { mainRoot } from './worktree.mjs';

const SEEDS = Object.freeze({ golden: '1,2,3,1337', playtest: '1,2,3,4,5,6,7,8', soak: '11,12,13' });
const TICKS = Object.freeze({ golden: 600, playtest: 600, soak: 3000 });
const GOLDEN = 'golden.json';
/** The numbers somebody chose (Assets/Sim/SimTuning.cs): the gates play with them, as the build does. */
export const TUNING = 'Assets/Game/Resources/StudioTuning.json';
const NO_DOTNET = 'the .NET SDK is not here: install .NET 8 (https://dotnet.microsoft.com/download) or set STUDIO_DOTNET';
const endOf = (g) => `${g.outcome || 'open'} at tick ${g.tick} (${g.hash.slice(0, 12)})`;
const same = (a, b) => a.outcome === b.outcome && a.tick === b.tick && a.hash === b.hash;

/** The project at `rel`; a studio lane has no copy of the game's repository, so there it is the main checkout's. */
const projectAt = (rel) => [path.resolve(rel), path.resolve(mainRoot(), rel)].find((d) => fs.existsSync(d)) || path.resolve(rel);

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
  const r = simGate(gate, projectAt(project), { update: process.argv.includes('--update') });
  for (const p of r.problems) console.error(`[sim-gate] FAIL ${gate}: ${p}`);
  const ends = r.games.map((g) => `${g.outcome || 'open'}@${g.tick}`).join(' ');
  if (r.ok) console.log(`[sim-gate] PASS ${gate}: ${r.games.length} game(s) of the C# sim, ${ends}`);
  process.exitCode = r.ok ? 0 : 1;
}
