#!/usr/bin/env node
/**
 * scripts/clip-smoke.mjs — is the way from a changed rule to moving pictures as short as it is said to be? It films ten seconds of a
 * seed with a
 * built dev player, changes one number in the C# of the rules, films the same seconds again, and never starts the editor. Judged: every
 * frame is there, the second game went another way, and the same rules twice give the same game.
 *   node scripts/clip-smoke.mjs --project <Unity project> --player <built dev player> --out <folder> [-- <player arguments>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { playerOf } from '../harness/engines/player.mjs';
import { readJson } from '../harness/fsafe.mjs';

const SECONDS = 10;
const FPS = 12;
/** From the change to the last frame. A machine with no graphics card draws slowly: this is the limit for that one. */
const LIMIT_S = 240;

/** The first number of Tuning that the game's own tuning file does not set, made a fifth larger in the source. */
function changeARule(project) {
  const file = path.join(project, 'Assets', 'Sim', 'Rules.cs');
  const set = readJson(path.join(project, 'Assets', 'Game', 'Resources', 'StudioTuning.json'), {});
  const text = fs.readFileSync(file, 'utf8');
  for (const m of text.matchAll(/\[Knob\([^\]]*\)\] public int (\w+) = (\d+);/g)) {
    if (`sim.${m[1]}` in set || m[0].includes('AtStart')) continue;
    const to = Math.ceil(Number(m[2]) * 1.2);
    fs.writeFileSync(file, text.replace(m[0], m[0].replace(`= ${m[2]};`, `= ${to};`)));
    return `${m[1]} ${m[2]} -> ${to}`;
  }
  throw new Error(`${file} has no number to change`);
}

const cut = process.argv.indexOf('--', 2);
const text = { type: 'string' };
const { values: v } = parseArgs({
  args: process.argv.slice(2, cut < 0 ? undefined : cut),
  options: { project: text, player: text, out: text },
});
const out = path.resolve(v.out);
const work = path.join(out, 'project');
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.resolve(v.project), work, { recursive: true, filter: (f) => !/[\\/](Library|Temp|Build|obj|bin|\.git)$/.test(f) });
const film = (name) =>
  playerOf().fast.clip({
    project: work,
    player: v.player,
    out: path.join(out, name),
    seed: 7,
    from: 240,
    seconds: SECONDS,
    fps: FPS,
    extra: cut < 0 ? [] : process.argv.slice(cut + 1),
    log: (m) => console.error(m),
  });
const a = film('before');
const again = film('again');
const change = changeARule(work);
const started = Date.now();
const b = film('after');
const seconds = Math.round((Date.now() - started) / 1000);
fs.rmSync(work, { recursive: true, force: true });
fs.rmSync(path.join(out, 'again'), { recursive: true, force: true });

const problems = [];
for (const [name, c] of Object.entries({ before: a, again, after: b })) {
  if (!c.ok) problems.push(`${name}: ${c.why}`);
  else if (c.files.length !== SECONDS * FPS) problems.push(`${name}: ${c.files.length} frames, not ${SECONDS * FPS}`);
  if (c.built) problems.push(`${name}: the editor was started`);
}
if (!problems.length && a.facts.state !== again.facts.state) problems.push('the same rules and seed gave two different games');
if (!problems.length && a.facts.state === b.facts.state) problems.push(`the changed rule (${change}) changed nothing`);
if (seconds > LIMIT_S) problems.push(`${seconds} s from the change to the last frame, more than ${LIMIT_S}`);
console.log(
  `[clip] ${change}: ${seconds} s from the change to ${b.files.length} frames (rules ${b.took?.rules} s, play ${b.took?.play} s), no editor`,
);
for (const p of problems) console.error(`[clip] FAIL ${p}`);
if (!problems.length) console.log('[clip] PASS');
process.exitCode = problems.length ? 1 : 0;
