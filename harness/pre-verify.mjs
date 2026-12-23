#!/usr/bin/env node
/**
 * harness/pre-verify.mjs — W6.e: lanes are checked before a train boards them (engines.<x>.preVerify; false: off).
 *   preVerifyLane   at `task done --train`, on target + the lane alone: the lane's own test classes by name (the queueTests
 *     selection) and the focused rules tests of its changed files (rulesSelection). Red, and not red on the target alone:
 *     not queued, with the failing names. No verdict (infra, timeout, nothing selected): queued as before, with a note.
 *   preVerifyGroup  queued lanes that change a same file are merged as ONE group on the target exactly as a train merges
 *     them (chainOnTarget, merge-union.mjs rules). A lane that conflicts with lanes before it (the newest of the pair) is
 *     taken out of the queue (cause conflict, with the files); the rest stay. Kept by (target tip, the lanes' heads) in
 *     .studio/engine/<x>-pre-verify.json, so the same group is not merged twice.
 *   node harness/pre-verify.mjs group <engine> <root>   (one JSON object on stdout)
 * Engine-agnostic: the engine's runners, merge and queue come in through deps (defaults: the engine train's own).
 */
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { emitEvent } from './event.mjs';
import { git, stdoutOf as out, engineFileOf, short8 as short } from './helpers.mjs';
import { ownPaths, laneClasses, nameFilter, rulesSelection, rulesConfig, runRulesAt, outsideTrain } from './engine-rules.mjs';

const SELF = fileURLToPath(import.meta.url);
const cacheFile = engineFileOf('pre-verify.json');
const KEEP = 50;
const headOf = (repo, br) => out(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${br}^{commit}`));

/** engines.<x>.preVerify: on unless false (or "off"). */
export const preVerifyOn = (cfg = {}) => !(cfg?.preVerify === false || /^(off|false|no|0)$/i.test(String(cfg?.preVerify ?? '').trim()));

/** The engine train's settings and helpers, loaded only when a caller gives none (unity-train.mjs is large). */
async function trainOf(root, engine, deps) {
  const ut = deps.train || await import('./unity-train.mjs');
  const s = deps.settings || ut.unityTrainSettings(root, engine);
  return { ut, s };
}

/** The tests a lane selects on its own: { byName, focus, classes, changed } (a selection is null when there is none). */
export function laneSelection({ repo, tip, head, rules }) {
  const changed = ownPaths(repo, tip, head) || [];
  const classes = [...laneClasses(repo, tip, head, { tests: true })].sort().slice(0, 40);
  const byName = rules && classes.length ? nameFilter(rules, classes) : null;
  const sel = rules?.focus ? rulesSelection({ changed, cfg: rules }) : null;
  return { changed, classes, byName, focus: sel?.mode === 'focus' ? sel : null };
}

/**
 * See the header; synchronous, for the hand-in (the caller gives its settings and train helpers). deps: { settings,
 * train: { chainOnTarget, unionOf }, rules, select({ repo, tip, head }), merge(tip, lane) -> sha | { error },
 * run({ sha, sel, label }) -> { status: 'pass' | 'red' | other, failures, why } }. { verdict: 'off' | 'pass' | 'red' |
 * 'none', queue, failures, note, ran, head, tip }: queue false only for 'red'.
 */
export function preVerifyLane({ root, engine = 'unity', task, branch, target = null, cfg = null, log = () => {}, deps = {} } = {}) {
  const res = (verdict, note, x = {}) => ({ verdict, queue: verdict !== 'red', failures: [], note, ran: [], ...x });
  const t = { ut: deps.train || {}, s: deps.settings || { error: 'no-settings', message: 'no engine settings given' } };
  const c = cfg || t.s.cfg || {};
  if (!preVerifyOn(c)) return res('off', `engines.${engine}.preVerify is false`);
  // An owner who wrote queueTests "off" said: no test runs at hand-in. Left unset, pre-verify stays on.
  if (String(c.queueTests ?? '').trim().toLowerCase() === 'off') return res('off', `engines.${engine}.queueTests is "off"`);
  if (t.s.error) return res('none', `pre-verify not run: ${t.s.message}`);
  const repo = t.s.repo;
  const tgt = target || t.s.target;
  const tip = headOf(repo, tgt);
  const head = headOf(repo, branch);
  if (!tip || !head) return res('none', `pre-verify not run: ${!tip ? tgt : branch} has no commit`);
  const rulesOf = () => { try { return rulesConfig(engine, { root, repo, ref: tgt }); } catch { return null; } };
  const rules = deps.rules !== undefined ? deps.rules : rulesOf();
  const lane = { task, branch, head };
  const merge = deps.merge || ((at, l) => {
    const ch = t.ut.chainOnTarget(repo, at, [l], 'pre-verify', engine, { union: t.ut.unionOf(c) });
    if (!ch.error && ch.included?.some((x) => x.task === l.task)) return ch.head;
    return { error: ch.error || ch.conflictTarget?.[0]?.why || `${l.branch} does not merge on ${tgt}` };
  });
  const run = deps.run || (({ sha, sel, label }) => outsideTrain(root, engine,
    () => runRulesAt({ engine, repo, sha, cfg: rules, sel, root, id: `pre-verify-${task}` }), { label }));
  const at = (v, n, x = {}) => res(v, n, { head, tip, ...x });
  let sel;
  try { sel = (deps.select || laneSelection)({ repo, tip, head, rules }); } catch (e) {
    return at('none', `pre-verify not run: the selection failed (${e.message})`);
  }
  const plan = [['own tests by name', sel.byName], ['focused rules tests', sel.focus]].filter((p) => p[1]);
  const none = 'no own test class with a by-name runner, no rules.focus match';
  if (!plan.length) return at('none', `pre-verify: no test selected for ${task} (${none}): queued as before`);
  const sha = (() => { try { return merge(tip, lane); } catch (e) { return { error: e.message }; } })();
  if (!sha || sha.error) return at('none', `pre-verify not run: ${sha?.error || 'no merge'}: queued as before`);
  return judgeLane({ task, tgt, tip, sha, plan, run, log, res: at });
}

/** Each selection on target + lane; a red one runs again on the target alone, and only failures not red there count. */
function judgeLane({ task, tgt, tip, sha, plan, run, log, res }) {
  const ran = [];
  const notes = [];
  const call = (x) => { try { return run(x) || {}; } catch (e) { return { status: 'error', why: e.message }; } };
  for (const [label, sel] of plan) {
    const r = call({ sha, sel, label });
    if (r.status === 'pass') { ran.push(label); continue; }
    if (r.status !== 'red') { notes.push(`${label}: no verdict (${r.why || r.status || 'unknown'})`); continue; }
    const base = call({ sha: tip, sel, label: `${label} on ${tgt} alone` });
    const F = [...new Set((r.failures || []).map(String))];
    if (base.status !== 'red' && base.status !== 'pass') {
      notes.push(`${label}: red, but ${tgt} alone gave no verdict (${base.why || base.status})`);
      continue;
    }
    const own = base.status === 'red' ? F.filter((n) => !(base.failures || []).includes(n)) : F;
    const said = (own.length ? own : F).slice(0, 8).join(', ') || 'no test named';
    if (base.status === 'red' && (!own.length || !F.length)) {
      notes.push(`${label}: red on ${tgt} alone too (${said}): not the lane's`);
      continue;
    }
    log(`[pre-verify] ${task}: ${label} red with it on ${tgt}: ${said}`);
    const why = `pre-verify: ${task}'s ${label} are red on ${tgt} with it alone (${said}) and not on ${tgt} without it`;
    return res('red', `${why}: fix them, then task done ${task} --train again.`, { failures: own, ran });
  }
  const green = ran.length ? `green: ${ran.join(', ')}; ` : '';
  if (notes.length) return res('none', `pre-verify: ${green}${notes.join('; ')}: queued as before`, { ran });
  return res('pass', `pre-verify: green on ${tgt} with ${task} alone (${ran.join(', ')})`, { ran });
}

