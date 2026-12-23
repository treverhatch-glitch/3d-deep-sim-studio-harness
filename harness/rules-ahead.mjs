/**
 * harness/rules-ahead.mjs — 2.94: the next batch's rules check, run beside the current land run (engines.<x>.rules.ahead).
 * The train starts it as a detached child just before its land run: the lanes the next train would take, merged on the
 * checked head of this batch. The child waits until the land run holds its machine:heavy slot, starts only while free
 * RAM minus the floor holds what one rules run takes (rules-parts.mjs splitPlan), and runs the batch only. The train
 * ends it with its whole process tree unless the land run landed the batch unchanged; then the next train finds its
 * result, or waits for it when it still runs for the tree that train wants. A red ahead judges no lane. 2.95: with
 * rules.shards each test command starts when its measured peak fits beside the land run (docs/NATIVE-ENGINE.md).
 * Files in .studio/engine: <x>-rules-ahead.json (the train's), -out.json (the child's state and decisions), -job.json (what
 * to run); 2.97: <x>-ahead-last.json (the last outcome: time, train, started, kept, dropped or not started, and why).
 *   node harness/rules-ahead.mjs <job file>   (the child; the train starts it)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { readJson, writeJson as put, sleepMs as sleepSyncMs } from './fsafe.mjs';
import { sleep as pause, short8 as short, engineFileOf } from './helpers.mjs';
import { emitEvent } from './event.mjs';
import { rulesConfig, rulesGate, blameSuspect, testOwners, rulesKey, rulesTimeout, rulesCacheKeys, rulesCacheForget, aheadDropNote, removeCheckout, keptPart, partStats, shardKeysAt } from './engine-rules.mjs';
import { splitPlan, readFreeGb } from './rules-parts.mjs';
import { heavyHolders, aheadFiles, aheadLive as live } from './heavy.mjs';
import { selfIdentity } from './proc-identity.mjs';
import { measuredAdmit, rulesKind, partMemory } from './run-cost.mjs';
import { noteTimeoutFlake } from './engine-flakes.mjs';
import { ownVerdict } from './engine-steps.mjs';
import { slot2Begin } from './slot2.mjs';

const SELF = fileURLToPath(import.meta.url);
const { fileOf, clear, endWith } = aheadFiles('rules-ahead');
/** 2.97: the last outcome, for `rules show`; a check ahead that never started says why. */
const lastFile = engineFileOf('ahead-last.json');
// 2.99 (b): `lent` (the shard greens the last one handed to a train that checked another tree) outlives the next outcome.
// 3.20: `red` (the failing tests of a red check ahead and the lanes tied to them) outlives later outcomes of the same train.
const note = (root, engine, train, outcome, why = '', lent = undefined, red = undefined) => { try { const p = readJson(lastFile(root, engine)); put(lastFile(root, engine), { at: new Date().toISOString(), train, outcome, why: String(why).slice(0, 300), lent: lent ?? p?.lent, red: red ?? (p?.train === train ? p?.red : undefined) }); } catch { /* the log says it */ } };
export const aheadNotStarted = (root, engine, train, why) => note(root, engine, train, 'not-started', why);
export const aheadLast = (root, engine) => readJson(lastFile(root, engine));
const tell = (root, engine, m, outcome, why = '') => { note(root, engine, m.train, outcome, why); try { emitEvent({ type: `task.train.${engine}.rules_ahead`, agent: `${engine}-train`, track: `engine:${engine}`, status: ['dropped', 'kept-red', 'not-started'].includes(outcome) ? 'warn' : 'ok', msg: `the check ahead of ${m.tasks.join(', ')}: ${outcome}${why ? ` (${why})` : ''}`.slice(0, 600), meta: { train: m.train, engine, tasks: m.tasks, head: m.head, tree: m.key, outcome, why: String(why).slice(0, 300) } }); } catch { /* the log says it */ } };

