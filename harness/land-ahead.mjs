/**
 * harness/land-ahead.mjs — 3.10 (l): the next batch's land run on the second gate while this train's land run runs
 * (engines.<x>.landAhead, off by default; docs/LAND-AHEAD.md). The train starts a detached child for the lanes the next
 * train would take, merged on this batch's merged head. It waits until this land run holds its machine:heavy slot, then
 * runs gate 2's land command as a probe (STUDIO_LAND_PROBE=1: it lands nothing); free RAM under the floor ends it. The
 * train ends it with its process tree unless this land run landed the batch's tree unchanged. The next train uses a green
 * result only for the very tree it lands (tree id, what the land script is told, the engine settings): its land command
 * is told STUDIO_LAND_VERIFIED=<tree id> and may land without its tests. A red one judges no lane.
 * Files in .studio/engine: <x>-land-ahead.json (the train's), -out.json (the child's), -job.json, -revoked.json.
 *   node harness/land-ahead.mjs <job file>   (the child; the train starts it)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readJson, writeAtomic } from './fsafe.mjs';
import { emitEvent } from './event.mjs';
import { heavyHolders, holderLive, floorFree, killHolderTree } from './heavy.mjs';
import { machineProfile } from './heavy-budget.mjs';
import { selfIdentity, pidAlive } from './proc-identity.mjs';
import { gateConfig, parallelUse, runGateChild } from './engine-gates.mjs';
import { diskBudget } from './machine.mjs';
import { gitMax64 as git, stdoutOf as out, short8 as short } from './helpers.mjs';

const SELF = fileURLToPath(import.meta.url);
const fileOf = (root, engine, k) => path.join(root, '.studio', 'engine', `${engine}-land-ahead${k}.json`);
const put = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); writeAtomic(f, `${JSON.stringify(v, null, 2)}\n`); };
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const treeOf = (repo, c) => (c ? out(git(repo, 'rev-parse', '--verify', '--quiet', `${c}^{tree}`)) : '');
const live = (m, o) => Boolean(m?.pid) && pidAlive(m.pid, o?.pid === m.pid ? o.identity : undefined) && holderLive({ pid: m.pid, at: Date.now() });
const refOf = (engine, train) => `${engine}-ahead/${train}`;
const dropRef = (repo, engine, train) => { try { git(repo, 'update-ref', '-d', `refs/heads/${refOf(engine, train)}`); } catch { /* gone */ } };
const tell = (engine, m, outcome, why = '') => { try { emitEvent({ type: `task.train.${engine}.land_ahead`, agent: `${engine}-train`, track: `engine:${engine}`, status: ['ended', 'red', 'error', 'tree-differs'].includes(outcome) ? 'warn' : 'ok', msg: `the land run ahead of ${(m.tasks || []).join(', ')} on gate 2: ${outcome}${why ? ` (${why})` : ''}`.slice(0, 600), meta: { train: m.train, engine, tasks: m.tasks, tree: m.tree || null, outcome, why: String(why).slice(0, 300) } }); } catch { /* the log says it */ } };
const clear = (root, engine) => { for (const k of ['', '-out', '-job']) { try { fs.rmSync(fileOf(root, engine, k), { force: true }); } catch { /* gone */ } } };

