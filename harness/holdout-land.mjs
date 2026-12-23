/**
 * harness/holdout-land.mjs — the held-out cases of a Unity game (docs/HOLDOUT.md), run by the land on the merged commit.
 * A builder can tune a change to every check it can read; these are checks nobody who builds has seen, so a failure names the rule
 * and nothing more.
 *   holdoutStage(at)      the land's stage
 *   hideSeeds({ … })      a new game's first case: its start is won on six seeds drawn here, written outside every checkout
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { holdoutDir } from './holdout-dir.mjs';
import { loadCases, runCase } from './holdout.mjs';
import { play } from './sim-gates.mjs';
import { readJson } from './fsafe.mjs';
import { onPath } from './helpers.mjs';
import { editorOf } from './engines/editor.mjs';

const TICKS = 2000;
const DRAWN = 16;
const KEPT = 6;

/** The studio's own folder, and STUDIO_HOLDOUT_DIR beside it: who runs a land can add cases that way and never take one away. */
const casesOf = (root, env) => [...new Set([holdoutDir(root, {}), holdoutDir(root, env)])].flatMap((dir) => loadCases(dir, { sim: true }));

/** The names a case may call this game by: the land's worktree has a name of its own. */
const namesOf = ({ root, cfg }) => [readJson(path.join(root, 'studio', 'game.json'), {})?.game,
  path.basename(cfg?.folder || cfg?.cwd || '')];

function simCase(c, at, player) {
  const { seeds = '', ticks = TICKS, idle = false } = c.sim;
  const r = player(at.dir, { seeds: String(seeds), ticks, idle, env: at.env });
  if (r.error || !r.games.length) return false;
  return r.games.every((g) => !g.findings.length && (c.expect?.outcome === undefined || g.outcome === c.expect.outcome));
}

export function holdoutStage(at, { player = play } = {}) {
  const all = casesOf(at.root, at.env);
  const cases = all.filter((c) => !c.game || namesOf(at).includes(c.game));
  const others = all.length ? ` (${all.length} for others)` : '';
  if (!cases.length) return { skipped: true, why: `no held-out case for this game${others}: docs/HOLDOUT.md` };
  const sims = cases.filter((c) => c.sim);
  if (sims.length && player === play && !onPath(editorOf().dotnet())) {
    return { ok: false, kind: 'error', why: 'the held-out cases need the .NET SDK, which is not here' };
  }
  const failed = cases.filter((c) => !(c.sim ? simCase(c, at, player) : runCase(c, at.tree, at.env).ok));
  return { ok: !failed.length, total: cases.length, why: failed.map((c) => `held out: ${c.note || c.id}`).join('; ') };
}

export function hideSeeds({ root, name, dir, env = process.env, player = play }) {
  // The policy is a plain player: now and then a level beats it. The case is the first six it wins, with room in time to spare.
  const r = player(dir, { seeds: Array.from({ length: DRAWN }, () => randomInt(10000, 1000000)).join(','), env });
  const won = r.error ? [] : r.games.filter((g) => g.outcome === 'won' && !g.findings.length).slice(0, KEPT);
  if (won.length < KEPT) return '';
  const seeds = won.map((g) => g.seed).join(',');
  const ticks = Math.max(TICKS, 2 * Math.max(...won.map((g) => g.tick)));
  const file = path.join(holdoutDir(root, env), `${name}-hidden-seeds.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const made = { id: `${name}-hidden-seeds`, game: name, sim: { seeds, ticks }, expect: { outcome: 'won' },
    note: 'the start can be won, and breaks no rule, on seeds nobody has seen' };
  fs.writeFileSync(file, `${JSON.stringify(made, null, 2)}\n`);
  return file;
}
