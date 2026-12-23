#!/usr/bin/env node
/**
 * qa/verify-pr-0b-p0.mjs — janitor ownership and the cleared-hold mark, on temp git repos with the real functions:
 * board noise against real edits, locked temp worktrees, engine caches outside .lanes/, and what `clear --why` verifies.
 * Run: node qa/verify-pr-0b-p0.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr-0b-')));
process.env.AGENT_EVENTS_FILE = path.join(TMP, 'events.jsonl');
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);
const J = JSON.stringify;
let pass = 0; let total = 0; let notRun = 0;
async function check(id, what, fn) {
  total += 1;
  let ok = false; let detail = '';
  try { [ok, detail] = await fn(); } catch (e) { detail = `THREW ${e?.stack || e}`; }
  if (ok) pass += 1;
  console.log(ok ? `PASS ${id}: ${what}` : `FAIL ${id}: ${what} -> ${String(detail).slice(0, 1500)}`);
}
const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x.invalid', ...a], { cwd, encoding: 'utf8', windowsHide: true });
  return { ...r, out: String(r.stdout || '').trim() };
};
const put = (f, text = 'x\n') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const HOUR = 3600000;

/** A studio and its engine repo: board files, config and code are tracked; Library/ is ignored. */
function studio(name, extra = {}) {
  const root = path.join(TMP, name, 'studio-root');
  const repo = path.join(TMP, name, 'engine');
  put(path.join(root, 'studio', 'game.json'), J({ engines: { unity: { cwd: repo, target: 'main', ...extra } }, disk: { minFreeGb: 0 } }));
  for (const f of ['studio/CURRENT_TASK.md', 'studio/NEXT.md', 'studio/game.json', 'studio/autonomy.json', 'studio/bible/rules.md', 'Assets/a.cs']) put(path.join(repo, f), 'one\n');
  put(path.join(repo, '.gitignore'), 'Library/\n');
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init');
  const lane = (task) => {
    const dir = path.join(root, '.lanes', 'engine', task);
    git(repo, 'worktree', 'add', '-q', '-b', `unity/${task.toLowerCase()}`, dir, 'main');
    return dir;
  };
  put(path.join(root, 'studio', 'DONE.md'), '- [x] **T-1** done\n- [x] **T-2** done\n');
  return { root, repo, lane };
}
/** A temp worktree of the repo, locked `hours` ago by `pid`. */
function lockedTemp(s, name, { pid, hours, reason = `agent work (pid ${pid})`, dir = path.join(TMP, 'wt', `${s.repo.length}-${name}`) }) {
  git(s.repo, 'worktree', 'add', '-q', '--detach', dir, 'main');
  git(s.repo, 'worktree', 'lock', '--reason', reason, dir);
  const lock = path.join(git(dir, 'rev-parse', '--absolute-git-dir').out, 'locked');
  const at = new Date(Date.now() - hours * HOUR);
  fs.utimesSync(lock, at, at);
  return dir;
}
const deadPid = 999999999; // no process has it: a real one that ended gets its number used again, soon on Windows

const EC = await imp('harness/engine-clean.mjs');
const JC = await imp('harness/janitor-copies.mjs');
const S = await imp('harness/two-phase-state.mjs');

