#!/usr/bin/env node
/**
 * harness/live-tuning.mjs — move a running game's numbers, then keep the ones that feel right as a branch to review
 * (docs/TUNING.md). The game lists its knobs over the bridge's tune command; a kept value goes in StudioTuning.json.
 *   node harness/live-tuning.mjs open  [--start <mode>] [--seed N]       start the game (studio/playthrough.json) for tuning
 *   node harness/live-tuning.mjs list  [--box <folder>] [--json]         its knobs and their values now
 *   node harness/live-tuning.mjs set   <id>=<value> ... [--box <folder>] move some, in the running game only
 *   node harness/live-tuning.mjs keep  [<id>=<value> ...] --by <you>     a branch with the changed values, and its diff
 *   node harness/live-tuning.mjs close                                   quit the game
 * keep works in a worktree of its own, so the checkout the editor has open is not touched. When a rule's number changed it
 * records the known games again (.NET) and says whether the start-to-win player still wins.
 */
import { onlyFor } from './engines/contract.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { parseArgs } from 'node:util';
import { readJson, writeJson } from './fsafe.mjs';
import { cut, git, isObj, walkFiles } from './helpers.mjs';
import { projectAt } from './land.mjs';
import { closeSession, openSession } from './playthrough-run.mjs';
import { playthroughConfig, send, sendAsync } from './playthrough-wire.mjs';
import { editorOf } from './engines/editor.mjs';
import { simGate } from './sim-gates.mjs';

/** Live tuning is the Unity bridge's: a Three.js game has its numbers in src/sim/tuning.json and shows a change at once (npm run dev). */
const { tuning: TUNING } = editorOf('unity').rules;
import { mainRoot } from './main-root.mjs';

const ID = /^[a-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)+$/;
const STARTING_MS = 5 * 60000;
const NOT_OPEN = 'no game is open for tuning: npm run tune -- open (or give --box <folder>)';
const sessionFile = (root) => path.join(root, '.studio', 'tuning', 'session.json');
const near = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** The box of the game that is open for tuning, or ''. */
export const openBox = (root = mainRoot()) => readJson(sessionFile(root), {})?.box || '';

/** ["a.b=1"] as { "a.b": 1 }, or { error }. */
export function parseValues(pairs) {
  const values = {};
  for (const p of pairs) {
    const [id, v, more] = String(p).split('=');
    if (more !== undefined || !ID.test(id) || !v?.trim() || !Number.isFinite(Number(v))) return { error: `"${p}" is not <id>=<number>` };
    values[id] = Number(v);
  }
  return { values };
}

/** The running game's knobs, after `set` moved some: { knobs, refused } or { error }. */
export function tune(box, set = null, { waitSec = 15 } = {}) {
  if (!box) return { error: NOT_OPEN };
  return knobsOf(send(box, 'tune', set ? { set } : {}, { waitSec }));
}

/** tune for a server: nothing else waits while the game answers. */
export async function tuneAsync(box, set = null, { waitSec = 15 } = {}) {
  if (!box) return { error: NOT_OPEN };
  return knobsOf(await sendAsync(box, 'tune', set ? { set } : {}, { waitSec }));
}

function knobsOf(a) {
  if (!a.ok) return { error: a.error || 'the game did not answer' };
  const knobs = (Array.isArray(a.knobs) ? a.knobs : [])
    .filter((k) => ID.test(k?.id) && [k.value, k.min, k.max, k.default].every(Number.isFinite));
  return { knobs, refused: (Array.isArray(a.refused) ? a.refused : []).map(String) };
}

/** Starts the game for tuning. Its bridge box is remembered, so the other commands and the console find it. */
export function openGame({ root = mainRoot(), start = '', seed = null, by = 'tuning' } = {}) {
  const busy = readJson(sessionFile(root));
  if (busy?.box) return { error: `a game is already open for tuning (${busy.box}): close it first` };
  if (busy && Date.now() - busy.startingAt < STARTING_MS) return { error: 'a game is already starting: give it a minute' };
  writeJson(sessionFile(root), { startingAt: Date.now() });
  const r = startGame({ root, start, seed, by });
  if (r.error) fs.rmSync(sessionFile(root), { force: true });
  return r;
}

function startGame({ root, start, seed, by }) {
  const cfg = playthroughConfig(root);
  const box = path.join(root, '.studio', 'tuning', 'box');
  const s = openSession(cfg, { box, seed: seed ?? cfg.seed, start: start || cfg.startModes[0], label: 'live tuning', by });
  if (s.error) return s;
  if (!(s.ping.caps || []).includes('tune')) {
    closeSession(s, s.ping.caps || [], by);
    return { error: 'this build has no knobs: its game does not implement IStudioTunables (docs/TUNING.md)' };
  }
  writeJson(sessionFile(root), { box, job: s.job, caps: s.ping.caps, by });
  return { box };
}

