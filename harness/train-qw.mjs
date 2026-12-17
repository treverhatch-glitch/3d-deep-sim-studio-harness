/**
 * harness/train-qw.mjs: the engine train's calls into the queue-shaping and hold modules, kept out of
 * harness/unity-train.mjs so each call there stays one expression. Every switch is engines.<x>.* (false: as before).
 *   laneRank       the pick's rank of each lane from the board: priority, and how many open tasks wait on it (batchPriority)
 *   loneWindow     an overseer window that ended with no decision: the one lane tied to the failing tests (loneOverlapHold)
 *   leftOutHolder  a lane the by-name narrowing leaves out goes on the own-tests hold at once (leftOutHold)
 *   staleStep      a lane queued longer than staleLaneHours is merged with the target and compile-checked before it boards
 * A wrapper that cannot judge says so on the train log (stderr) and leaves the train's own road as it was.
 */
import fs from 'node:fs';
import path from 'node:path';
import { git, stdoutOf as out } from './helpers.mjs';
import { readJson } from './fsafe.mjs';
import { loneOverlapHold } from './lone-overlap.mjs';
import { holdLeftOut } from './train-hold.mjs';
import { staleLanePlan, staleLaneHoursOf, runStaleLane } from './stale-lane.mjs';
import { compileAt } from './engine-compile.mjs';
import { rulesConfig } from './engine-rules.mjs';
import { compileCached, queueCompileOn } from './queue-compile.mjs';
import { status as lockStatus, holderGone } from './lock.mjs';
import { targetMergeCommand } from './engine-tracks.mjs';

const note = (m) => process.stderr.write(`${m}\n`);
let chainBreakers = null;

/**
 * Loads the Line Producer's chain-breaker count for laneRank. A dynamic import: line-producer.mjs reaches the train by a
 * top-level await, so a static import from the train would be a cycle. A load that fails is said; the rank then has
 * priorities only.
 */
export async function rankReady(log = note) {
  if (chainBreakers) return true;
  try { chainBreakers = (await import('./line-producer.mjs')).chainBreakers; return true; } catch (e) {
    log(`[unity-train] the chain-breaker count could not be loaded (${e?.message || e}): the rank has priorities only`);
    return false;
  }
}
const told = new Set();
const once = (log, key, m) => { if (!told.has(key)) { told.add(key); log(m); } };
/** At most this many stale lanes are merged at one train start. */
export const STALE_PER_TRAIN = 2;

/**
 * The rank of each queued lane for batch shaping (harness/batch-shape.mjs shapePick's rankOf), read from the board once:
 * { priority } as the board stores it ('P1' or a number) and { unblocks }: the open tasks that wait on it, directly or
 * down a chain of --after (line-producer.mjs chainBreakers). null (the pick unchanged) when batchPriority is false or
 * the board cannot be read; the latter is said once per train process.
 */
export function laneRank(root, board, cfg = {}, log = note) {
  if (cfg?.batchPriority === false) return null;
  const lists = [board?.inProgress, board?.backlog];
  if (!board || !lists.some(Array.isArray)) {
    once(log, 'no-board', '[unity-train] the board could not be read: the batch has no priority rank (shaped as before)');
    return null;
  }
  const open = lists.flatMap((l) => (Array.isArray(l) ? l : [])).filter((t) => t?.id);
  const done = new Set((Array.isArray(board.done) ? board.done : []).map((t) => t?.id).filter(Boolean));
  const file = path.join(root, 'studio', 'task-holds.json');
  let holds = {};
  if (fs.existsSync(file)) {
    const j = readJson(file);
    if (j && typeof j === 'object') holds = j.tasks || {};
    else once(log, 'no-holds', `[unity-train] ${file} could not be read: no lane counts as unblocking others`);
  }
  if (!chainBreakers) once(log, 'no-chain', '[unity-train] the chain-breaker count is not loaded: the rank has priorities only');
  const waits = new Map(chainBreakers ? chainBreakers(open, holds, done, 1).map((c) => [c.task, c.n]) : []);
  const byId = new Map(open.map((t) => [t.id, t]));
  return (task) => {
    const p = byId.get(task)?.priority;
    return { ...(p !== undefined && p !== null && p !== '' ? { priority: p } : {}), unblocks: waits.get(task) || 0 };
  };
}