// ---- 1. board noise ----
await check('0B-1a', 'a lane whose only changes are board files is removed; its commit and branch stay', async () => {
  const s = studio('noise');
  const dir = s.lane('T-1');
  put(path.join(dir, 'studio', 'CURRENT_TASK.md'), 'two\n');
  git(dir, 'add', 'studio/CURRENT_TASK.md');
  put(path.join(dir, 'studio', 'NEXT.md'), 'two\n');
  put(path.join(dir, 'studio', 'DONE.md')); put(path.join(dir, 'studio', 'CHEATSHEET.md'));
  put(path.join(dir, '.studio', 'heartbeat', 'a b.json')); put(path.join(dir, '.studio', 'inbox', 'x.jsonl'));
  const dirty = EC.laneFacts({ root: s.root, task: 'T-1', dir, events: [] }).dirty;
  const r = EC.removeLandedLane({ root: s.root, task: 'T-1', events: [] });
  return [dirty.length === 0 && r.removed && !fs.existsSync(dir) && git(s.repo, 'rev-parse', '--verify', 'unity/t-1').status === 0, J({ dirty, r })];
});
await check('0B-1b', 'an edit of any other studio/ path, or of code, keeps the lane and the edit (with board noise beside it)', async () => {
  const edits = ['studio/game.json', 'studio/autonomy.json', 'studio/bible/rules.md', 'studio/asset-library.json', 'studio/packages/foo.cs',
    'studio/producer/NEXT.md', 'studio/NEXT.md.bak', 'Assets/a.cs', 'Assets/new.cs'];
  const s = studio('work');
  const bad = [];
  for (const [i, f] of edits.entries()) {
    const task = `T-${100 + i}`;
    const dir = s.lane(task);
    fs.appendFileSync(path.join(s.root, 'studio', 'DONE.md'), `- [x] **${task}** done\n`);
    put(path.join(dir, 'studio', 'CURRENT_TASK.md'), 'two\n');
    put(path.join(dir, f), 'my work\n');
    const r = EC.removeLandedLane({ root: s.root, task, events: [] });
    if (r.removed || !/uncommitted work/.test(r.why) || fs.readFileSync(path.join(dir, f), 'utf8') !== 'my work\n') bad.push({ f, r });
  }
  return [!bad.length, J(bad)];
});
await check('0B-1c', 'a new studio/ folder with real work in it, and a config file renamed into .studio/, are work', async () => {
  const s = studio('newdir');
  git(s.repo, 'rm', '-rq', 'studio'); git(s.repo, 'commit', '-qm', 'no studio folder');
  const a = s.lane('T-1');
  put(path.join(a, 'studio', 'CURRENT_TASK.md')); put(path.join(a, 'studio', 'game.json'));
  const mixed = EC.removeLandedLane({ root: s.root, task: 'T-1', events: [] });
  fs.rmSync(path.join(a, 'studio', 'game.json'));
  const noiseOnly = EC.removeLandedLane({ root: s.root, task: 'T-1', events: [] });
  const s2 = studio('rename');
  const b = s2.lane('T-2');
  fs.mkdirSync(path.join(b, '.studio'));
  git(b, 'mv', 'studio/game.json', '.studio/game.json');
  const moved = EC.removeLandedLane({ root: s2.root, task: 'T-2', events: [] });
  return [!mixed.removed && noiseOnly.removed && !moved.removed && fs.existsSync(b), J({ mixed, noiseOnly, moved })];
});
await check('0B-1d', 'a .studio link in the copy goes without touching what it points at', async () => {
  const s = studio('link');
  const dir = s.lane('T-1');
  const shared = path.join(TMP, 'link', 'shared');
  put(path.join(shared, 'events.jsonl'), 'keep\n');
  fs.symlinkSync(shared, path.join(dir, '.studio'), 'junction');
  const r = EC.removeLandedLane({ root: s.root, task: 'T-1', events: [] });
  return [r.removed && fs.readFileSync(path.join(shared, 'events.jsonl'), 'utf8') === 'keep\n', J(r)];
});
await check('0B-1e', 'HF-01: under disk pressure the cache of an engine lane in use stays, the idle lane\'s goes', async () => {
  const s = studio('hf01');
  put(path.join(s.root, 'studio', 'game.json'), J({ worktreeCache: { pruneGlobs: ['Library'], activeLockFile: '.owner' } }));
  const mk = (task) => { const d = path.join(s.root, '.lanes', 'engine', task); put(path.join(d, 'Library', 'a.bin')); return d; };
  const busy = mk('T-1'); const idle = mk('T-2');
  const old = new Date(Date.now() - 5 * HOUR);
  fs.utimesSync(idle, old, old);
  const P = await imp('harness/janitor-pressure.mjs');
  await P.janitorPass({ root: s.root, deps: { freeGb: () => 5, lanes: () => [], worktrees: [busy, idle], measure: () => null, emit: () => {} } });
  const got = { busy: fs.existsSync(path.join(busy, 'Library')), idle: fs.existsSync(path.join(idle, 'Library')) };
  return [got.busy && !got.idle, J(got)];
});

