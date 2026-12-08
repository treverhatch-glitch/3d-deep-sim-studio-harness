#!/usr/bin/env node
/**
 * harness/queue-compile.mjs — 3.1: a lane is compiled with the engine queue before it is queued (engines.<x>.queueCompile;
 * default on when the queue door has a compile command, engines.<x>.quickCheck or compileSearch). At `task done --train`,
 * once the branch compiles on the target: the target + the lanes queued ahead + the branch, merged as a train merges
 * them, in ONE compile. Red only with the branch: not queued, with the queued lane it meets (a bisect of the queued set,
 * at most engines.<x>.queueCompileMaxMin minutes). Red or unknown without it: not judged, queued as before. After a train
 * lands, a detached child compiles the waiting set once on the new target; a clash takes the newest lane out (cause
 * queue-compile). Results are kept by tree and command (.studio/engine/<x>-compiled.json), so the same compile of the same
 * tree is not run twice. The child's state: .studio/engine/<x>-queue-compile.json (train status shows it).
 *   node harness/queue-compile.mjs recheck <engine> <root>   (the child; a train that landed a lane starts it)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson as put } from './fsafe.mjs';
import { emitEvent } from './event.mjs';
import { compileSearchOf, compileAt, compileSearch } from './engine-compile.mjs';
import { ownPaths, rulesConfig, laneClasses, nameFilter, outsideTrain, runRulesAt, doorV2, declaredClasses, isTestPath, withoutRecord } from './engine-rules.mjs';
import { matchAny } from './merge-lane.mjs';
import { targetMergeCommand } from './engine-tracks.mjs';
import { heldAt } from './train-hold.mjs';
import { selfIdentity, pidAlive } from './proc-identity.mjs';
import { asCaller, logDecision } from './decisions-log.mjs';
import { readOverseer } from './overseer.mjs';
import { mainRoot } from './worktree.mjs';
import { git, num, short8 as short, stdoutOf as out, engineFileOf } from './helpers.mjs';

const SELF = fileURLToPath(import.meta.url);
const KEEP = 300;
const cacheFile = engineFileOf('compiled.json');
const stateFile = engineFileOf('queue-compile.json');
const testsFile = engineFileOf('queue-tests.json');
const treeOf = (repo, sha) => out(git(repo, 'rev-parse', `${sha}^{tree}`));
const headOf = (repo, br) => out(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${br}^{commit}`));
const tasksOf = (ls) => ls.map((l) => l.task).join(', ');

/** engines.<x>.queueCompile: true / false; unset, on when the queue door has a compile command. */
export function queueCompileOn(cfg = {}) {
  const v = cfg?.queueCompile;
  if (v === true || /^(on|true|yes|1)$/i.test(String(v ?? '').trim())) return true;
  if (v === false || /^(off|false|no|0)$/i.test(String(v ?? '').trim())) return false;
  return Boolean(compileSearchOf(cfg));
}
const maxMinOf = (cfg) => Math.max(0.05, num(cfg?.queueCompileMaxMin, 10));

/** A green kept for this tree and command, or null. */
export function compiledGreen(root, engine, { tree, command }) {
  const c = readJson(cacheFile(root, engine));
  return (Array.isArray(c) ? c : []).find((x) => x?.tree === tree && x.command === command && x.status === 'pass') || null;
}
/** Keep a pass or red by tree and command (the newest KEEP). */
export function noteCompiled(root, engine, { tree, command, status, tasks = [], target = null, by = '' }) {
  if (!tree || !['pass', 'red'].includes(status)) return;
  try {
    const c = (Array.isArray(readJson(cacheFile(root, engine))) ? readJson(cacheFile(root, engine)) : []).filter((x) => !(x?.tree === tree && x.command === command));
    c.push({ tree, command, status, tasks, target, by, at: new Date().toISOString() });
    put(cacheFile(root, engine), c.slice(-KEEP));
  } catch { /* a cache only */ }
}

/** One compile of `sha` through the kept results: a kept green answers at once; a pass or red is kept. */
export function compileCached({ on = true, root, engine, repo, sha, command, tasks = [], by = '', run }) {
  const tree = on ? treeOf(repo, sha) : '';
  const g = tree ? compiledGreen(root, engine, { tree, command }) : null;
  if (g) return { status: 'pass', reused: g, why: `recorded green by ${g.by || 'an earlier compile'} at ${String(g.at).slice(0, 16)}${g.tasks?.length ? ` (${g.tasks.join(', ')})` : ''}`, lines: [], files: [] };
  const r = run();
  if (tree) noteCompiled(root, engine, { tree, command, status: r.status, tasks, target: null, by });
  return r;
}