/** What the harness tells a land script about which tests to run: the part of a land run's inputs outside the tree. */
const TOLD = ['STUDIO_RULES_GREEN', 'STUDIO_RULES_MODE', 'STUDIO_PLAY_MODE', 'STUDIO_PLAY_FILTER', 'STUDIO_UNITY_PLAYMODE_ARGS', 'STUDIO_UNITY_EDITMODE_ARGS', 'STUDIO_LAND_KNOWN_RED', 'STUDIO_LAND_FULL', 'STUDIO_LAND_PART', 'STUDIO_LAND_ONLY', 'STUDIO_LAND_RETRY', 'STUDIO_LAND_RETRY_STAGE', 'STUDIO_LAND_RETRY_TESTS', 'STUDIO_LAND_RETRY_TESTS_EDIT', 'STUDIO_LAND_RETRY_TESTS_PLAY'];
// Shortcuts: a run NOT told one of these ran at least as much as a run told it.
const SHORTCUTS = new Set(['STUDIO_RULES_GREEN', 'STUDIO_RULES_MODE', 'STUDIO_LAND_KNOWN_RED', 'STUDIO_UNITY_EDITMODE_ARGS']);
const toldOf = (env = {}) => Object.fromEntries(TOLD.filter((k) => String(env[k] ?? '') !== '').map((k) => [k, String(env[k])]));

/** '' when the ahead run was told no fewer tests than this land run would be (a full play stage covers any), else why not. */
function toldCovers(ahead = {}, mine = {}) {
  const play = (k) => k.startsWith('STUDIO_PLAY_') || k === 'STUDIO_UNITY_PLAYMODE_ARGS';
  const fullPlay = ahead.STUDIO_PLAY_MODE === 'full' && !ahead.STUDIO_PLAY_FILTER && !ahead.STUDIO_UNITY_PLAYMODE_ARGS;
  for (const k of TOLD) {
    const a = ahead[k] ?? ''; const b = mine[k] ?? '';
    if (a === b || (a === '' && SHORTCUTS.has(k)) || (fullPlay && play(k))) continue;
    return `it was told ${k}=${a || '(unset)'}, this land run ${b || '(unset)'}`;
  }
  return '';
}

/** The engine settings that are not one gate's own (land command, folders) nor this switch: one print. */
function settingsPrint(cfg = {}) {
  const keep = Object.keys(cfg || {}).filter((k) => !['land', 'landMany', 'cwd', 'gateWorktree', 'folder', 'gates', 'landAhead'].includes(k)).sort();
  return crypto.createHash('sha1').update(JSON.stringify(keep.map((k) => [k, cfg[k]]))).digest('hex').slice(0, 16);
}

/** Should the train say anything about it: the switch is on or a second gate is configured. */
export const landAheadAsked = (cfg = {}) => cfg?.landAhead === true || Boolean(gateConfig(cfg, 2));

/**
 * May the train start it now? { ok, why }. The switch, parallelUse's tests (a second gate, the probe record, no outer heavy
 * hold, two engine runs admitted, free RAM for two), the disk budget on the second gate's drive, and no revoke record.
 */
export function landAheadUse({ root, engine, cfg = {}, admit = null, probeOk = false, env = process.env, disk = null } = {}) {
  if (cfg?.landAhead !== true) return { ok: false, why: `it is off (studio/game.json engines.${engine}.landAhead)` };
  const rv = readJson(fileOf(root, engine, '-revoked'));
  if (rv) return { ok: false, why: `the land script landed another tree than the verified one (${String(rv.at || '').slice(0, 16)}): off until a person removes .studio/engine/${engine}-land-ahead-revoked.json` };
  const p = parallelUse({ state: { on: true }, cfg, probeOk, admit, env });
  if (!p.ok) return p;
  const g2 = gateConfig(cfg, 2);
  const d = disk || diskBudget({ root: path.resolve(root, g2.gateWorktree || g2.cwd || '.'), env });
  return d.low ? { ok: false, why: `the second gate's drive: ${d.why}` } : { ok: true, why: '' };
}

/** End the child with its whole process tree (the land command's own process group too) and forget it; one event. */
async function endIt(root, engine, m, o, why) {
  if (live(m, o)) { try { killHolderTree({ pid: m.pid, identity: o?.pid === m.pid ? o.identity : undefined }); } catch { /* it ends at its time limit */ } }
  dropRef(m.repo, engine, m.train);
  tell(engine, m, 'ended', why);
  clear(root, engine);
}