/** Start the child for `lanes` merged on `head` (its merged head is `next`). The record, after one log line. */
export function aheadStart({ root, engine, repo, target, head, next, lanes, cfg, from, extraFrom, train, landLabel, env = process.env, log = () => {} }) {
  const job = { root, engine, repo, target, head, lanes: lanes.map(({ task, branch, head: h }) => ({ task, branch, head: h })), from, extraFrom, train, landLabel };
  for (const k of ['', '-out']) fs.rmSync(fileOf(root, engine, k), { force: true });
  put(fileOf(root, engine, '-job'), job);
  // Detached on every system: on Windows a child that is not detached ends with the train's process, and this one must outlive it.
  const c = spawn(process.execPath, [SELF, fileOf(root, engine, '-job')], { cwd: root, env, detached: true, stdio: 'ignore', windowsHide: true });
  c.on('error', () => {}); c.unref();
  const m = { train, pid: c.pid, tasks: job.lanes.map((l) => l.task), heads: job.lanes.map((l) => l.head), head, next, reads: cfg?.shards?.keep === 'reads', key: rulesKey({ repo, sha: next, cfg }), baseKey: rulesKey({ repo, sha: head, cfg }), at: new Date().toISOString(), told: 0 };
  put(fileOf(root, engine, ''), m);
  slot2Begin({ root, engine, pid: c.pid, train, tasks: m.tasks, worktreePrefix: `rules-${train}-ahead`, env });
  note(root, engine, train, 'started', `${m.tasks.join(', ')} on ${short(head)}`);
  log(`of ${m.tasks.join(', ')} on ${short(head)} waits for this land run to hold the machine, then for free memory (pid ${c.pid})`);
  return m;
}

/** End the child with its process tree and forget what it kept; one event. */
async function endIt(root, engine, m, o, why) {
  if (live(m, o)) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(m.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    // SIGCONT after SIGTERM: a tree slot 2 suspended (harness/slot2.mjs) gets the end at once.
    else { for (const sig of ['SIGTERM', 'SIGCONT']) { try { process.kill(-m.pid, sig); } catch { /* gone */ } } }
    for (const until = Date.now() + 15000; live(m, o) && Date.now() < until;) await pause(100);
    if (live(m, o) && process.platform !== 'win32') { try { process.kill(-m.pid, 'SIGKILL'); } catch { /* gone */ } }
  }
  // 2.96: an exact-tree green it finished stays kept (a fact about that tree); the rest it added is forgotten.
  if (o?.before) { aheadDropNote(root, engine, o.before); rulesCacheForget(root, engine, o.before, { keepTree: true }); }
  // A run ended mid-way leaves its throwaway checkout (runRulesAt's own clean-up did not run).
  const job = readJson(fileOf(root, engine, '-job')); const tmp = path.join(root, '.studio', 'tmp');
  try { for (const d of fs.readdirSync(tmp)) if (job?.repo && d.startsWith(`rules-${m.train}-ahead`)) removeCheckout(job.repo, path.join(tmp, d)); } catch { /* none */ }
  if (o?.state === 'running' || o?.state === 'done') tell(root, engine, m, 'dropped', why); else note(root, engine, m.train, 'dropped', why);
  clear(root, engine);
}

/** The child's decisions not said yet, plus the kept outcome once it is done and its land run landed. */
function news(root, engine, m) {
  const cur = readJson(fileOf(root, engine, '')) || {};
  Object.assign(m, { told: cur.told || 0, toldDone: Boolean(cur.toldDone) });
  const o = readJson(fileOf(root, engine, '-out')) || {};
  const lines = (o.lines || []).slice(m.told || 0);
  if (m.verdict === 'kept' && o.state === 'done' && !m.toldDone) {
    // 2.95: 'partial': it stopped between shards; the shards it finished green are kept, the next train runs the rest.
    const ok = ['pass', 'red', 'partial'].includes(o.status);
    if (!ok) rulesCacheForget(root, engine, o.before);
    tell(root, engine, m, ok ? `kept-${{ pass: 'green', red: 'red', partial: 'partial' }[o.status]}` : 'dropped', o.why);
    lines.push(!ok ? `ended without an answer (${o.why}): nothing of it is kept` : o.status === 'partial' ? `stopped between shards (${o.why}): the shards it finished green are kept for ${m.tasks.join(', ')}; the next train runs the rest` : `ended ${o.status === 'pass' ? 'green' : 'red (it judges no lane; the next train asks the target as before)'}: its result is kept for ${m.tasks.join(', ')}`);
    m.toldDone = true;
  }
  m.told = (o.lines || []).length;
  put(fileOf(root, engine, ''), m);
  return { o, lines };
}