/** The compile runner: one compileAt per tree, kept results first; `until()` (ms or null) bounds each run. */
function runner({ root, engine, repo, cc, rules, env, id, by, until = () => null, why = () => 'its time limit' }) {
  const memo = new Map();
  const res = { runs: 0, at: null };
  res.at = (sha, tasks = []) => {
    const tree = treeOf(repo, sha) || sha;
    if (memo.has(tree)) return memo.get(tree);
    const end = until();
    if (end !== null && Date.now() >= end) return { status: 'error', why: why(), lines: [], files: [] };
    const cmd = { ...cc, timeoutMin: end === null ? cc.timeoutMin : Math.min(cc.timeoutMin, Math.max(0.05, (end - Date.now()) / 60000)) };
    const r = compileCached({ root, engine, repo, sha, command: cc.command, tasks, by, run: () => { res.runs += 1; return compileAt({ repo, sha, cmd, root, id, engine, rules, env }); } });
    memo.set(tree, r);
    return r;
  };
  return res;
}

/**
 * At the queue door, after `lane` compiled on the target (unity-train.mjs queueCompile): `lanes` (queued ahead, queue
 * order) + lane on `tip`. chain(tip, lanes) is the train's merge. say(x) words a clash as the train does. at(sha) is the
 * door's own bounded compile. { verdict: pass|clash|conflict|not-judged, refused?, clash?, cause, say, runs }.
 */
export function doorCombined({ root, engine, s, lane, lanes, tip, chain, at, say, cc, rules, env = process.env }) {
  const notJudged = (why) => ({ verdict: 'not-judged', runs: 0, say: `The combined compile with the ${lanes.length} lane(s) queued ahead was not judged (${why}): queued as before.` });
  const refuse = (verdict, w, text) => ({ verdict, refused: true, cause: 'queue-compile', clash: { with: w.map((l) => l.task), target: tip, at: new Date().toISOString() }, say: text });
  const all = chain(tip, [...lanes, lane]);
  if (all.error) return notJudged(all.error);
  const ahead = all.included.filter((l) => l.task !== lane.task);
  const met = all.deferred.find((l) => l.task === lane.task);
  if (met) {
    const other = ahead.find((q) => chain(tip, [q, lane]).deferred?.some((l) => l.task === lane.task));
    const files = (other ? chain(tip, [other, lane]).deferred[0].files : met.files) || [];
    const who = other ? `${other.task} (${other.branch})` : `the lanes queued ahead (${tasksOf(ahead)})`;
    return refuse('conflict', other ? [other] : ahead, `${lane.branch} does not merge with ${who}, queued ahead of it${files.length ? `, in ${files.slice(0, 5).join(', ')}` : ''}. Once ${other ? 'it has' : 'they have'} landed, bring ${s.target} in (${targetMergeCommand(lane.task)}) and resolve the conflict, or change the files apart now, then task done ${lane.task} --train again.`);
  }
  if (!all.included.some((l) => l.task === lane.task)) return notJudged(`${lane.branch} did not merge in as a train merges it`);
  if (!ahead.length) return { verdict: 'pass', runs: 0, say: '' };
  const r1 = at(all.head, [...ahead, lane].map((l) => l.task));
  if (r1.status === 'pass') return { verdict: 'pass', runs: 0, say: '' };
  if (r1.status !== 'red') return notJudged(r1.why);
  const r2 = at(chain(tip, ahead).head, ahead.map((l) => l.task));
  if (r2.status === 'red') return notJudged(`the ${ahead.length} lane(s) queued ahead do not compile together on ${s.target} without it; a train sorts them out`);
  if (r2.status !== 'pass') return notJudged(r2.why);
  // Only the branch is blamed. Which queued lane does it meet? Lanes that change a file the compiler names first, then a bisect.
  const named = (r1.files || []);
  const touches = (l) => (ownPaths(s.repo, tip, l.head) || []).some((f) => named.some((e) => e === f || e.endsWith(`/${f}`) || f.endsWith(`/${e}`)));
  const order = [...ahead.filter(touches), ...ahead.filter((l) => !touches(l))];
  const maxMin = maxMinOf(s.cfg);
  const end = Date.now() + maxMin * 60000;
  const rn = runner({ root, engine, repo: s.repo, cc, rules, env, id: `queue-${lane.task}`, by: `queue door (${lane.task})`, until: () => end, why: () => `engines.${engine}.queueCompileMaxMin, ${maxMin} min` });
  let lo = 0; let hi = order.length; let bad = r1; let cut = '';
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    const c = chain(tip, [...order.slice(0, mid), lane]);
    const rm = c.error || !c.head ? { status: 'error', why: c.error || 'no head' } : rn.at(c.head, [...order.slice(0, mid), lane].map((l) => l.task));
    if (rm.status === 'pass') lo = mid; else if (rm.status === 'red') { hi = mid; bad = rm; } else { cut = rm.why; break; }
  }
  const w = cut ? order.slice(lo, hi) : [order[hi - 1]];
  const text = say({ lane, with: w, lines: bad.lines || [], tail: bad.tail || '' });
  const short0 = cut ? `\nThe search for the other lane was cut short after ${rn.runs} compile(s) (${cut}): it is one of ${tasksOf(w)}.` : '';
  return { ...refuse('clash', w, `${lane.branch}: ${text}${short0}`), runs: rn.runs, ...(cut ? { cut } : {}) };
}

