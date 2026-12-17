#!/usr/bin/env node
/**
 * studio/handoff/check-scoping/make-proposal.mjs — writes the (a-lite) check-scoping proposal for Hatchfield from the
 * studio's own settings (the owner's yes of 17 Dec 2026, decision 1).
 *
 *   node studio/handoff/check-scoping/make-proposal.mjs [--game studio/game.json] [--engine unity] [--out <file>]
 *
 * It reads studio/game.json and prints (or writes) one proposal: engines.<engine>.rules.shards.reads for every
 * whole-tree rules part (smoke, rest and each listed filter). It changes nothing itself: the proposal is applied the
 * usual way (studio-proposals/<ID>.json on a lane, owner-approved: the settings are protected).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };

/**
 * What every whole-tree part can read: all six select tests out of ONE test assembly, so each reads everything that
 * assembly compiles (tools/SimTests/SimTests.csproj on unity/main 2c4776448), the data folders the rules read
 * (rules.inputs) and the loose paths the studio already lists as "only the whole-tree parts read" (looseRestOnly).
 * A narrower list per part needs a file-access trace of each part: until one exists, narrower would be a guess, and a
 * file left out never runs that part again.
 */
export const COMPILED = [
  '^tools/SimTests/', '^tools/SimCli/', '^tools/rules-port/',
  '^Assets/Sim/', '^Assets/Sim\\.meta$', '^Assets/Rules/',
  '^Assets/Hatchfield/Slice/(Economy|Logic|Entry|Baggage)/',
  '^Assets/Tests/EditMode/', '^Assets/Plugins/Jint',
];

export function proposal(game, engine) {
  const rules = game?.engines?.[engine]?.rules;
  const sh = rules?.shards;
  if (!sh || sh.keep !== 'reads') throw new Error(`engines.${engine}.rules.shards.keep is not "reads": the reads lists would have no effect`);
  const inputs = (rules.inputs || []).map((d) => `^${String(d).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`);
  const loose = Array.isArray(sh.looseRestOnly) ? sh.looseRestOnly : [];
  const list = [...new Set([...COMPILED, ...inputs, ...loose])];
  for (const re of list) new RegExp(re);
  const keys = ['smoke', 'rest', ...(Array.isArray(sh.filters) ? sh.filters : [])];
  const reads = Object.fromEntries(keys.map((k) => [k, list]));
  return {
    changes: [{ file: 'studio/game.json', set: { [`engines.${engine}.rules.shards.reads`]: reads } }],
    why: `(a-lite) check-scoping, owner's yes 17 Dec 2026: the ${keys.length} whole-tree rules parts get a reads list (${list.length} patterns: `
      + 'what the one test assembly compiles, the rules data folders and the loose paths already listed as theirs), so a change outside '
      + 'it no longer runs them again. shards.freshEveryHours stays the backstop.',
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const game = JSON.parse(fs.readFileSync(arg('--game', 'studio/game.json'), 'utf8'));
  const p = proposal(game, arg('--engine', 'unity'));
  const out = arg('--out', '');
  if (out) fs.writeFileSync(out, `${JSON.stringify(p, null, 2)}\n`);
  else console.log(JSON.stringify(p, null, 2));
}