export function closeGame({ root = mainRoot(), by = 'tuning' } = {}) {
  const s = readJson(sessionFile(root));
  if (!s?.box) return { error: 'no game is open for tuning' };
  closeSession(s, s.caps || [], by);
  fs.rmSync(sessionFile(root), { force: true });
  return { closed: s.box };
}

/** The file with `values` on top of `kept`: sorted, and a value that is back at its default is left out. */
export function tuningText(kept, values, defaults = {}) {
  const all = { ...(isObj(kept) ? kept : {}), ...values };
  const ids = Object.keys(all).filter((id) => !(id in values && id in defaults && near(all[id], defaults[id]))).sort();
  return `${JSON.stringify(Object.fromEntries(ids.map((id) => [id, all[id]])), null, 2)}\n`;
}

const must = (dir, ...args) => {
  const r = git(dir, ...args);
  if (r.status !== 0) {
    throw new Error(`git ${args.find((a) => /^[a-z]/.test(a) && !a.includes('='))}: ${cut(r.stderr || r.stdout, 300)}`);
  }
  return String(r.stdout).trim();
};

/** The recorded games and the playtest with the new numbers: what a reviewer should know, one line each. */
function rules(project, gate) {
  const g = gate('golden', project, { update: true });
  if (!g.ok) return [`the recorded games could not be made again, so the land will refuse this branch: ${g.problems[0]}`];
  const p = gate('playtest', project, {});
  return p.ok ? ['the recorded games were made again; the start-to-win player still wins on every seed'] : p.problems.slice(0, 5);
}

/**
 * Each knob's range as the project's own code says it: [Knob(min, max, step)] on a field of Tuning, and the view's
 * View("id", "label", min, max, ...). The running game's `ranges` come over them.
 */
export function knobRanges(project, ranges = {}) {
  const found = {};
  const code = ['Assets/Sim', 'Assets/Game'].flatMap((d) => walkFiles(path.join(project, d), (n) => n.endsWith('.cs')))
    .map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const num = String.raw`\s*(-?[\d.]+)[fFdD]?\s*`;
  for (const [, min, max, name] of code.matchAll(new RegExp(String.raw`\[Knob\(${num},${num},[^\]]*\]\s*public\s+\w+\s+(\w+)`, 'g'))) {
    found[`sim.${name}`] = { min: Number(min), max: Number(max) };
  }
  for (const [, id, min, max] of code.matchAll(new RegExp(String.raw`\bView\("([\w.]+)",\s*"[^"]*",${num},${num},`, 'g'))) {
    found[id] = { min: Number(min), max: Number(max) };
  }
  return { ...found, ...ranges };
}

function refuseOutside(values, ranges) {
  const out = Object.entries(values).filter(([id, v]) => ranges[id] && (v < ranges[id].min || v > ranges[id].max))
    .map(([id, v]) => `${id} goes from ${ranges[id].min} to ${ranges[id].max}, not ${v}`);
  if (out.length) throw new Error(`nothing was kept: ${out.join('; ')}`);
}

/** Commits what changed in the worktree; null when nothing did. */
function commitKept(dir, project, { values, defaults, by, gate }) {
  const at = path.join(dir, project);
  const file = path.join(at, TUNING);
  const kept = readJson(file, {});
  const text = tuningText(kept, values, defaults);
  if (text === tuningText(kept, {})) return null;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const changed = Object.keys(values).filter((id) => kept[id] !== JSON.parse(text)[id]).sort();
  const notes = changed.some((id) => id.startsWith('sim.')) ? rules(at, gate) : [];
  must(dir, 'add', '-A', '--', path.join(project, TUNING), ...(fs.existsSync(path.join(at, 'golden.json'))
    ? [path.join(project, 'golden.json')] : []));
  const lines = changed.map((id) => `${id}: ${kept[id] ?? defaults[id] ?? 'default'} -> ${values[id]}`);
  const who = String(by).replace(/[<>\r\n]/g, ' ').trim() || 'tuning';
  must(dir, '-c', `user.name=${who}`, '-c', 'user.email=tuning@studio.local', 'commit', '-q', '-m',
    `Tuning: ${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ` and ${changed.length - 3} more` : ''}`, '-m',
      [...lines, ...notes, ...(notes.length ? [`\nGolden-Reason: ${who} set these on the running game: ${lines[0]}`] : [])].join('\n'));
  return { lines, notes };
}

/**
 * Keeps values: a new branch off the target branch of the game's repository, one commit. `defaults` is { id: number } from the
 * running game. Returns { branch, base, repo, lines, notes, diff }, { same: true } when nothing differs, or { error }.
 */
