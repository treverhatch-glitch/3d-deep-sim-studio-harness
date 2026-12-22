#!/usr/bin/env node
/**
 * harness/takes.mjs — one wish, several takes of it side by side, and a person picks one (docs/TAKES.md).
 *   npm run takes -- start "<the change>" [--count 3] [--direction "<how>"]... [--seed 1337] [--tool t] [--model m] --by <you>
 *   npm run takes -- list | show <id>          what each take changed, its gates, its pictures and what it cost
 *   npm run takes -- pick <id> <a|b|c> --by <your name> [--no-land]    that take lands through every gate; the others go
 *   npm run takes -- drop <id> --by <your name>                        none of them: everything goes
 * Each take is a session of its own, in a worktree of the game's repository on the branch take/<id>/<letter>, off the same
 * commit, with its own direction. They run at the same time and cost as many sessions as there are takes. State:
 * .studio/takes/<id>/. A dropped branch's last commit stays named in take.json, and git keeps it for some weeks.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { emitEvent } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { cut, git } from './helpers.mjs';
import { projectAt } from './land.mjs';
import { personRefusal } from './person.mjs';
import { pidAlive } from './proc-identity.mjs';
import { runTakes, startRefusal, stopSessions } from './takes-run.mjs';
import { mainRoot } from './worktree.mjs';

const SELF = fileURLToPath(import.meta.url);
const MAX = 5;
/** What makes the takes differ when nobody says how: without it three sessions make the same thing three times. */
export const DIRECTIONS = Object.freeze([
  'the plainest version that does what was asked, in as few changes as you can',
  'the version a player would remember: put the work into what is seen and felt at the moment it happens',
  'the version with the most choice in it: put the work into the rules, so that there are two good answers and a trade between them',
  'the calmest version: a player understands it at once, with nothing to read',
  'the boldest version: break one habit of this kind of game on purpose',
]);
const no = (why) => ({ ok: false, why });
const homeOf = (root) => path.join(root, '.studio', 'takes');
const fileOf = (root, id) => path.join(homeOf(root), id, 'take.json');
const save = (set) => writeJson(fileOf(set.root, set.id), set);

export function readSet(root, id) { return /^TK-\d+$/.test(String(id)) ? readJson(fileOf(root, id)) : null; }
export function allSets(root = mainRoot()) {
  let names = [];
  try { names = fs.readdirSync(homeOf(root)); } catch { return []; }
  return names.map((n) => readSet(root, n)).filter(Boolean).sort((a, b) => Number(b.id.slice(3)) - Number(a.id.slice(3)));
}

const mustGit = (dir, ...a) => {
  const r = git(dir, '-c', 'core.longpaths=true', ...a);
  if (r.status !== 0) throw new Error(`git ${a[0]} ${a[1] || ''}: ${cut(r.stderr || r.stdout, 300)}`);
  return String(r.stdout).trim();
};

/** Makes the worktrees and starts the work: { ok, set } or { ok: false, why }. deps.launch and deps.refusal stand in (tests). */
export function startTakes(o, { root = mainRoot(), env = process.env, deps = {} } = {}) {
  const prompt = String(o.prompt || '').trim();
  const count = o.count === undefined ? Math.max(3, (o.directions || []).length) : Number(o.count);
  if (!prompt) return no('say what should change: npm run takes -- start "<the change>" --by <you>');
  if (!o.by) return no('say who asks: --by <you>');
  if (!Number.isInteger(count) || count < 2 || count > MAX) return no(`--count is a whole number from 2 to ${MAX}`);
  const seed = o.seed === undefined ? 1337 : Number(o.seed);
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) return no('--seed is a whole number from 0');
  const tool = o.tool || env.STUDIO_BUILDER_TOOL || env.STUDIO_AGENT_TOOL || 'claude';
  const model = o.model || env.STUDIO_BUILDER_MODEL || env.STUDIO_AGENT_MODEL || 'unknown';
  const refused = (deps.refusal || startRefusal)({ tool, model });
  if (refused) return no(`no take was started: ${refused}`);
  const cfg = readJson(path.join(root, 'studio', 'game.json'), {})?.engines?.unity || {};
  const n = 1 + Math.max(0, ...allSets(root).map((s) => Number(s.id.slice(3))));
  const id = `TK-${n}`;
  const home = path.join(homeOf(root), id);
  const directions = [...(o.directions || []), ...DIRECTIONS.filter((d) => !(o.directions || []).includes(d))].slice(0, count);
  const set = { schema: 1, id, prompt, by: o.by, at: new Date().toISOString(), seed, shotList: 'studio/world/visual-presets.json', tool,
    model, root, home,
    target: cfg.target || 'main', status: 'running', takes: [] };
  try {
    Object.assign(set, projectAt(root, 'unity', cfg));
    set.base = mustGit(set.repo, 'rev-parse', '--verify', `refs/heads/${set.target}^{commit}`);
    fs.mkdirSync(home, { recursive: true });
    for (const [i, direction] of directions.entries()) {
      const key = 'abcde'[i];
      const v = { key, direction, branch: `take/${id.toLowerCase()}/${key}`, dir: path.join(home, key), agent: `take-${n}-${key}`,
        status: 'working' };
      mustGit(set.repo, 'worktree', 'add', '-q', '-b', v.branch, v.dir, set.base);
      set.takes.push(v);
    }
  } catch (e) { clean(set); return no(e.message); }
  save(set);
  set.pid = (deps.launch || launch)(['--run', id], path.join(home, 'run.log'), env);
  save(set);
  emitEvent({ type: 'takes.start', agent: o.by, msg: `${id}: ${count} takes of "${cut(prompt, 120)}" on ${tool} ${model}` });
  return { ok: true, set };
}

