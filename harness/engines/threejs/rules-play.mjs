/**
 * harness/engines/threejs/rules-play.mjs — plays the rules of a game in a process that may read them and nothing else (Node's
 * permission model: no other file, no write, no program). harness/engines/threejs/rules.mjs starts it. One line a game:
 *   {"seed":1,"outcome":"won","tick":11283,"hash":"…","findings":[],"worstTickBytes":0,"ms":12}
 * The program that judges is the harness's own, so no lane can change it. Each game is played twice, the second time through a saved
 * game every now and then: the same end proves that nothing hides outside the state and that a saved game goes on as it would have.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHECK_EVERY = 50;
const SAVE_EVERY = 997;
const MOST_FINDINGS = 5;
const [dir, seeds, ticksText, how] = process.argv.slice(2);

/** '' for data a saved game keeps whole, else where it is not. */
function notPlain(v, at = 'state') {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return '';
  if (typeof v === 'number') return Number.isFinite(v) ? '' : `${at} is ${v}`;
  if (typeof v !== 'object') return `${at} is ${typeof v === 'undefined' ? 'undefined' : `a ${typeof v}`}`;
  const kind = Object.getPrototypeOf(v);
  if (!Array.isArray(v) && kind !== Object.prototype && kind !== null)
    return `${at} is a ${v.constructor?.name || 'thing'} and not plain data`;
  for (const k of Object.keys(v)) {
    const why = notPlain(v[k], `${at}.${k}`);
    if (why) return why;
  }
  return '';
}

function game(rules, tuning, seed, { ticks, idle, saved }) {
  let s = rules.create(seed, tuning);
  const findings = new Map();
  const say = (tick, what) => findings.size < MOST_FINDINGS && !findings.has(what) && findings.set(what, tick);
  let tick = 0;
  const t0 = performance.now();
  for (; tick < ticks && !rules.outcome(s); tick += 1) {
    rules.step(s, idle ? structuredClone(rules.idle) : rules.policy(s, tuning), tuning);
    if (saved && tick % SAVE_EVERY === SAVE_EVERY - 1) s = JSON.parse(JSON.stringify(s));
    if (saved) continue;
    if (tick % CHECK_EVERY === 0 && notPlain(s)) say(tick, notPlain(s));
    for (const x of rules.check(s, tuning)) say(tick, x);
  }
  const ms = performance.now() - t0;
  const hash = crypto.createHash('sha256').update(JSON.stringify(s)).digest('hex');
  return {
    seed,
    outcome: rules.outcome(s),
    tick,
    hash,
    findings: [...findings].map(([what, at]) => `${what} (tick ${at})`),
    worstTickBytes: 0,
    ms: Math.round(ms),
  };
}

const { default: rules } = await import(pathToFileURL(path.join(dir, 'src/sim/index.ts')).href);
const tuning = JSON.parse(fs.readFileSync(path.join(dir, 'src/sim/tuning.json'), 'utf8'));
for (const key of ['create', 'step', 'outcome', 'check', 'policy'])
  if (typeof rules?.[key] !== 'function') throw new Error(`error: the rules have no ${key}() (src/sim/rules.ts)`);
const ticks = Number(ticksText) || rules.scenarioTicks;
for (const seed of seeds.split(',').map(Number)) {
  const o = { ticks, idle: how === 'idle' };
  const g = game(rules, tuning, seed, o);
  const again = game(rules, tuning, seed, { ...o, saved: true });
  if (again.hash !== g.hash || again.tick !== g.tick)
    g.findings.push('a game that is saved and opened goes on in another way: something is kept outside the state');
  if (g.tick > 200 && g.ms / g.tick > 1000 / rules.ticksPerSecond)
    g.findings.push(`a tick takes ${(g.ms / g.tick).toFixed(1)} ms, and there are ${rules.ticksPerSecond} a second`);
  console.log(JSON.stringify(g));
}