/** Start the child for `lanes` merged on `aHead` (their merged head is `next`), told `told`. The record, after one log line. */
export async function landAheadStart({ root, engine, repo, target, aHead, next, lanes, cfg, told, many, train, landLabel, env = process.env, log = () => {} }) {
  const old = readJson(fileOf(root, engine, ''));
  if (old) await endIt(root, engine, old, readJson(fileOf(root, engine, '-out')), 'a newer train starts its own');
  const job = { root, engine, repo, target, next, told, many: Boolean(many), train, landLabel, tasks: lanes.map((l) => l.task), limitMin: Number(gateConfig(cfg, 2)?.timeoutMin) || Number(cfg.timeoutMin) || 120 };
  put(fileOf(root, engine, '-job'), job);
  // Detached on every system: it must outlive the train's process, and its group is what endIt ends.
  const c = spawn(process.execPath, [SELF, fileOf(root, engine, '-job')], { cwd: root, env, detached: true, stdio: 'ignore', windowsHide: true });
  c.on('error', () => {}); c.unref();
  const m = { train, pid: c.pid, repo, tasks: job.tasks, heads: lanes.map((l) => l.head), aHead, next, tree: treeOf(repo, next), told, settings: settingsPrint(cfg), at: new Date().toISOString() };
  put(fileOf(root, engine, ''), m);
  log(`of ${m.tasks.join(', ')} on gate 2 (${target} + this batch + them, tree ${short(m.tree)}) waits for this land run to hold the machine (pid ${c.pid})`);
  return m;
}

/** The train's verdict once its land run answered: keep (it landed the batch's tree unchanged) or end it. Log lines. */
export async function landAheadVerdict(root, engine, { keep, why = '' }) {
  const m = readJson(fileOf(root, engine, ''));
  if (!m || m.verdict) return [];
  const o = readJson(fileOf(root, engine, '-out')) || {};
  if (!keep) { await endIt(root, engine, m, o, why); return [`was ended: ${why}; nothing of it is used`]; }
  put(fileOf(root, engine, ''), { ...m, verdict: 'kept' });
  tell(engine, m, 'kept');
  if (o.state !== 'done') return ['goes on: this land run landed the batch unchanged; the next train takes its result'];
  return [o.status === 'pass' ? `ended green: the next train lands ${m.tasks.join(', ')} on it, if it lands this tree` : `${o.status === 'ended' ? `was ended (${o.why || 'no reason kept'})` : `ended ${o.status}`} (it judges no lane; the next train lands them itself)${o.failures?.length ? `; failing there: ${o.failures.slice(0, 3).join(', ')}` : ''}`];
}

/**
 * The next train, before the land run of `head` (its group merged on the target): a kept, green land run ahead of exactly
 * this tree, told no fewer tests, with the same engine settings. One still running for it is waited for. Anything else
 * is ended. { tree, head, minutes, train } or null.
 */
export async function landAheadFor(root, engine, { train, repo, head, told = {}, cfg = {}, log = () => {} }) {
  const m = readJson(fileOf(root, engine, ''));
  if (!m || m.train === train) return null;
  let o = readJson(fileOf(root, engine, '-out')) || {};
  const tree = treeOf(repo, head);
  const no = m.verdict !== 'kept' ? 'its train ended before its land run answered'
    : tree !== m.tree ? `this land run lands another tree (${short(tree) || 'none'}, not ${short(m.tree)})`
      : settingsPrint(cfg) !== m.settings ? `engines.${engine} changed since it started`
        : toldCovers(m.told, toldOf(told)) || (live(m, o) && o.state !== 'running' ? 'it had not started: this train runs its own land run' : '');
  if (no) { if (live(m, o) || o.state) log(`of train ${m.train} is not used: ${no}`); await endIt(root, engine, m, o, no); return null; }
  if (live(m, o)) log(`of train ${m.train} still runs for this tree on gate 2: this train waits for it instead of running the same tests`);
  const limit = (Number(readJson(fileOf(root, engine, '-job'))?.limitMin) || 120) * 60000 + 10 * 60000;
  while (live(m, o) && o.state !== 'done' && Date.now() - Date.parse(m.at) < limit) { await pause(250); o = readJson(fileOf(root, engine, '-out')) || {}; }
  if (o.state !== 'done' || o.status !== 'pass') {
    const said = o.state !== 'done' ? 'it did not finish in time' : `it was ${o.status}${o.why ? ` (${String(o.why).split('\n')[0]})` : ''}${o.failures?.length ? `; failing there: ${o.failures.slice(0, 3).join(', ')}` : ''}`;
    log(`of train ${m.train} is not used: ${said}; this train runs its own land run`);
    await endIt(root, engine, m, o, said);
    return null;
  }
  return { tree, head, minutes: Math.round((Number(o.ms) || 0) / 6000) / 10, train: m.train };
}