// ---- 3.30: a lane's own tests with the queue, and crowded files, at the queue door ----

/** engines.<x>.queueTests: "edit" or "play"; anything else is "off". */
export const queueTestsMode = (cfg) => { const v = String(cfg?.queueTests ?? '').trim().toLowerCase(); return ['edit', 'play'].includes(v) ? v : 'off'; };

/**
 * After the combined compile passed: the lane's own test classes run by name (rules.byName; "play" also probe) on target + `lanes` ahead + lane, within queueCompileMaxMin. Red: again on target + lane; red there, refused as
 * its own red; green, refused, naming the lanes ahead that change a file it changes. "pass": every runner judged green;
 * "partial": one did, another judged nothing; "not-run": none did (ran, notJudged: [{ runner, why, trainStage }]). null when off or no test file changed.
 * 3.40 (p), doorV2: rules gets the classes it sees (rules.byName.paths), the probe all; "pass" only when every class was judged.
 */
export function doorTests({ root, engine, s, lane, lanes, tip, chain, rules, from = [], probe = null, probeWhy = '', env = process.env, run = runRulesAt, stageOf = () => null, announce = null }) {
  const mode = queueTestsMode(s.cfg);
  if (mode === 'off') return null;
  const v2 = doorV2(env);
  const found = laneClasses(s.repo, tip, lane.head, { tests: true, env });
  const tests = [...found].sort().slice(0, 40);
  if (!tests.length) return null;
  const t0 = Date.now(); const maxMin = maxMinOf(s.cfg); let runs = 0;
  const ran = []; const miss = [];
  const skip = (runner, why, classes) => { const trainStage = stageOf(); miss.push({ runner, why, ...(trainStage ? { trainStage } : {}), ...(v2 ? { classes } : {}) }); };
  announce?.(`running its own tests (${tests.length} class(es)) ${lanes.length ? `with the ${lanes.length} lane(s) queued ahead` : `on ${s.target}`} (up to ${maxMin} min, engines.${engine}.queueCompileMaxMin; engines.${engine}.queueTests ${mode})`);
  const done = (verdict, say, x = {}) => {
    const r = { verdict, tests, runs, minutes: Math.round((Date.now() - t0) / 6000) / 10, with: [], say, ran, notJudged: miss, ...x };
    try { put(testsFile(root, engine), [...(readJson(testsFile(root, engine)) || []), { task: lane.task, verdict, with: r.with, ran, notJudged: miss, ...(x.judged ? { judged: x.judged } : {}), at: new Date().toISOString() }].slice(-40)); } catch { /* the event says it */ }
    // 3.40 (v2), STUDIO_PROVE_TEST: after the record, and only when the by-name runner judged its tests green.
    return x.refused || proveMode(env) === 'off' || !ran.includes('rules by name') ? r : { ...r, prove: proveNew({ root, engine, s, lane, tip, rules, from, env, run, left: () => maxMin - (Date.now() - t0) / 60000, term: dot }) };
  };
  // doorV2: a class's whole name with a dot after it, so a "contains" filter (~{test}) takes only that class's tests.
  const dot = (c) => (/~\s*\{test\}/.test(rules?.byName?.each || '') ? `${c}.` : c);
  const term = (c) => (v2 ? dot(c) : c);
  const byRules = (cls) => { const sel = rules ? nameFilter(rules, cls.map(term)) : null; return sel ? (sha, left) => outsideTrain(root, engine, () => run({ engine, repo: s.repo, sha, cfg: { ...rules, timeoutMin: left, timeoutSet: true, timeoutFrom: `engines.${engine}.queueCompileMaxMin` }, from, sel, root, id: `queue-tests-${lane.task}`, env }), { env, label: 'queue tests' }) : null; };
  const paths = v2 ? rules?.byName?.paths : null;
  const seen = (c) => !paths || matchAny(found.fileOf?.get(c) || '', paths);
  const noRules = `engines.${engine}.rules has no by-name runner (rules.byName)`;
  const plan = !v2 ? [byRules(tests) && ['rules by name', byRules(tests), tests], mode === 'play' && probe && ['Play Mode probe', (sha, left) => probe(sha, tests, left), tests]].filter(Boolean)
    : [['rules by name', byRules(tests.filter(seen)), tests.filter(seen), noRules],
      mode === 'play' ? ['Play Mode probe', probe && ((sha, left) => probe(sha, tests, left)), probe ? tests : tests.filter((c) => !paths || !seen(c)), probeWhy || 'it is off: the land script has not shown it honours STUDIO_LAND_PROBE']
        : ['no runner', null, tests.filter((c) => !seen(c)), `outside engines.${engine}.rules.byName.paths and engines.${engine}.queueTests is "edit" (no Play Mode probe)`]].filter((p) => p[2].length);
  const at = (one, ls) => {
    const c = chain(tip, [...ls, lane]);
    if (c.error || !c.head || !c.included?.some((l) => l.task === lane.task)) return { status: 'error', why: c.error || `${lane.branch} did not merge in as a train merges it` };
    const left = maxMin - (Date.now() - t0) / 60000;
    if (left <= 0.01) return { status: 'error', why: `engines.${engine}.queueCompileMaxMin, ${maxMin} min` };
    runs += 1;
    return one(c.head, left);
  };
  for (const [name, one, cls, off] of plan) {
    if (!one) { skip(name, off, cls); continue; }
    const why = (r) => (v2 && r.noTests ? `the by-name runner ran no test for ${cls.join(', ')}; it may not compile them: see rules.byName.paths` : r.why);
    const r1 = at(one, lanes);
    if (r1.status === 'pass') { ran.push(name); continue; }
    if (r1.status !== 'red') { skip(name, why(r1), cls); continue; }
    const r2 = lanes.length ? at(one, []) : r1;
    const names = ((r2.status === 'red' ? r2 : r1).failures || []).slice(0, 8).join(', ') || tests.join(', ');
    if (r2.status === 'red') return done('own-red', `its own tests are red on ${s.target} with ${lane.branch} alone (${names}): fix them, then task done ${lane.task} --train again.`, { refused: true });
    if (r2.status !== 'pass') { skip(name, why(r2), cls); continue; }
    const mine = ownPaths(s.repo, tip, lane.head) || [];
    const near = lanes.filter((l) => (ownPaths(s.repo, tip, l.head) || []).some((f) => mine.includes(f)));
    const w = near.length ? near : lanes;
    return done('red', `its own tests are green on ${s.target} with ${lane.branch} alone and red with the ${lanes.length} lane(s) queued ahead (${names}). Candidates, not a verdict: ${tasksOf(w)}${near.length ? ' (they change files it changes)' : ' (every lane ahead)'}. Once they have landed, bring ${s.target} in (${targetMergeCommand(lane.task)}) and fix the tests, then task done ${lane.task} --train again.`, { refused: true, with: w.map((l) => l.task) });
  }
  if (v2) {
    const judged = tests.filter((c) => plan.some((p) => p[2].includes(c) && ran.includes(p[0])) && !miss.some((m) => m.classes.includes(c)));
    const per = plan.map(([name, , cls]) => `${name}: ${cls.join(', ')}${ran.includes(name) ? '' : ` (${miss.find((m) => m.runner === name)?.why})`}`);
    const verdict = judged.length === tests.length ? 'pass' : ran.length ? 'partial' : 'not-run';
    return done(verdict, `${lane.task}'s own tests with the ${lanes.length} lane(s) queued ahead: ${ran.length ? `judged green by ${per.filter((_, i) => ran.includes(plan[i][0])).join('; ')}` : 'none judged'}${miss.length ? `; not judged by ${per.filter((_, i) => !ran.includes(plan[i][0])).join('; ')}: queued as before` : ''}.`, { judged });
  }
  if (!plan.length) skip('rules by name', `${noRules}${mode === 'play' ? ' and the land script does not honour STUDIO_LAND_PROBE' : ''}`);
  if (ran.length && !miss.length) return done('pass', `${lane.task}'s own tests (${tests.join(', ')}) are green with the ${lanes.length} lane(s) queued ahead.`);
  return done(ran.length ? 'partial' : 'not-run', `${lane.task}'s own tests (${tests.join(', ')}) ${ran.length ? `are green where they ran (${ran.join(', ')}), and ` : ''}were not judged by ${[...new Set(miss.map((m) => m.runner))].join(' and ')} with the queue (${[...new Set(miss.map((m) => m.why))].join('; ')}): queued as before.`);
}