/** This file again, in a process of its own that outlives the command. */
function launch(args, logFile, env) {
  const out = fs.openSync(logFile, 'a');
  const child = spawn(process.execPath, [SELF, ...args], { detached: true, windowsHide: true, stdio: ['ignore', out, out], env });
  child.unref();
  fs.closeSync(out);
  return child.pid;
}

/** Takes the worktrees and branches away, but for the branch of `keep`. What would not go is said. */
function clean(set, keep = '') {
  const left = [];
  for (const v of set.takes) {
    git(set.repo, 'worktree', 'remove', '--force', '--force', v.dir);
    try { fs.rmSync(v.dir, { recursive: true, force: true, maxRetries: 5,
      retryDelay: 200 }); } catch (e) { left.push(`${v.dir}: ${e.code}`); }
    git(set.repo, 'worktree', 'prune');
    if (v.key !== keep && git(set.repo, 'branch', '-D', v.branch).status !== 0) left.push(`branch ${v.branch}`);
  }
  return left;
}

/** A person's choice: the winner lands (every gate runs), the others are cleaned away. deps.launch stands in (tests). */
export function pickTake(id, key, { by, land = true, root = mainRoot(), env = process.env, deps = {} } = {}) {
  const who = personRefusal(by, env);
  if (who) return no(who);
  const set = readSet(root, id);
  if (!set) return no(`there is no ${id}`);
  if (set.status !== 'ready') return no(`${id} is ${set.status}: only takes that are ready can be picked`);
  const v = set.takes.find((x) => x.key === key);
  if (!v) return no(`${id} has no take ${key}: ${set.takes.map((x) => x.key).join(', ')}`);
  if (v.status !== 'made') return no(`take ${key} has nothing in it: ${v.why || v.status}`);
  const left = clean(set, key);
  Object.assign(set, { status: land ? 'landing' : 'picked', picked: key, pickedBy: by, pickedAt: new Date().toISOString(),
    ...(left.length ? { left } : {}) });
  save(set);
  emitEvent({ type: 'takes.picked', agent: by, msg: `${id}: ${by} picked take ${key} (${cut(v.direction, 80)})` });
  if (land) { set.pid = (deps.launch || launch)(['--land', id], path.join(set.home, 'land.log'), env); save(set); }
  return { ok: true, set, branch: v.branch, left };
}

export function dropTakes(id, { by, root = mainRoot(), env = process.env } = {}) {
  const who = personRefusal(by, env);
  if (who) return no(who);
  const set = readSet(root, id);
  if (!set) return no(`there is no ${id}`);
  if (['landing', 'landed', 'dropped'].includes(set.status)) return no(`${id} is ${set.status}`);
  if (set.pid && pidAlive(set.pid)) { try { process.kill(set.pid); } catch { /* it ended by itself */ } }
  stopSessions(set);
  const left = clean(set);
  Object.assign(set, { status: 'dropped', droppedBy: by, ...(left.length ? { left } : {}) });
  save(set);
  emitEvent({ type: 'takes.dropped', agent: by, msg: `${id}: ${by} dropped all ${set.takes.length} takes` });
  return { ok: true, set, left };
}