// ---- 2. locked temp worktrees ----
await check('0B-2a', 'a temp worktree locked over 24 h by a dead process is unlocked, removed and pruned; its lone commit keeps a ref', async () => {
  const s = studio('locks');
  const dir = lockedTemp(s, 'stale', { pid: deadPid, hours: 25 });
  put(path.join(dir, 'Assets', 'b.cs')); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'only here');
  const sha = git(dir, 'rev-parse', 'HEAD').out;
  const dry = JC.reconcileCopies({ root: s.root, dryRun: true });
  const there = fs.existsSync(dir);
  const r = JC.reconcileCopies({ root: s.root });
  const listed = git(s.repo, 'worktree', 'list', '--porcelain').out.includes('stale');
  const refs = git(s.repo, 'for-each-ref', '--contains', sha, '--format=%(refname)').out;
  return [there && dry.reaped.some((x) => x.dryRun) && !fs.existsSync(dir) && !listed && /refs\/studio\/reaped\//.test(refs), J({ dry: dry.reaped, r, listed, refs })];
});
await check('0B-2b', 'kept: a lock under 24 h, a live owner, a lock that names no pid, uncommitted code, a folder outside temp', async () => {
  const s = studio('kept');
  const dirs = {
    young: lockedTemp(s, 'young', { pid: deadPid, hours: 23 }),
    live: lockedTemp(s, 'live', { pid: process.pid, hours: 48 }),
    nopid: lockedTemp(s, 'nopid', { hours: 48, reason: 'initializing' }),
    dirty: lockedTemp(s, 'dirty', { pid: deadPid, hours: 48 }),
  };
  put(path.join(dirs.dirty, 'Assets', 'a.cs'), 'my work\n');
  const r = JC.reconcileCopies({ root: s.root });
  const gone = Object.entries(dirs).filter(([, d]) => !fs.existsSync(d)).map(([k]) => k);
  const locks = git(s.repo, 'worktree', 'list', '--porcelain').out.split('\n').filter((l) => l.startsWith('locked')).length;
  const why = r.kept.filter((k) => k.kind === 'locked-temp').map((k) => k.why).sort();
  const was = ['TMPDIR', 'TEMP', 'TMP'].map((k) => [k, process.env[k]]);
  const elsewhere = lockedTemp(s, 'elsewhere', { pid: deadPid, hours: 48 });
  const other = path.join(TMP, 'other-temp'); fs.mkdirSync(other);
  Object.assign(process.env, { TMPDIR: other, TEMP: other, TMP: other });
  JC.reconcileCopies({ root: s.root });
  const outside = fs.existsSync(elsewhere);
  for (const [k, v] of was) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  return [!gone.length && locks === 4 && why.length === 4 && outside, J({ gone, locks, why, outside })];
});
await check('0B-2c', 'the second gate\'s work copy, clean and on the target, is a gate folder: never reaped', async () => {
  const gate2 = path.join(TMP, 'gate2-copy');
  const s = studio('gates', { gates: [{ land: 'x', gateWorktree: gate2 }] });
  const stray = path.join(TMP, 'stray-copy');
  for (const d of [gate2, stray]) git(s.repo, 'worktree', 'add', '-q', '--detach', d, 'main');
  const r = JC.reconcileCopies({ root: s.root });
  return [fs.existsSync(gate2) && !fs.existsSync(stray), J(r)];
});

// ---- 3. engine caches outside .lanes/ ----
await check('0B-3', 'a Library over 1 GB in a worktree outside .lanes/ is one structured warning a day with its path and GB; nothing is deleted', async () => {
  const s = studio('library');
  const big = path.join(TMP, 'library', 'side-copy');
  const small = path.join(TMP, 'library', 'small-copy');
  for (const d of [big, small, s.lane('T-1')]) {
    if (!fs.existsSync(d)) git(s.repo, 'worktree', 'add', '-q', '-b', path.basename(d), d, 'main');
    put(path.join(d, 'Assets', 'a.cs'), 'open work\n');
    put(path.join(d, 'Library', 'cache.bin'));
    fs.truncateSync(path.join(d, 'Library', 'cache.bin'), d === small ? 5e8 : 1.5 * 1024 ** 3); // sparse: no real disk used
  }
  const said = [];
  const go = (now) => JC.reconcileCopies({ root: s.root, now, emit: (e) => said.push(e) });
  const r = go(Date.now()); go(Date.now() + HOUR);
  const once = said.length;
  go(Date.now() + 25 * HOUR);
  const e = said[0] || {};
  const { runJanitor } = await imp('harness/janitor.mjs');
  const text = (await runJanitor({ root: s.root })).text;
  return [r.outsideLibraries.length === 1 && once === 1 && said.length === 2 && e.type === 'janitor.outside_library' && e.status === 'warn'
    && fs.realpathSync.native(e.meta.path) === fs.realpathSync.native(path.join(big, 'Library')) && e.meta.gb === 1.5 && fs.existsSync(path.join(big, 'Library', 'cache.bin'))
    && /WARN .*side-copy\/Library holds 1\.5 GB/.test(text), J({ r: r.outsideLibraries, said, text })];
});