// ---- 3.40 (v2): STUDIO_PROVE_TEST: a lane's new test classes, run without its change ----

/** STUDIO_PROVE_TEST: "report" or "block"; anything else (unset) is "off". */
export const proveMode = (env = process.env) => { const v = String(env.STUDIO_PROVE_TEST ?? '').trim().toLowerCase(); return ['report', 'block'].includes(v) ? v : 'off'; };
const acceptFile = engineFileOf('prove-accepted.json');

/** The target plus only `files` as at `head`: a commit on no branch, built in a throwaway index outside the repo; '' when git fails. */
function withOnly(repo, tip, head, files) {
  const idx = path.join(os.tmpdir(), `studio-prove-${process.pid}-${Date.now()}.idx`);
  const g = (args, input) => spawnSync('git', ['-c', 'user.name=launcher', '-c', 'user.email=launcher@studio.local', ...args], { cwd: repo, input, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_INDEX_FILE: idx } });
  try {
    const ls = g(['ls-tree', '-r', '-z', head, '--', ...files]);
    const rows = String(ls.stdout || '').split('\0').filter(Boolean);
    const gone = files.filter((f) => !rows.some((l) => l.slice(l.indexOf('\t') + 1) === f));
    if (ls.status || g(['read-tree', tip]).status || g(['update-index', '-z', '--index-info'], rows.map((l) => `${l}\0`).join('')).status || (gone.length && g(['update-index', '--force-remove', '--', ...gone]).status)) return '';
    const tree = out(g(['write-tree']));
    return tree ? out(g(['commit-tree', tree, '-p', tip, '-m', 'the target with only a lane\'s test files (hand-in prove run)'])) : '';
  } finally { for (const f of [idx, `${idx}.lock`]) fs.rmSync(f, { force: true }); }
}