/** The train's verdict once its land run answered: keep (landed unchanged) or end it. Log lines. */
export async function aheadVerdict(root, engine, { keep, why = '' }) {
  const m = readJson(fileOf(root, engine, ''));
  if (!m || m.verdict) return [];
  m.verdict = keep ? 'kept' : 'dropped';
  put(fileOf(root, engine, ''), m);
  const { o, lines } = news(root, engine, m);
  if (o.state === 'not-started') { clear(root, engine); return lines; }
  if (!keep) { await endIt(root, engine, m, o, why); return [...lines, `was ended: ${why}; nothing of it is kept`]; }
  if (o.state !== 'done') note(root, engine, m.train, 'kept', 'the land run landed the batch unchanged; the next train takes its result');
  return o.state === 'done' ? lines : [...lines, 'goes on: this land run landed the batch unchanged; the next train takes its result'];
}

/**
 * The next train, before its own rules check: a check ahead for exactly the tree it wants (key) is waited for while it
 * runs; one whose train ended without a verdict is ended. 2.99 (b): one for another tree is ended too, unless it is kept
 * and its shards are kept by what they read (rules.shards.keep "reads"): then lendTo (3.00; tree { repo, cfg, from,
 * extraFrom, head() } is this train's). { train, waitedMs, status, shards?, admit?, later?, settle? } or null.
 */
export async function aheadFor(root, engine, { key, tree = null, train, log = () => {} }) {
  const m = readJson(fileOf(root, engine, ''));
  if (!m || m.train === train) return null;
  let { o, lines } = news(root, engine, m);
  for (const l of lines) log(`of train ${m.train} ${l}`);
  const want = m.verdict === 'kept' && key() === m.key;
  const lend = !want && m.verdict === 'kept' && m.reads;
  if (lend && o.state !== 'not-started') return lendTo(root, engine, m, o, { train, tree, log });
  if (!want || o.state === 'not-started') {
    if (m.verdict === 'kept' && !live(m, o)) { clear(root, engine); return null; }
    const why = !m.verdict ? 'its train ended before its land run answered' : 'this train checks another tree';
    if (live(m, o)) log(`of train ${m.train} was ended: ${why}`);
    await endIt(root, engine, m, o, why);
    return null;
  }
  const t0 = Date.now();
  const limit = Number(o.limitMs) > 0 ? o.limitMs : 120 * 60000;
  if (live(m, o)) log(`of train ${m.train} still runs for this batch's tree: this train waits for it instead of running the same tests`);
  // Its own runs end at their time limits; this bound is a safety net (the wait for the land run, rules.first, the batch).
  while (live(m, o) && Date.now() - Date.parse(m.at) < 3 * limit + 60000) await pause(200);
  ({ o, lines } = news(root, engine, m));
  for (const l of lines) log(`of train ${m.train} ${l}`);
  if (live(m, o) || o.state !== 'done') { await endIt(root, engine, m, o, 'it did not finish within its time limit'); return null; }
  clear(root, engine);
  note(root, engine, m.train, 'used', `train ${train} took its result: the same tree`);
  return { train: m.train, waitedMs: Date.now() - t0, status: o.status };
}

/**
 * 3.00: a kept check ahead for another tree, with shards kept by what they read. After its land run answered it starts no
 * shard; at most one still runs. Waited for only when that shard's key is the same in this train's tree: the train runs
 * its other shards first (later, admit) and takes that green when it is kept ('kept'); settle() ends it and says how many
 * of its greens this train's tree uses. No shard key the same: it is ended at once. Its finished greens stay either way.
 */