/**
 * After the land command landed a verified tree: the landed tree must be that tree (else the land script is not trusted
 * with it again until a person says so). The record is used up. The log line.
 */
export function landAheadLanded(root, engine, { used, r, repo, newTip }) {
  const m = readJson(fileOf(root, engine, '')) || { train: used.train, tasks: [] };
  clear(root, engine);
  const got = treeOf(repo, newTip);
  if (got !== used.tree) {
    const why = `the landed tree ${short(got)} is not the verified tree ${short(used.tree)}`;
    put(fileOf(root, engine, '-revoked'), { at: new Date().toISOString(), why, train: used.train });
    tell(engine, m, 'tree-differs', why);
    return `the land script was told STUDIO_LAND_VERIFIED and ${why}: the land run ahead is off until a person removes .studio/engine/${engine}-land-ahead-revoked.json (docs/LAND-AHEAD.md)`;
  }
  const text = (() => { try { return fs.readFileSync(path.join(root, r.log || ''), 'utf8'); } catch { return ''; } })();
  tell(engine, m, 'used', `tree ${short(got)}`);
  if (!/^\[land-verified\] honoured\b/m.test(text)) return `landed the tree verified ahead on gate 2, but the land script did not say "[land-verified] honoured": it ran its own tests, no time saved (docs/LAND-AHEAD.md)`;
  return `landed on the land run done ahead on gate 2 (${Math.max(0, Math.round((used.minutes - (Number(r.ms) || 0) / 60000) * 10) / 10)} min saved)`;
}

/** `train cancel`: the land run ahead ends with the train. */
export async function landAheadEnd(root, engine, why) {
  const m = readJson(fileOf(root, engine, ''));
  if (m) await endIt(root, engine, m, readJson(fileOf(root, engine, '-out')), why);
}

/** The line for `train status`, or ''. */
export function landAheadLine(root, engine, now = Date.now()) {
  const m = readJson(fileOf(root, engine, ''));
  if (!m) return '';
  const o = readJson(fileOf(root, engine, '-out')) || {};
  const min = (at) => Math.round((now - Date.parse(at || m.at)) / 60000);
  if (o.state === 'done') return `Landed ahead on gate 2: ${m.tasks.join(', ')}, ${o.status === 'pass' ? `green; the next train lands this tree without its tests${m.verdict ? '' : ' if this train lands its batch unchanged'}` : `${o.status} (it judges no lane)`}`;
  if (!live(m, o)) return '';
  return `Landing the next batch ahead on gate 2: ${m.tasks.join(', ')}, ${o.state === 'running' ? `running for ${min(o.startedAt)} min` : `waiting for this land run to hold the machine, since ${min(m.at)} min`}`;
}