/** Lanes that change a same file, as groups of two or more (in the order given). changed: { task: [path] }. */
export function sharedGroups(lanes = [], changed = {}) {
  const up = new Map(lanes.map((l) => [l.task, l.task]));
  const find = (x) => { while (up.get(x) !== x) { up.set(x, up.get(up.get(x))); x = up.get(x); } return x; };
  const byFile = new Map();
  for (const l of lanes) {
    for (const f of changed[l.task] || []) { const o = byFile.get(f); if (o) up.set(find(l.task), find(o)); else byFile.set(f, l.task); }
  }
  const groups = new Map();
  for (const l of lanes) { const r = find(l.task); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(l); }
  return [...groups.values()].filter((g) => g.length >= 2);
}

/** A group's cache key: the target tip and every lane's head. */
export const groupKey = (tip, group) => `${tip}|${group.map((l) => `${l.task}@${l.head}`).sort().join(',')}`;

/**
 * See the header. lanes: queue entries [{ task, branch, head?, at, agent }] (default: the engine queue). deps: { settings,
 * train, changed(lane) -> [path], chain(repo, tip, lanes) -> chainOnTarget's result, takeOut(lane, why, files, with),
 * handBack(lane, note, { cause }) }. { groups: [{ tasks, key, cached, out }], out: [{ task, with, files }] }.
 */