/**
 * The test classes a lane adds (declared in its test files, not on the target) that rules.byName.paths lets the runner see,
 * run by name on the target plus only its test files, within `left()` minutes. Nothing is recorded (withoutRecord).
 * { result: none | proven | unproven | not-checked, why, proved, unproven, outOfScope, runs }. Red or no compile: proven.
 */
function proveNew({ root, engine, s, lane, tip, rules, from, env, run, left, term }) {
  const res = (result, why, x = {}) => ({ result, why, proved: [], unproven: [], outOfScope: [], runs: 0, ...x });
  const found = laneClasses(s.repo, tip, lane.head, { tests: true, env: { ...env, STUDIO_DOOR_V2: 'on' } });
  const names = [...new Set([...found].map((c) => c.split('.').pop()))];
  const hit = names.length ? out(git(s.repo, 'grep', '-l', '-w', '-E', '-e', names.join('|'), tip, '--')).split('\n').map((l) => l.slice(tip.length + 1)).filter(Boolean).slice(0, 300) : [];
  const old = new Set(hit.flatMap((f) => declaredClasses(out(git(s.repo, 'show', `${tip}:${f}`)), f)));
  const added = [...found].filter((c) => !old.has(c)).sort();
  const paths = rules?.byName?.paths;
  const seen = (c) => !paths || matchAny(found.fileOf?.get(c) || '', paths);
  const cls = added.filter(seen).slice(0, 40); const outOfScope = added.filter((c) => !seen(c));
  if (!cls.length) return res('none', added.length ? 'no new test class the by-name runner sees' : 'no new test class', { outOfScope });
  const min = left(); const sel = nameFilter(rules, cls.map(term));
  if (min <= 0.01) return res('not-checked', `no time left of engines.${engine}.queueCompileMaxMin`, { outOfScope });
  const sha = sel ? withOnly(s.repo, tip, lane.head, (ownPaths(s.repo, tip, lane.head) || []).filter(isTestPath)) : '';
  if (!sha) return res('not-checked', sel ? `the tree of ${s.target} with only its test files could not be made` : 'no by-name filter fits these class names', { outOfScope });
  const r = withoutRecord(() => outsideTrain(root, engine, () => run({ engine, repo: s.repo, sha, cfg: { ...rules, timeoutMin: min, timeoutSet: true, timeoutFrom: `engines.${engine}.queueCompileMaxMin` }, from, sel, root, id: `prove-${lane.task}`, env, useCache: false }), { env, label: 'new tests without the change' }));
  if (r?.status === 'pass') return res('unproven', '', { outOfScope, runs: 1, unproven: cls });
  if (r?.status !== 'red') return res('not-checked', r?.why || 'the runner gave no result', { outOfScope, runs: 1 });
  // A red that names failing tests proves the classes it names; one that names none (a compile red) proves them all.
  const failed = (r.failures || []).map((f) => `.${String(f).replace(/\(.*$/s, '').replace(/\+/g, '.')}`);
  const fails = (c) => !failed.length || failed.some((f) => f.includes(`.${c}.`));
  return res(cls.every(fails) ? 'proven' : 'unproven', '', { outOfScope, runs: 1, proved: cls.filter(fails), unproven: cls.filter((c) => !fails(c)) });
}

/**
 * The door's words and event fields for doorTests' `prove`. Unproven: one unproven_tests event to the reviewer; in "block"
 * refused unless accept-tests accepted this lane at this head. Never a green, a red or a hold for the lane.
 */