/** Lands the picked branch with the land script; the branch goes once it is in the target. */
async function landPicked(id) {
  const root = mainRoot();
  const set = readSet(root, id);
  const v = set?.takes.find((x) => x.key === set.picked);
  if (!v || set.status !== 'landing') throw new Error(`${id} is not waiting to land`);
  const { land } = await import('./land.mjs');
  const r = land({ root, branches: [v.branch] });
  Object.assign(set, { status: r.code === 0 ? 'landed' : 'red', ...(r.code === 0 ? {} : { landWhy: cut(r.why, 400) }) });
  if (r.code === 0) git(set.repo, 'branch', '-D', v.branch);
  save(set);
  emitEvent({ type: r.code === 0 ? 'takes.landed' : 'takes.red', agent: 'launcher', to: 'human', status: r.code === 0 ? 'ok' : 'warn',
    msg: r.code === 0 ? `${id}: take ${v.key} is in ${set.target}`
      : `${id}: take ${v.key} did not land: ${cut(r.why, 200)}. Its branch ${v.branch} is kept` });
  return r.code;
}

const rulesWord = (g) => (!g ? 'rules not run' : g.ok ? 'rules green' : `rules RED: ${g.why[0]}`);
const shotsWord = (v) => (v.shots?.length ? `${v.shots.length} pictures` : `no pictures${v.shotsWhy ? `: ${v.shotsWhy}` : ''}`);
const costWord = (v) => (Number.isFinite(v.costUsd) ? `$${v.costUsd.toFixed(2)}` : `${v.tokens || 0} tokens`);
const changedWord = (c) => (c ? `${c.files} files, +${c.added} -${c.removed}` : 'nothing yet');

export function setText(set) {
  const lines = [`${set.id} (${set.status}) "${cut(set.prompt, 100)}", seed ${set.seed}, from ${String(set.base).slice(0, 8)}`];
  for (const v of set.takes) {
    lines.push(`  ${v.key}  ${v.status}${set.picked === v.key ? ', picked' : ''}: ${v.says || v.why || v.direction}`,
      `     ${[changedWord(v.changed), rulesWord(v.gates), shotsWord(v), costWord(v)].join('; ')}`);
  }
  if (set.landWhy) lines.push(`  the land: ${set.landWhy}`);
  return lines.join('\n');
}

async function main(argv) {
  if (argv[0] === '--run') { const set = readSet(mainRoot(), argv[1]); await runTakes(set, { save }); return ''; }
  if (argv[0] === '--land') { process.exitCode = await landPicked(argv[1]); return ''; }
  const text = { type: 'string' };
  const { values: v, positionals: [verb, a, b] } = parseArgs({ args: argv, allowPositionals: true, strict: false,
    options: { count: text, seed: text, tool: text, model: text, by: text, direction: { type: 'string', multiple: true },
      'no-land': { type: 'boolean' } } });
  const say = (r, line) => { if (r.ok) console.log(line(r)); return r.ok ? '' : r.why; };
  if (verb === 'start') {
    return say(startTakes({ prompt: a, by: v.by, count: v.count, seed: v.seed, tool: v.tool, model: v.model, directions: v.direction }),
      (r) => `${r.set.takes.length} sessions are at work: npm run takes -- show ${r.set.id}, or the console.\n${setText(r.set)}`);
  }
  if (verb === 'pick') return say(pickTake(a, b, { by: v.by, land: !v['no-land'] }),
    (r) => `Take ${b} of ${a} is picked.${v['no-land'] ? ` Its branch: ${r.branch}` : ' It is landing.'}`);
  if (verb === 'drop') return say(dropTakes(a, { by: v.by }), () => `${a} is dropped.`);
  const sets = verb === 'show' ? [readSet(mainRoot(), a)].filter(Boolean) : allSets();
  if (verb !== 'show' && verb !== 'list') {
    return 'usage: npm run takes -- start "<the change>" | list | show <id> | pick <id> <letter> | drop <id>';
  }
  if (verb === 'show' && !sets.length) return `there is no ${a || '(no id)'}`;
  console.log(sets.map(setText).join('\n\n') || 'No takes yet.');
  return '';
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const why = await main(process.argv.slice(2));
  if (why) { console.error(`[takes] ${why}`); process.exitCode = 1; }
}