export async function preVerifyGroup({ root, engine = 'unity', lanes = null, target = null, log = () => {}, deps = {} } = {}) {
  const done = { groups: [], out: [] };
  const t = await trainOf(root, engine, deps);
  if (t.s.error) return { ...done, why: t.s.message };
  if (!preVerifyOn(t.s.cfg)) return { ...done, why: `engines.${engine}.preVerify is false` };
  const repo = t.s.repo;
  const tgt = target || t.s.target;
  const tip = headOf(repo, tgt);
  const q = (lanes || t.ut.readUnityQueue(root, engine)).map((e) => ({ ...e, head: headOf(repo, e.branch) || e.head }))
    .filter((l) => l.head);
  const changedOf = deps.changed || ((l) => ownPaths(repo, tip, l.head) || []);
  const safe = (l) => { try { return changedOf(l); } catch { return []; } };
  const changed = Object.fromEntries(q.map((l) => [l.task, safe(l)]));
  const chain = deps.chain || ((r, at, ls) => t.ut.chainOnTarget(r, at, ls, 'pre-verify', engine, { union: t.ut.unionOf(t.s.cfg) }));
  const takeOut = deps.takeOut || defaultTakeOut({ root, engine, ut: t.ut, tip, handBack: deps.handBack });
  const cache = readJson(cacheFile(root, engine)) || {};
  for (const g0 of sharedGroups(q, changed)) {
    const g = g0.slice().sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
    const key = groupKey(tip, g);
    if (cache[key]) { done.groups.push({ tasks: g.map((l) => l.task), key, cached: true, out: cache[key].out || [] }); continue; }
    const c = chain(repo, tip, g);
    if (c.error) { log(`[pre-verify] ${engine}: the group ${key} could not be merged: ${c.error}`); continue; }
    const out1 = (c.deferred || []).map((d) => {
      const files = (d.files || []).slice(0, 10);
      const before = g.slice(0, g.findIndex((l) => l.task === d.task));
      const w = before.filter((l) => (changed[l.task] || []).some((f) => files.includes(f))).map((l) => l.task);
      const why = String(d.why || '').replace(/; it goes in the next .*$/, '').replace(' in this train', ' in the queue');
      return { task: d.task, with: w, files, why };
    });
    for (const o of out1) {
      log(`[pre-verify] ${engine}: ${o.task} ${o.why}: taken out of the queue`);
      try { await takeOut(g.find((l) => l.task === o.task), o.why, o.files, o.with); } catch (e) {
        log(`[pre-verify] ${engine}: could not take ${o.task} out: ${e.message}`);
      }
    }
    const kept = out1.map(({ task, with: w, files }) => ({ task, with: w, files }));
    cache[key] = { at: new Date().toISOString(), tasks: g.map((l) => l.task), out: kept };
    done.groups.push({ tasks: g.map((l) => l.task), key, cached: false, out: cache[key].out });
    done.out.push(...cache[key].out);
  }
  const keys = Object.keys(cache);
  for (const k of keys.slice(0, Math.max(0, keys.length - KEEP))) delete cache[k];
  try { writeJson(cacheFile(root, engine), cache); } catch { /* a cache only */ }
  return done;
}

/** Out of the queue, one dropped event (cause conflict, check pre-verify) and the lane handed back with cause conflict. */
function defaultTakeOut({ root, engine, ut, tip, handBack }) {
  return async (lane, why, files, w) => {
    ut.dequeueUnity(root, lane.task, engine);
    const msg = `pre-verify: ${lane.task} handed back: ${why}`;
    const meta = { check: 'pre-verify', cause: 'conflict', head: lane.head, engine, target: tip, with: w, files };
    try {
      emitEvent({ type: `task.train.${engine}.dropped`, agent: `${engine}-train`, task: lane.task, to: lane.agent || undefined,
        status: 'blocked', track: `engine:${engine}`, msg: msg.slice(0, 600), meta });
    } catch { /* the result says it */ }
    const merged = `the lanes that change the same files were merged together on the target at ${short(tip)} (pre-verify)`;
    const then = `Bring the other lanes' work in once they land, then task done ${lane.task} --train again.`;
    const note = `Not landed: while it waited in the queue, ${merged} and ${lane.task} ${why}. ${then}`;
    await handBack?.(lane, note, { cause: 'conflict' });
  };
}

/**
 * The group step in a detached child (`node harness/pre-verify.mjs group <engine> <root>`), when engines.<x>.preVerify is
 * on. Returns the child's pid, or null when off or it could not start. run: the spawn to use (a stand-in in tests).
 */
export function preVerifyGroupStart(root, engine, cfg, { run = spawn } = {}) {
  if (!preVerifyOn(cfg)) return null;
  try {
    const c = run(process.execPath, [SELF, 'group', engine, root], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
    c.on?.('error', () => {});
    c.unref?.();
    return c.pid ?? null;
  } catch { return null; }
}

if (isMain(import.meta.url) && process.argv[2] === 'group') {
  const [engine = 'unity', root = process.cwd()] = process.argv.slice(3);
  const handBack = async (lane, note, o) => (await import('./task.mjs'))
    .pauseTask(lane.task, lane.agent, note, { force: true, handBackCause: o?.cause });
  preVerifyGroup({ root, engine, log: (m) => console.error(m), deps: { handBack } }).then(
    (r) => { console.log(JSON.stringify(r)); process.exit(0); },
    (e) => { console.error(`[pre-verify] ${e.message}`); process.exit(1); },
  );
}