export function proveDoor(root, engine, { lane, target, prove: p, env = process.env }) {
  const mode = proveMode(env);
  const meta = { prove: { mode, ...p }, ...(p.proved.length ? { proved: p.proved } : {}) };
  const oos = p.outOfScope.length ? ` Out of scope (outside engines.${engine}.rules.byName.paths, not run): ${p.outOfScope.join(', ')}.` : '';
  const where = `on ${target} with only its test files, none of its other changes`;
  if (p.result !== 'unproven') return { meta, refused: false, say: `${p.result === 'proven' ? `Its new tests fail without the change (${where}): proven: ${p.proved.join(', ')}.` : p.result === 'not-checked' ? `Its new tests were not checked without the change (${p.why}): not proven, not refused.` : ''}${oos}`.trim() };
  const rec = readJson(acceptFile(root, engine))?.[lane.task];
  const acc = mode === 'block' && rec?.head === lane.head ? rec : null;
  const refused = mode === 'block' && !acc;
  const line = `These new tests also pass without the change: ${p.unproven.join(', ')} (${where}).${p.proved.length ? ` Proven: ${p.proved.join(', ')}.` : ''}${oos}`;
  try { emitEvent({ type: `task.train.${engine}.unproven_tests`, agent: `${engine}-train`, task: lane.task, to: 'reviewer', status: refused ? 'blocked' : 'warn', msg: `${lane.task}: ${line}`.slice(0, 600), meta: { engine, mode, head: lane.head, unproven: p.unproven, ...(acc ? { accepted: { by: acc.by, at: acc.at } } : {}) } }); } catch { /* the message says it */ }
  return { meta, refused, say: refused ? `${line} Make them fail without the change, or a person or the overseer accepts them for this head: node harness/queue-compile.mjs accept-tests --engine ${engine} --task ${lane.task} --head ${lane.head} --by <name> --why "<text>".` : acc ? `${line} Accepted for ${short(lane.head)} by ${acc.by}: ${acc.why}.` : line };
}

/** `accept-tests`: a person or the overseer accepts a lane's unproven new tests for one head (logged); refused for any other agent shell. */
export function acceptUnproven(root, { engine = 'unity', task = '', head = '', by = '', why = '', env = process.env } = {}) {
  const who = String(by || '').trim().slice(0, 60); const reason = String(why || '').trim().slice(0, 300);
  if (!who || !reason || !/^[A-Za-z][\w-]*$/.test(engine) || !/^[A-Za-z][\w.-]*$/.test(task) || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head)) return { ok: false, message: 'Usage: node harness/queue-compile.mjs accept-tests --engine <x> --task <ID> --head <full sha> --by <name> --why "<text>"' };
  const o = readOverseer(root).agent || '';
  const self = String(env.STUDIO_LOCK_OWNER || env.STUDIO_AGENT || '').trim();
  const overseer = Boolean(o) && [who, self].every((x) => x.toLowerCase() === o.toLowerCase()) && /^(overseer)?$/i.test(String(env.STUDIO_ROLE || '').trim());
  if (asCaller(null, env) === 'agent' && !overseer) return { ok: false, message: `Refused: an agent shell can't accept tests that pass without the change; a person or the overseer${o ? ` (${o}, with STUDIO_LOCK_OWNER=${o})` : ''} can.` };
  put(acceptFile(root, engine), { ...(readJson(acceptFile(root, engine)) || {}), [task]: { head, by: who, why: reason, at: new Date().toISOString() } });
  logDecision({ action: 'accept unproven tests', subject: `${task} at ${short(head)}`, by: who, as: asCaller(null, env), why: reason, evidence: `its new ${engine} tests pass without the change (STUDIO_PROVE_TEST block)`, root });
  return { ok: true, message: `${task}'s new tests are accepted at ${short(head)} (logged as a decision): task done ${task} --train again. A new head needs a new acceptance.` };
}

/**
 * Crowded files: those `mine` (null: any) holds that `min` or more of `lanes` change too, leaving out merge.union/newer
 * files and rules.ignore. { file: [task] }, the 5 most shared.
 */
export function crowdedFiles(repo, tip, mine, lanes, { union = [], ignore = [], min = 2 } = {}) {
  const by = new Map();
  const globs = union.map((x) => x?.file || x);
  for (const l of lanes) {
    const skip = (f) => (mine && !mine.includes(f)) || matchAny(f, globs) || ignore.some((p) => f === p || f.startsWith(`${p}/`));
    for (const f of (ownPaths(repo, tip, l.head) || []).filter((x) => !skip(x))) by.set(f, [...(by.get(f) || []), l.task]);
  }
  return Object.fromEntries([...by].filter(([, t]) => t.length >= min).sort((a, b) => b[1].length - a[1].length).slice(0, 5));
}
export const crowdedSay = (c) => `Crowded files (lanes already queued change them too; a merge conflict is likely): ${Object.entries(c).map(([f, t]) => `${f} (${t.join(', ')})`).join('; ')}.`;

/** The lane's last door record ({ task, verdict, notJudged }) when its own tests were not judged in full, else null. */
export const doorMissed = (root, engine, task) => {
  const r = (readJson(testsFile(root, engine)) || []).filter((x) => x.task === task).pop();
  return r && ['partial', 'not-run'].includes(r.verdict) ? { task, verdict: r.verdict, why: [...new Set((r.notJudged || []).map((m) => m.why))].join('; ') } : null;
};