async function lendTo(root, engine, m, o, { train, tree, log }) {
  const job = readJson(fileOf(root, engine, '-job')) || {};
  const keysAt = (sha, from, extraFrom) => { try { return (tree && sha && shardKeysAt({ repo: tree.repo, sha, cfg: tree.cfg, from, extraFrom })) || {}; } catch { return {}; } };
  const mine = keysAt(tree?.head(), tree?.from || [], tree?.extraFrom || []);
  const run = live(m, o) ? String(o.running || '') : '';
  const theirs = run ? keysAt(m.next, job.from || [], job.extraFrom || []) : {};
  const same = run && theirs[run] && theirs[run] === mine[run] && !keptPart(root, engine, mine[run]) ? run : '';
  const t0 = Date.now();
  // Its greens this train's tree uses: the ones it finished (counted now, before this train keeps its own) and the waited one.
  let n = rulesCacheKeys(root, engine).parts.filter((k) => !(o.before?.parts || []).includes(k) && Object.values(mine).includes(k)).length;
  const settle = async (why) => {
    if (live(m, o)) await endIt(root, engine, m, { ...o, before: null }, why); else clear(root, engine);
    const said = `${n} shard green(s) of it went to train ${train}: the shards whose key is the same in that train's tree (${m.tasks.join(', ')} and more)`;
    note(root, engine, m.train, 'lent', said, { to: train, shards: n, at: new Date().toISOString() });
    log(`of train ${m.train} ran for ${m.tasks.join(', ')} only: ${said}`);
    return { train: m.train, waitedMs: Date.now() - t0, status: 'other', shards: n };
  };
  if (!same) {
    const why = run && theirs[run] !== mine[run] ? `its running shard ${run} reads files this train's tree changes: this train would run it again` : 'it runs no shard this train still needs';
    if (live(m, o)) log(`of train ${m.train} was ended at once: ${why}`);
    return settle(why);
  }
  const sec = Number(partStats(root, engine)[same]?.seconds);
  log(`of train ${m.train} runs shard ${same}, whose key is the same in this train's tree: this train runs its other shards now and waits for ${same} only${sec > 0 ? ` (about ${Math.round(sec / 6) / 10} min a run)` : ''}`);
  const limit = Number(o.limitMs) > 0 ? o.limitMs : 120 * 60000;
  const admit = ({ filter }) => {
    if (filter !== same) return true;
    while (live(m, o) && Date.now() - Date.parse(m.at) < 3 * limit + 60000) sleepSyncMs(200);
    if (!keptPart(root, engine, mine[same])) return true;
    n += 1;
    return 'kept';
  };
  let done = null;
  return { train: m.train, status: 'other', waitFor: same, admit, later: [same], settle: async () => { done = done || await settle('this train has its own answer'); return done; } };
}

/** `train cancel`: the check ahead ends with the train. */
export const aheadEnd = endWith((...a) => endIt(...a));

/** 3.20: what a red check ahead said, for its state and `train status`: its failing tests and the lanes tied to them. */
export const aheadRedSay = (red) => `the check ahead of ${red.tasks.join(', ')} was red on ${red.failures.slice(0, 3).join(', ')}${red.failures.length > 3 ? `, +${red.failures.length - 3} more` : ''}; ${red.tied.length ? `most likely tied: ${red.tied.map((t) => `${t.task} (${t.tests.slice(0, 2).join(', ')}${t.rule ? `; ${t.rule}` : ''})`).join(', ')}` : 'no lane is tied to them by the blame rules (it may be the target)'}`;

/** The line for `train status` while it runs, or the last red check ahead (12 h), or ''. */
export function aheadLine(root, engine) {
  const m = readJson(fileOf(root, engine, ''));
  const o = readJson(fileOf(root, engine, '-out')) || {};
  if (!m || !live(m, o) || !['waiting', 'running'].includes(o.state)) { const red = aheadLast(root, engine)?.red; return red?.failures?.length && Date.now() - Date.parse(red.at) < 12 * 3600000 ? `Check ahead red (${String(red.at).slice(0, 16)}, train ${red.train}): ${aheadRedSay(red)}. A person can act before that batch starts.` : ''; }
  return `Checking the next batch ahead: ${m.tasks.join(', ')}, since ${Math.round((Date.now() - Date.parse(m.at)) / 60000)} min${o.state === 'waiting' ? ' (waiting for the land run to hold the machine)' : ''}`;
}