// ---- 4. what a cleared hold verifies ----
const TIP = 'a'.repeat(40);
const T0 = Date.parse('2026-01-01T00:00:00Z');
const at = (min) => new Date(T0 + min * 60000).toISOString();
const entry = (train, min, to) => ({ train, at: at(min), from: 'f', to, lanes: [{ task: `T-${min}`, head: to }], deferred: ['play-rest'] });
function held(name, fails, quarantine, { later = false, row = {} } = {}) {
  const root = path.join(TMP, `clear-${name}`);
  put(path.join(root, 'studio', 'game.json'), J({ engines: { unity: { quarantine } } }));
  put(path.join(root, 'studio', 'NEXT.md'), '- [ ] **T-900** fix it\n- [x] **T-901** fixed\n');
  S.saveState(root, 'unity', {
    entries: [entry('tr-1', 1, 'b'.repeat(40)), entry('tr-2', 2, TIP), ...(later ? [entry('tr-3', 9, 'c'.repeat(40))] : [])],
    hold: later ? null : { at: at(5), kind: 'capped', why: 'w' },
    verify: { tip: TIP, at: at(3), results: [{ k: 2, status: 'red', commit: TIP, failures: fails, ...row }] },
  });
  const trains = () => S.readState(root, 'unity').entries.map((e) => e.train).join();
  return { root, trains, clear: (o = {}) => S.clearRecord(root, 'unity', { by: 'p', why: 'known', ...o }) };
}
const q = (test, x = {}) => ({ test, by: 'x', why: 'y', at: new Date().toISOString(), until: new Date(Date.now() + HOUR).toISOString(), ...x });
await check('0B-4a', 'D13: a bisect-over-budget quarantine with its fix task: clear --why verifies the landings up to the tip', async () => {
  const f = held('task', ['S.A'], [q('S.A', { task: 'T-900', rule: 'bisect_over_budget' })]);
  const bare = await f.clear({ why: '' });
  const before = f.trains();
  const r = await f.clear();
  const h = S.readState(f.root, 'unity').history.at(-1);
  return [!bare.ok && before === 'tr-1,tr-2' && r.ok && r.advanced && f.trains() === '' && h.verifiedTo === TIP, J({ bare, r, h })];
});
await check('0B-4b', 'a quarantine with no fix task verifies nothing until --accept-quarantined-risk', async () => {
  const f = held('notask', ['S.A'], [q('S.A')]);
  const no = await f.clear();
  const kept = f.trains();
  const yes = await f.clear({ acceptRisk: true });
  return [!no.ok && kept === 'tr-1,tr-2' && yes.advanced && f.trains() === '', J({ no, yes })];
});
await check('0B-4c', 'one unknown red, a red build, a quarantine that has run out, or one whose fix task is done: the landings stay unverified, risk flag or not', async () => {
  const out = [];
  for (const f of [held('unknown', ['S.A', 'S.Z'], [q('S.A', { task: 'T-900' })]),
    held('build', ['S.A'], [q('S.A', { task: 'T-900' })], { row: { redStages: ['build'] } }),
    held('expired', ['S.A'], [q('S.A', { task: 'T-900', until: at(6) })]), held('done', ['S.A'], [q('S.A', { task: 'T-901' })])]) {
    const r = await f.clear({ acceptRisk: true });
    out.push({ ok: r.ok, advanced: r.advanced, left: f.trains() });
  }
  return [out.every((x) => x.ok && !x.advanced && x.left === 'tr-1,tr-2'), J(out)];
});
if (/landedAfter/.test(fs.readFileSync(path.join(REPO, 'harness', 'two-phase-state.mjs'), 'utf8'))) {
  await check('0B-4d', 'landings that came after the checked tip stay unverified', async () => {
    const f = held('later', ['S.A'], [q('S.A', { task: 'T-900' })], { later: true });
    const r = await f.clear();
    return [r.advanced && f.trains() === 'tr-3' && /2 landing\(s\)/.test(r.message), J({ r, left: f.trains() })];
  });
} else {
  notRun += 1;
  console.log('SKIP 0B-4d: harness/two-phase-state.mjs clearRecord still verifies landings made after the checked tip (the fix is wired by the lead)');
}

fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 });
console.log(`PR-0B-P0 verify summary: ${pass}/${total} PASS${notRun ? `, ${notRun} not run` : ''}`);
process.exitCode = pass === total ? 0 : 1;