/** The digest's line: the door's own-tests verdicts of the last 24 h and the land reds on classes it did not judge. */
export function doorDigestLine(ev, now = Date.now()) {
  const rec = ev.filter((e) => (Date.parse(e.ts) || 0) >= now - 864e5 && /^task\.train\.[^.]+\.(queue_tests|red)$/.test(e.type || ''));
  const q = rec.filter((e) => e.type.endsWith('queue_tests')); const k = rec.filter((e) => e.meta?.doorMissed?.length).length;
  const n = (v) => q.filter((e) => e.meta?.verdict === v).length;
  if (!q.length && !k) return '';
  const why = {}; for (const e of q) for (const m of e.meta?.notJudged || []) why[m.why] = (why[m.why] || 0) + 1;
  const top = Object.entries(why).sort((a, b) => b[1] - a[1])[0];
  const pv = (r) => q.filter((e) => e.meta?.prove?.result === r).length;
  return `Own tests at the queue door: ${n('pass')} judged in full, ${n('partial')} partial, ${n('not-run')} not run${top ? ` (top reason: ${String(top[0]).slice(0, 70)})` : ''}; ${k} land red${k === 1 ? '' : 's'} on classes the door did not judge.${q.some((e) => e.meta?.prove) ? ` Its new tests at hand-in: ${pv('proven')} proven, ${pv('unproven')} not proven, ${pv('not-checked')} not checked.` : ''}`;
}

/** `train status`: the last verdicts of the lanes' own tests at the door, and the files 3 or more queued lanes change. */
export function queueTestsLines(root, engine, { repo, tip, lanes = [], union = [], ignore = [] } = {}) {
  const last = readJson(testsFile(root, engine)) || [];
  const c = repo && tip ? crowdedFiles(repo, tip, null, lanes, { union, ignore, min: 3 }) : {};
  return [...(last.length ? [`Own tests with the queue at hand-in (last ${Math.min(5, last.length)}): ${last.slice(-5).map((x) => `${x.task} ${x.verdict}${x.with?.length ? ` (with ${x.with.join(', ')})` : ''}`).join('; ')}.`] : []),
    ...(Object.keys(c).length ? [`Crowded in the queue: ${Object.entries(c).map(([f, t]) => `${f} (${t.join(', ')})`).join('; ')}.`] : [])];
}

// ---- after a landing: the waiting set compiled together once, off the train's path ----

const liveState = (st) => Boolean(st?.pid) && st.state === 'running' && pidAlive(st.pid, st.identity);
const waitingSet = (ut, root, engine, q) => { const w = ut.waitingOnTarget(root, engine, q); return q.filter((e) => !e.tag && !e.alone && !w.has(e.task) && !heldAt(root, e.task)); };

/** After a train landed: start the child when the waiting set was not compiled on this target yet. The reason, or ''. */
export async function recheckStart(root, engine = 'unity', { env = process.env } = {}) {
  const ut = await import('./unity-train.mjs');
  const s = ut.unityTrainSettings(root, engine);
  if (s.error || !queueCompileOn(s.cfg) || !compileSearchOf(s.cfg)) return '';
  const set = waitingSet(ut, root, engine, ut.readUnityQueue(root, engine));
  const st = readJson(stateFile(root, engine));
  const tip = headOf(s.repo, s.target);
  if (!set.length || liveState(st) || (st?.target === tip && st.tasks?.join() === set.map((e) => e.task).join())) return '';
  const c = spawn(process.execPath, [SELF, 'recheck', engine, root], { cwd: root, env, detached: true, stdio: 'ignore', windowsHide: true });
  c.on('error', () => {}); c.unref();
  put(stateFile(root, engine), { state: 'running', pid: c.pid, at: new Date().toISOString(), target: tip, tasks: set.map((e) => e.task), out: [] });
  return `the ${set.length} waiting lane(s) are compiled together on ${s.target} at ${short(tip)} (pid ${c.pid})`;
}

/**
 * The waiting set (untagged, not alone, not waiting for the target) compiled together on the target as it is now (the
 * train's compile search). Each lane left is the newest of a set that does not compile: it is taken out and handed back
 * (handBack(lane, note, { cause: 'queue-compile' })), unless a train runs. { handed: [{ task, with }], runs, why }.
 */