async function child(jobFile) {
  const job = readJson(jobFile);
  if (!job) return;
  const { root, engine, repo, train } = job; const env = process.env;
  const o = { pid: process.pid, identity: selfIdentity(), state: 'waiting' };
  const save = (x = {}) => { Object.assign(o, x); put(fileOf(root, engine, '-out'), o); };
  const me = { train, tasks: job.tasks, tree: treeOf(repo, job.next) };
  save();
  const t0 = Date.now(); const poll = Math.max(50, Number(env.STUDIO_HEAVY_POLL_MS) || 1000);
  const verdict = () => readJson(fileOf(root, engine, ''))?.verdict || '';
  while (!verdict() && !heavyHolders(root, { env }).some((h) => h.label === job.landLabel) && Date.now() - t0 < job.limitMin * 60000) await pause(poll);
  if (!verdict() && !heavyHolders(root, { env }).some((h) => h.label === job.landLabel)) return save({ state: 'done', status: 'not-run', why: 'the land run never held the machine' });
  const ref = refOf(engine, train);
  if (git(repo, 'update-ref', `refs/heads/${ref}`, job.next, '').status !== 0) return save({ state: 'done', status: 'error', why: `could not make the ref ${ref}` });
  // The heavy work's floor (STUDIO_HEAVY_RAM_FLOOR_GB, else STUDIO_RAM_FLOOR_GB, 3): under it, this run is the one ended.
  const fl = Number(env.STUDIO_HEAVY_RAM_FLOOR_GB !== undefined && env.STUDIO_HEAVY_RAM_FLOOR_GB !== '' ? env.STUDIO_HEAVY_RAM_FLOOR_GB : env.STUDIO_RAM_FLOOR_GB ?? 3);
  const floorGb = Number.isFinite(fl) ? fl : 3;
  let gateChild = null;
  const watch = setInterval(() => {
    const f = floorFree(floorGb, { env, profile: (() => { try { return machineProfile(root, { env }); } catch { return null; } })() });
    if (!f.low) return;
    clearInterval(watch);
    const why = `free RAM ${f.freeGb} GB fell under the ${floorGb} GB floor while both land runs ran`;
    dropRef(repo, engine, train);
    // Ended first, said second: "ended" in the file means the tree is gone (on Windows listing it takes seconds).
    try { if (gateChild?.pid) killHolderTree({ pid: gateChild.pid }); } catch { /* it ends at its time limit */ }
    save({ state: 'done', status: 'ended', why, ms: Date.now() - (o.startedAt ? Date.parse(o.startedAt) : t0) });
    tell(engine, me, 'ended', why);
  }, poll);
  save({ state: 'running', startedAt: new Date().toISOString() });
  tell(engine, me, 'started');
  const e = { ...env };
  for (const k of [...TOLD, 'STUDIO_LAND_PROBE', 'STUDIO_LAND_VERIFIED']) delete e[k];
  // A probe; no Edit Mode plan (every Edit Mode test runs), so what it ran is no less than what the next land run is told.
  Object.assign(e, job.told, { STUDIO_GATE_PRIORITY: 'landing', STUDIO_LAND_PROBE: '1', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_HEAVY_WAIT_MIN: String(Math.min(Number(env.STUDIO_HEAVY_WAIT_MIN) || 2, 2)) });
  const s0 = Date.now();
  const r = await runGateChild({ root, engine, gate: 2, args: job.many ? ['--branches', ref] : ['--branch', ref], env: e, timeoutMs: job.limitMin * 60000, onChild: (c) => { gateChild = c; } });
  clearInterval(watch);
  dropRef(repo, engine, train);
  if (o.status === 'ended') return;
  const status = ['pass', 'red', 'conflict'].includes(r.status) ? r.status : 'error';
  save({ state: 'done', status, ms: Date.now() - s0, why: String(r.why || '').slice(0, 300), failures: (r.failures || []).slice(0, 10) });
  tell(engine, me, status === 'pass' ? 'green' : status, status === 'pass' ? '' : r.why);
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) child(process.argv[2]).then(() => process.exit(0), () => process.exit(1));