/** A failing test's own method name (no parameters, no class), when it is a plain identifier of 3 or more characters. */
const methodOf = (t) => {
  const n = String(t).replace(/\(.*$/s, '').split(/[.+/]/).pop() || '';
  return /^[A-Za-z_][A-Za-z0-9_]{2,}$/.test(n) ? n : '';
};

/**
 * { test: [file] }: the files among each lane's own changed files (`files`, culprit-facts) that name a failing test's
 * method as a whole word at the lane's head. A rules check's red gives bare names and no paths; this is what ties the
 * red to the file that declares the test. One git grep per lane, 40 names and 200 files at most.
 */
export function testFiles({ repo, tests = [], lanes = [], files = {} } = {}) {
  const byName = new Map();
  for (const t of tests.slice(0, 40)) { const n = methodOf(t); if (n) byName.set(n, [...(byName.get(n) || []), t]); }
  const named = {};
  if (!repo || !byName.size) return named;
  const pats = [...byName.keys()].flatMap((n) => ['-e', n]);
  for (const l of lanes) {
    const mine = (files?.[l.task] || []).slice(0, 200);
    if (!l?.head || !mine.length) continue;
    const r = git(repo, 'grep', '-o', '-w', '-F', ...pats, l.head, '--', ...mine);
    const err = String(r.stderr || '').trim().slice(0, 160);
    if (r.status !== 0 && r.status !== 1) throw new Error(`git grep failed at ${String(l.head).slice(0, 10)}: ${err}`);
    for (const line of String(r.stdout || '').split('\n')) {
      const rest = line.slice(l.head.length + 1);
      const k = rest.lastIndexOf(':');
      if (k <= 0) continue;
      for (const t of byName.get(rest.slice(k + 1)) || []) named[t] = [...new Set([...(named[t] || []), rest.slice(0, k)])];
    }
  }
  return named;
}

/**
 * The window's end with no decision: loneOverlapHold over the failing tests, the batch's lanes, their owners and
 * the facts on owners (culprit-facts), with the files the failures name (land runs) and the files that declare the failing
 * tests (testFiles). { hold: [lane], why, say } or null: switched off (loneOverlapHold false, ownTestsRed "hunt"), no lone
 * lane, or not judged (said on the log).
 */
export function loneWindow(cfg = {}, o = {}) {
  const { engine = 'unity', train = null, repo, tests = [], lanes = [], owners = {}, paths = {}, log = note, deps = {} } = o;
  if (cfg?.loneOverlapHold === false || cfg?.ownTestsRed === 'hunt' || !tests.length || !lanes.length) return null;
  try {
    const facts = owners?.facts || {};
    const declared = testFiles({ repo, tests, lanes, files: facts.files || {} });
    const named = { ...declared };
    for (const [t, ps] of Object.entries(paths || {})) named[t] = [...new Set([...(named[t] || []), ...(ps || [])])];
    const input = { tests, lanes: lanes.map((l) => l.task), owners, paths: named, files: facts.files || {},
      namespaces: facts.namespaces || null, flaky: cfg.flakyTests || null };
    const r = loneOverlapHold(input, { engine, train }, deps);
    if (!r) return null;
    const shown = r.files.length ? ` (${r.files.slice(0, 3).join(', ')})` : '';
    const why = `${r.why}${shown}; no decision came in the overseer window, so it is `
      + `held as a decision holds it (engines.${engine}.loneOverlapHold false turns this off)`;
    return { hold: [r.lane], why, say: `hold ${r.lane}, the only lane tied to the failing tests` };
  } catch (e) {
    const m = String(e?.message || e).slice(0, 200);
    log(`[unity-train] ${train}: the lone-overlap hold was not judged (${m}): the narrowing or search goes on`);
    return null;
  }
}

/**
 * engines.<x>.leftOutHold (on): the rules check's onLeftOut. Each lane the by-name narrowing leaves out goes on the hold
 * a lane whose own tests are red gets (train-hold.mjs holdLeftOut, `hold` is unity-train.mjs holdOwnLane), written before
 * the check runs on, so a restart (`train decide --restart`) cannot take it again. null when switched off.
 */
export function leftOutHolder({ root, engine = 'unity', train = null, cfg = {}, hold, log = note, deps = {} } = {}) {
  if (cfg?.leftOutHold === false || typeof hold !== 'function') return null;
  const why = 'the failing tests by name are red with it and green without it (rules check)';
  const holdNow = (task, o) => hold(root, engine, task, o);
  return (lanes = []) => {
    for (const l of lanes) {
      if (!l?.task) continue;
      // holdLeftOut writes the hold before its first await (holdNow is synchronous); one call per lane keeps that true.
      holdLeftOut(root, engine, { train, lanes: [{ task: l.task, head: l.head || null }], why }, { hold: holdNow, ...deps })
        .then((r) => { for (const f of r.failed) log(`[unity-train] ${train}: ${f.task} was not held after the narrowing: ${f.why}`); })
        .catch((e) => log(`[unity-train] ${train}: ${l.task} was not held after the narrowing: ${e?.message || e}`));
    }
  };
}

const same = (a, b) => {
  const f = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  return Boolean(a && b) && f(a) === f(b);
};

/** The engine repo's worktrees as [{ dir, branch }] (branch: refs/heads/<name>, or '' when detached). */
function worktrees(repo) {
  const r = git(repo, 'worktree', 'list', '--porcelain');
  if (r.status !== 0) throw new Error(`git worktree list failed: ${String(r.stderr || '').trim().slice(0, 160)}`);
  const list = [];
  for (const block of String(r.stdout || '').replace(/\r\n/g, '\n').split('\n\n')) {
    const dir = /^worktree (.+)$/m.exec(block)?.[1];
    if (dir) list.push({ dir: path.resolve(dir), branch: /^branch (.+)$/m.exec(block)?.[1] || '' });
  }
  return list;
}

/**
 * Where a stale lane is merged: { dir } its lane folder (.lanes/engine/<task>, on its branch), { throwaway: true } when no
 * worktree has the branch, or { refuse } (checked out elsewhere, or in the main checkout or the gate folder).
 */
function laneTree({ root, repo, gate, lane }) {
  const own = path.join(root, '.lanes', 'engine', String(lane.task));
  const at = worktrees(repo).find((w) => w.branch === `refs/heads/${lane.branch}`);
  if (!at) return { throwaway: true };
  const mainOrGate = [root, repo, gate].some((x) => same(x, at.dir));
  if (mainOrGate) return { refuse: `${lane.branch} is checked out in ${at.dir} (the main checkout or the gate)` };
  return same(at.dir, own) ? { dir: own } : { refuse: `${lane.branch} is checked out in ${at.dir}, not in its lane folder` };
}

/** A live builder session on the task (its task lock held by a session not known to be over): unknown counts as live. */
function sessionLive(task) {
  const s = lockStatus(`task:${task}`);
  return Boolean(s.locked && holderGone(s.lock) !== true);
}

/** The engine's quick compile check ({ command, timeoutMin }), or null when engines.<x>.quickCheck is unset. */
const quickOf = (cfg) => {
  const q = typeof cfg?.quickCheck === 'string' ? cfg.quickCheck.trim() : '';
  return q ? { command: q, timeoutMin: Math.max(1, Number(cfg.quickCheckTimeoutMin) || 30), source: 'quickCheck' } : null;
};

/** The compile check of a merged lane tree: the train's own compile runner (compileAt, kept greens reused). */
function compileCheckOf(ctx, lane, seen) {
  const { root, engine, repo, cfg, target, env, log } = ctx;
  const cmd = quickOf(cfg);
  return (wt) => {
    if (!cmd) { seen.noCheck = true; return { ok: true }; }
    const left = cmd.timeoutMin - (Date.now() - ctx.t0) / 60000;
    if (left <= 0) {
      seen.notJudged = `the stale-lane step used its ${cmd.timeoutMin} min (engines.${engine}.quickCheckTimeoutMin)`;
      return { ok: false, why: seen.notJudged };
    }
    const sha = out(git(wt, 'rev-parse', 'HEAD'));
    let rules = null;
    try { rules = rulesConfig(engine, { root, env, repo, ref: target }); } catch (e) {
      log(`[unity-train] ${engine}: rules settings unread for the stale compile (${e.message}): a full checkout`);
    }
    const limited = { ...cmd, timeoutMin: Math.min(cmd.timeoutMin, left) };
    const run = () => compileAt({ repo, sha, cmd: limited, root, id: `stale-${lane.task}`, engine, rules, env });
    const by = `stale lane ${lane.task}`;
    const r = compileCached({ on: queueCompileOn(cfg), root, engine, repo, sha, command: cmd.command, tasks: [lane.task], by, run });
    if (r.status === 'pass') return { ok: true };
    if (r.status !== 'red') seen.notJudged = r.why || 'the compile check did not run';
    seen.red = r;
    return { ok: false, why: r.why };
  };
}

/** Merge and check one lane in a throwaway worktree; a merged commit moves the branch only if it is still at lane.head. */
function inThrowaway(ctx, lane, deps) {
  const { root, repo, target } = ctx;
  const dir = path.join(root, '.studio', 'tmp', `stale-${String(lane.task).replace(/[^A-Za-z0-9._-]/g, '_')}`);
  const drop = () => {
    git(repo, 'worktree', 'remove', '--force', dir);
    fs.rmSync(dir, { recursive: true, force: true });
    git(repo, 'worktree', 'prune');
  };
  drop();
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const add = git(repo, 'worktree', 'add', '--detach', dir, lane.head);
  const refused = (why) => ({ ok: false, result: 'refused', conflicts: [], why });
  if (add.status !== 0) return refused(`no throwaway worktree: ${String(add.stderr || '').trim().slice(0, 160)}`);
  try {
    const r = runStaleLane({ lane: { ...lane, worktree: dir }, target, mainRoot: repo, engine: ctx.engine }, deps);
    if (r.result !== 'merged' || r.upToDate) return r;
    const head = out(git(dir, 'rev-parse', 'HEAD'));
    const mv = git(repo, 'update-ref', '-m', `stale lane: merged ${target}`, `refs/heads/${lane.branch}`, head, lane.head);
    if (mv.status !== 0) return refused(`${lane.branch} moved meanwhile: the merge is not kept`);
    return { ...r, head };
  } finally { drop(); }
}

/** The hand-back of a stale lane that conflicts with the target or does not compile merged with it, as a formBatch out. */
function staleOut(ctx, p, r, seen) {
  const { target, engine } = ctx;
  const lane = p.lane;
  const fix = `Merge ${target} into ${lane.branch} (${targetMergeCommand(lane.task)}), then task done ${lane.task} --train again.`;
  if (r.result === 'conflict') {
    const list = r.conflicts.slice(0, 8).join(', ');
    const why = `stale: queued ${p.ageH} h ago, it needs a merge with ${target}: ${r.conflicts.length} file(s) conflict (${list}). ${fix}`;
    return { lane, kind: 'conflictTarget', why, files: r.conflicts, opts: { as: 'conflict', evidence: { files: r.conflicts } } };
  }
  const lines = (seen.red?.lines || []).slice(0, 8);
  const why = `stale: queued ${p.ageH} h ago; merged with ${target} it does not compile (engines.${engine}.quickCheck): `
    + `${seen.red?.why || r.why}`
    + `${lines.length ? `\nThe compiler:\n${lines.map((l) => `  ${l}`).join('\n')}` : ''}\n${fix}`;
  const files = seen.red?.files || [];
  return { lane, kind: 'conflictTarget', why, files, opts: { as: 'compile', cause: 'compile', evidence: { files } } };
}

/** One stale lane: merged where it may be, then { out } to hand back, { head } its new head, or {} (left as queued). */
function staleOne(ctx, p) {
  const { root, repo, gate, target, engine, id, log } = ctx;
  const lane = p.lane;
  const say = (m) => log(`[unity-train] ${id}: ${lane.task} (queued ${p.ageH} h ago): ${m}`);
  if (sessionLive(lane.task)) { say(`not merged with ${target}: a builder session holds the task; it boards as queued`); return {}; }
  const where = laneTree({ root, repo, gate, lane });
  if (where.refuse) { say(`not merged with ${target}: ${where.refuse}; it boards as queued`); return {}; }
  const seen = {};
  const deps = { compileCheck: compileCheckOf(ctx, lane, seen), ...(ctx.deps?.signal ? { signal: ctx.deps.signal } : {}) };
  const r = where.dir
    ? { ...runStaleLane({ lane: { ...lane, ageH: p.ageH, worktree: where.dir }, target, mainRoot: repo, engine }, deps), head: null }
    : inThrowaway(ctx, { ...lane, ageH: p.ageH }, deps);
  if (r.result === 'refused') { say(`not merged with ${target}: ${r.why}; it boards as queued`); return {}; }
  const asQueued = (m) => { say(`${m}; it boards as queued`); return {}; };
  if (r.result === 'conflict' && !r.conflicts.length) return asQueued(`the merge with ${target} failed with no conflict named`);
  if (seen.notJudged) return asQueued(`the merge with ${target} is undone, its compile was not judged (${seen.notJudged})`);
  if (!r.ok) {
    say(`handed back: ${r.result === 'conflict' ? 'it conflicts with' : 'it does not compile merged with'} ${target}`);
    return { out: staleOut(ctx, p, r, seen) };
  }
  const head = r.head || out(git(where.dir || repo, 'rev-parse', where.dir ? 'HEAD' : `refs/heads/${lane.branch}`));
  if (r.upToDate) say(`already has ${target}: nothing to merge`);
  else {
    const checked = seen.noCheck ? `; no engines.${engine}.quickCheck: merged only, not compile-checked` : '; it compiles';
    say(`merged with ${target} (${String(lane.head).slice(0, 10)} -> ${head.slice(0, 10)})${checked}`);
  }
  return { head };
}

/**
 * formBatch's stale step (null when off: engines.<x>.staleLaneHours false or 0, or a dry run). It takes the ready lanes
 * ({ task, branch, head, at }), merges at most STALE_PER_TRAIN lanes queued past the limit with the target and returns
 * the outs to hand back (kind conflictTarget, with their own drop options). It changes `ready` in place: a lane handed
 * back leaves it, a merged lane carries its new head. An error is said and leaves the lane as queued.
 */
export function staleStep(px) {
  const cfg = px?.s?.cfg || {};
  const maxAgeH = staleLaneHoursOf(cfg);
  if (!px || px.dryRun || !(maxAgeH > 0)) return null;
  const log = px.log || note;
  const gate = cfg.gateWorktree ? path.resolve(px.repo, cfg.gateWorktree) : null;
  const ctx = { root: px.root, engine: px.engine, id: px.id, repo: px.repo, target: px.target, gate,
    cfg, env: px.env || process.env, log, deps: px.deps, t0: Date.now(), done: new Set() };
  return (ready, now = Date.now()) => {
    const plan = staleLanePlan({ queued: ready.filter((l) => !ctx.done.has(l.task)), now, maxAgeH });
    const outs = [];
    for (const m of plan.merge) {
      const lane = ready.find((l) => l.task === m.task);
      if (!lane || ctx.done.size >= STALE_PER_TRAIN) continue;
      ctx.done.add(lane.task);
      let r = {};
      try { r = staleOne(ctx, { lane, ageH: m.ageH }); } catch (e) {
        const msg = String(e?.message || e).slice(0, 200);
        log(`[unity-train] ${ctx.id}: the stale-lane step for ${lane.task} was not judged (${msg}); it boards as queued`);
      }
      if (r.out) { outs.push(r.out); ready.splice(ready.indexOf(lane), 1); } else if (r.head) lane.head = r.head;
    }
    return outs;
  };
}

/** A test's full name in parts: { name, cls, ns } (cls null when it has no usable class). */
export const testParts = (f) => {
  const parts = String(f).replace(/\(.*$/, '').split('.').map((x) => x.trim()).filter(Boolean);
  const cls = parts.length >= 2 ? parts[parts.length - 2] : null;
  return { name: String(f), cls: cls && /^[A-Za-z_][A-Za-z0-9_]{2,}$/.test(cls) ? cls : null, ns: parts.slice(0, -2).join('.') };
};