export async function recheckQueue(root, engine = 'unity', { by = `${engine}-train`, handBack = null, env = process.env } = {}) {
  const ut = await import('./unity-train.mjs');
  const s = ut.unityTrainSettings(root, engine);
  const res = { handed: [], runs: 0, why: '' };
  const cc = s.error ? null : compileSearchOf(s.cfg);
  if (!cc || !queueCompileOn(s.cfg)) return { ...res, why: s.error ? s.message : `no queue compile for engines.${engine}` };
  const tip = headOf(s.repo, s.target);
  const lanes = waitingSet(ut, root, engine, ut.readUnityQueue(root, engine)).map((e) => ({ ...e, head: headOf(s.repo, e.branch) || e.head }));
  const st = { state: 'running', pid: process.pid, identity: selfIdentity(), at: new Date().toISOString(), target: tip, tasks: lanes.map((l) => l.task), out: [] };
  const save = (x) => { Object.assign(st, x); try { put(stateFile(root, engine), st); } catch { /* the event says it */ } };
  const done = (why) => { save({ state: 'done', why, runs: res.runs, end: new Date().toISOString() }); return { ...res, why }; };
  if (!lanes.length) return done('no lane waits');
  if (ut.runningUnityTrain(root, engine)) return done('a train runs: it compiles its own batch');
  save({});
  const maxMin = maxMinOf(s.cfg);
  let end = null;
  const rules = (() => { try { return rulesConfig(engine, { root, env, repo: s.repo, ref: s.target }); } catch { return null; } })();
  const rn = runner({ root, engine, repo: s.repo, cc, rules, env, id: 'queue-recheck', by: `the queue compile at ${short(tip)}`, until: () => end, why: () => `engines.${engine}.queueCompileMaxMin, ${maxMin} min` });
  const chain = (t, ls) => ut.chainOnTarget(s.repo, t, ls, 'queue-compile', engine, { union: ut.unionOf(s.cfg) });
  const cs = compileSearch({ repo: s.repo, tip, lanes, chain, at: (sha) => { const r = rn.at(sha); end = end ?? Date.now() + maxMin * 60000; return r; }, maxRuns: 99 });
  res.runs = rn.runs;
  if (cs.targetRed) return done(`not judged: ${cs.why}`);
  const L = s.target;
  for (const x of cs.left) {
    if (ut.runningUnityTrain(root, engine)) { res.why = 'a train started: it judges the rest'; break; }
    const e = ut.readUnityQueue(root, engine).find((q) => q.task === x.lane.task);
    if (!e || (headOf(s.repo, e.branch) || e.head) !== x.lane.head) continue;
    const words = ut.noCompileText(x, { target: L, engine, cc, where: 'queued ahead of it' });
    const note = `Not landed: once ${L} moved to ${short(tip)}, the waiting lanes were compiled together (the queue compile) and ${x.lane.task} ${words}`;
    ut.dequeueUnity(root, x.lane.task, engine);
    try { emitEvent({ type: `task.train.${engine}.dropped`, agent: by, task: x.lane.task, to: e.agent || undefined, status: 'blocked', track: `engine:${engine}`, msg: `queue compile: ${x.lane.task} handed back: it does not compile ${x.with.length ? `with ${tasksOf(x.with)}` : `on ${L}`} (the newest of them)`.slice(0, 600), meta: { check: 'queue-compile', cause: 'queue-compile', head: x.lane.head, engine, target: tip, with: x.with.map((l) => l.task), files: (x.files || []).slice(0, 10) } }); } catch { /* the state file says it */ }
    try { await handBack?.({ ...e, head: x.lane.head }, note, { cause: 'queue-compile' }); } catch { /* the event and the state stand */ }
    res.handed.push({ task: x.lane.task, with: x.with.map((l) => l.task) });
    st.out.push({ task: x.lane.task, with: x.with.map((l) => l.task), at: new Date().toISOString() });
  }
  return done(res.why || cs.why);
}

/** One line for `train status`: the combined compile running, or the lane(s) it took out on the target as it is. '' else. */
export function queueCompileLine(root, engine = 'unity', tip = null) {
  const st = readJson(stateFile(root, engine));
  if (!st) return '';
  if (liveState(st)) return `Compiling the ${st.tasks?.length || 0} waiting lane(s) together on the target at ${short(st.target)} (since ${Math.round((Date.now() - Date.parse(st.at)) / 60000)} min, pid ${st.pid}): a clash takes the newest lane out.`;
  if (!st.out?.length || (tip && st.target !== tip)) return '';
  return `The queue compile on the target at ${short(st.target)} took ${st.out.map((o) => `${o.task} out (it does not compile with ${o.with.join(', ') || 'the target'})`).join('; ')}, at ${String(st.end || st.at).slice(11, 16)} UTC; handed back with cause queue-compile.`;
}

const cli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF);
if (cli && process.argv[2] === 'accept-tests') {
  const a = process.argv.slice(3); const fl = (k) => { const i = a.indexOf(`--${k}`); return i >= 0 ? String(a[i + 1] || '') : ''; };
  const r = acceptUnproven(mainRoot(), { engine: fl('engine') || 'unity', task: fl('task'), head: fl('head'), by: fl('by'), why: fl('why') });
  console[r.ok ? 'log' : 'error'](r.message); process.exit(r.ok ? 0 : 1);
}
if (cli && process.argv[2] === 'recheck') {
  const [engine = 'unity', root = process.cwd()] = process.argv.slice(3);
  const handBack = async (lane, note, o) => (await import('./task.mjs')).pauseTask(lane.task, lane.agent, note, { force: true, handBackCause: o?.cause });
  recheckQueue(root, engine, { handBack }).then(() => process.exit(0), () => process.exit(1));
}