export function aheadTies({ repo, tip, lanes, failures, cfg, tiesOf, train, tasks }) {
  let tied = [];
  try {
    const bs = cfg.blame?.length ? blameSuspect({ repo, tip, lanes, failures, blame: cfg.blame }) : null;
    if (bs?.lane) tied = [{ task: bs.lane.task, tests: bs.tests.slice(0, 5), rule: 'blame' }];
    else if (bs?.tied?.length) tied = bs.tied.map((l) => ({ task: l.task, tests: bs.tests.slice(0, 5), rule: 'blame' }));
    else { const t = tiesOf({ repo, tip, lanes, failures }); tied = [...t.byLane.values()].map((x) => ({ task: x.lane.task, tests: x.tests.slice(0, 5), rule: x.rules.join('+') })); }
  } catch { tied = []; }
  let owners = {};
  try { owners = testOwners({ repo, tip, lanes, failures }); } catch { owners = {}; }
  return { at: new Date().toISOString(), train, tasks, failures: failures.slice(0, 40), tied, owners };
}

async function child(jobFile) {
  const job = readJson(jobFile);
  if (!job) return 1;
  const { root, engine, repo, train } = job; const env = process.env;
  const o = { pid: process.pid, identity: selfIdentity(), state: 'waiting', lines: [] };
  const save = (x = {}, line = '') => { Object.assign(o, x); if (line) o.lines.push(line); put(fileOf(root, engine, '-out'), o); };
  const verdict = () => readJson(fileOf(root, engine, ''))?.verdict || '';
  const cfg = rulesConfig(engine, { root, env, repo, ref: job.target });
  if (!cfg) { tell(root, engine, { train, tasks: job.lanes.map((l) => l.task), head: job.head, key: null }, 'not-started', 'no rules check is configured'); return save({ state: 'not-started' }, 'was not started: no rules check is configured'); }
  // The same time limit as the next train's own check; the wait for the land run counts against it too.
  const limitMs = rulesTimeout(root, engine, cfg, 'full').min * 60000;
  save({ limitMs });
  const t0 = Date.now(); const poll = Math.max(50, Number(env.STUDIO_HEAVY_POLL_MS) || 1000);
  const me = { train, tasks: job.lanes.map((l) => l.task), head: job.head, key: null };
  // 2.95: every way it does not start is an event (not-started, with the reason), so an overseer can count them.
  const notStarted = (why) => { tell(root, engine, me, 'not-started', why); return save({ state: 'not-started' }, `was not started: ${why}`); };
  while (!verdict() && !heavyHolders(root, { env }).some((h) => h.label === job.landLabel) && Date.now() - t0 < limitMs) await pause(poll);
  if (verdict() === 'dropped') return notStarted('the land run ended before it could start');
  // What one rules run takes: rules.focus.splitGb, else its own recent sampled peak, else 4 GB.
  const planOf = (filter) => splitPlan(cfg.focus || {}, { env, memory: partMemory(root, engine, [filter]) });
  const plan = planOf(null);
  const roomNow = () => { const free = readFreeGb(env); return free === null ? null : Math.round((free - plan.floorGb) * 10) / 10; };
  // 2.96 (a): measured admission (studio/game.json machine.admit) beside the land run's remaining growth; undecided: as before.
  const measured = (filter) => measuredAdmit({ root, engine, kind: rulesKind(filter), label: `the rules ${filter || 'run'} ahead`, handGb: Number(cfg.focus?.splitGb) > 0 ? Number(cfg.focus.splitGb) : null, holders: heavyHolders(root, { env }), env });
  const { chainOnTarget, tiesOf } = await import('./unity-train.mjs');
  const gate = (admit) => rulesGate({ engine, repo, tip: job.head, lanes: job.lanes, cfg, from: job.from, extraFrom: job.extraFrom, owe: true, root, id: `${train}-ahead`, env, chain: (t, ls) => chainOnTarget(repo, t, ls, `${train}-ahead`, engine), batchOnly: true, admit });
  let rg;
  let started = 0;
  if (!cfg.shards) {
    const md = measured(null);
    if (md.decided && !md.ok) return notStarted(md.line);
    const room = roomNow();
    if (!md.decided && (room === null || room < plan.gb)) return notStarted(room === null ? 'free RAM is not known' : `free RAM minus the floor is ${room} GB with the land run going, under the ${plan.gb} GB one rules run takes`);
    save({ state: 'running', before: rulesCacheKeys(root, engine) }, `started: ${me.tasks.join(', ')} on ${short(job.head)}, ${md.decided ? md.line : `${room} GB free over the floor (${plan.gb} GB for one rules run)`}`);
    tell(root, engine, me, 'started');
    rg = gate(null);
  } else {
    // Shard by shard: each test command starts when its own measured peak (else the plan's number) fits beside the land run.
    save({ before: rulesCacheKeys(root, engine) });
    const waited = new Set();
    const admit = ({ filter }) => {
      const need = planOf(filter).gb;
      let lack = '';
      for (;;) {
        if (verdict()) return `the land run answered${lack ? ` while ${filter} waited for memory (${lack})` : ''}`;
        const md = measured(filter);
        const room = roomNow();
        if (md.decided ? md.ok : room !== null && room >= need) {
          if (!started++) { save({ state: 'running', running: filter }, `started: ${me.tasks.join(', ')} on ${short(job.head)}, shard by shard; ${filter} first: ${md.decided ? md.line : `${room} GB free over the floor (${need} GB)`}`); tell(root, engine, me, 'started'); }
          else save({ running: filter }, `${filter} starts: ${md.decided ? md.line : `${room} GB free over the floor (${need} GB)`}`);
          return true;
        }
        if (Date.now() - t0 >= limitMs) return `free RAM minus the floor stayed under the ${need} GB ${filter} takes for the time limit`;
        lack = md.decided ? md.line : room === null ? 'free RAM is not known' : `${room} GB free over the floor, ${need} GB needed`;
        if (!waited.has(filter)) { waited.add(filter); save({}, `${filter} waits for memory: ${lack}`); }
        sleepSyncMs(poll);
      }
    };
    rg = gate(admit);
    if (rg.stopped && !started) return notStarted(String(rg.why || '').replace(/^stopped before /, ''));
    if (!started) { save({ state: 'running' }); tell(root, engine, me, 'started'); }
  }
  if (rg.timeoutFlake?.length) save({}, noteTimeoutFlake(root, engine, { tests: rg.timeoutFlake, train, where: 'the check ahead', lanes: me.tasks }));
  // 3.20: red: the failing tests and the lanes the blame rules tie to them (engines.<x>.blame, else tiesOf), in the state and the last outcome.
  const red = rg.ahead === 'red' && rg.failures?.length ? aheadTies({ repo, tip: job.head, lanes: job.lanes, failures: rg.failures, cfg, tiesOf, train, tasks: me.tasks }) : null;
  save({ state: 'done', status: rg.stopped ? 'partial' : rg.ahead || 'error', why: String(rg.why || '').slice(0, 300), ...(red ? { failures: red.failures, tied: red.tied } : {}) }, red ? aheadRedSay(red) : '');
  if (red) { note(root, engine, train, 'red', red.failures.slice(0, 3).join(', '), undefined, red); try { emitEvent({ type: `task.train.${engine}.rules_ahead_red`, agent: `${engine}-train`, to: 'producer', track: `engine:${engine}`, status: 'warn', msg: aheadRedSay(red).slice(0, 600), meta: { train, failures: red.failures.slice(0, 20), tied: red.tied } }); } catch { /* the state has it */ }
    // 3.30: the same task.train.<x>.red as a train's red (stage "ahead"); the train's own rules check acts on it.
    const v = ownVerdict({ tests: red.failures, owners: red.owners, lanes: me.tasks });
    try { emitEvent({ type: `task.train.${engine}.red`, agent: `${engine}-train`, to: 'producer', track: `engine:${engine}`, status: 'warn', msg: `${engine} check ahead red on ${red.failures.slice(0, 3).join(', ')}: ${v.unique ? `every failing test is the own test of ${v.lanes.join(', ')}` : 'not every failing test has an owner in the batch'}`.slice(0, 600), meta: { train, stage: 'ahead', tests: red.failures, owners: red.owners, unique: v.unique, ...(red.owners.capped?.length ? { capped: red.owners.capped } : {}) } }); } catch { /* the state has it */ } }
  const m = readJson(fileOf(root, engine, ''));
  if (m?.verdict === 'kept') news(root, engine, m);
  return 0;
}

if (isMain(import.meta.url)) child(process.argv[2]).then(() => process.exit(0), () => process.exit(1));