export function keep({ root = mainRoot(), values, defaults = {}, ranges = {}, by, now = Date.now(), gate = simGate, at = null }) {
  if (!by) return { error: 'say who keeps them: --by <your name>' };
  if (!isObj(values) || !Object.keys(values).length) return { error: 'no value to keep' };
  const odd = Object.entries(values).find(([id, v]) => !ID.test(id) || !Number.isFinite(v));
  if (odd) return { error: `${odd[0]} is not a knob's name with a number` };
  const cfg = readJson(path.join(root, 'studio', 'game.json'), {})?.engines?.unity || {};
  const target = cfg.target || 'main';
  const branch = `tune/${new Date(now).toISOString().slice(0, 23).replace(/[:T.]/g, '-')}`;
  let made = null;
  let repo = '';
  const dir = path.join(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-tune-'))), 'w');
  try {
    const where = at || projectAt(root, 'unity', cfg);
    repo = where.repo;
    const base = must(repo, 'rev-parse', '--verify', `refs/heads/${target}^{commit}`);
    must(repo, '-c', 'core.longpaths=true', 'worktree', 'add', '-q', '-b', branch, dir, base);
    refuseOutside(values, knobRanges(path.join(dir, where.project), ranges));
    made = commitKept(dir, where.project, { values, defaults, by, gate });
    return made ? { branch, base, repo, ...made, diff: must(dir, 'diff', '--no-color', base, 'HEAD') } : { same: true };
  } catch (e) {
    return { error: e.message };
  } finally {
    if (repo) {
      git(repo, 'worktree', 'remove', '--force', dir);
      if (!made) git(repo, 'branch', '-D', branch);
    }
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  }
}

function row(k) {
  const off = near(k.value, k.default) ? '' : `   (default ${k.default})`;
  return `  ${k.id.padEnd(26)} ${String(k.value).padStart(9)}   ${k.min} to ${k.max}${off}${k.atStart ? '   counts in a new game' : ''}`;
}

/** The knobs a game listed, as keep's `ranges`. */
export const rangesOf = (knobs) => Object.fromEntries(knobs.map((k) => [k.id, { min: k.min, max: k.max }]));

function runKeep(o, given) {
  const live = o.box || openBox() ? tune(o.box || openBox()) : { knobs: [] };
  if (live.error) return { error: live.error };
  const defaults = Object.fromEntries(live.knobs.map((k) => [k.id, k.default]));
  const kept = Object.keys(given).length ? given : Object.fromEntries(live.knobs.map((k) => [k.id, k.value]));
  const r = keep({ values: kept, defaults, ranges: rangesOf(live.knobs), by: typeof o.by === 'string' ? o.by : '' });
  if (r.error) return r;
  if (o.json) return { say: JSON.stringify({ branch: r.branch, notes: r.notes, diff: r.diff, same: r.same }) };
  if (r.same) return { say: 'Nothing to keep: the game plays with these values already.' };
  return { say: [`Branch ${r.branch} in ${r.repo}:`, ...r.lines.map((l) => `  ${l}`), ...r.notes.map((n) => `  ${n}`), '',
    r.diff].join('\n') };
}

const VERBS = {
  open: (o) => { const r = openGame({ start: o.start || '', seed: o.seed ? Number(o.seed) : null }); return r.error ? r
    : { say: `The game is open for tuning: ${r.box}` }; },
  close: () => { const r = closeGame(); return r.error ? r : { say: 'The game is closed.' }; },
  list: (o) => { const r = tune(o.box || openBox()); return r.error ? r : { say: o.json ? JSON.stringify(r.knobs) : r.knobs.map(row)
    .join('\n') }; },
  set: (o, given) => {
    if (!Object.keys(given).length) return { error: 'give at least one <id>=<value>' };
    const r = tune(o.box || openBox(), given);
    if (r.error || r.refused.length) return { error: r.error || r.refused.join('; ') };
    return { say: r.knobs.filter((k) => k.id in given).map(row).join('\n') };
  },
  keep: runKeep,
};

if (isMain(import.meta.url)) {
  const notHere = onlyFor('unity', 'live tuning');
  if (notHere) {
    console.error(notHere);
    process.exit(1);
  }
  const { values: o, positionals: [verb, ...pairs] } = parseArgs({ allowPositionals: true, strict: false,
    options: { box: { type: 'string' }, by: { type: 'string' }, start: { type: 'string' }, seed: { type: 'string' },
      json: { type: 'boolean' } } });
  const parsed = parseValues(pairs);
  const r = parsed.error ? parsed : !Object.hasOwn(VERBS, verb || '') ? { error: `usage: npm run tune -- ${Object.keys(VERBS).join('|')}` }
    : VERBS[verb](o, parsed.values);
  if (r.error) console.error(`[tune] ${r.error}`); else console.log(r.say);
  process.exitCode = r.error ? 1 : 0;
}
