#!/usr/bin/env node
/**
 * qa/verify-pb-12-autonomy.mjs — the studio runs itself inside the owner's limits: a supervisor that falls silent is ended
 * by its own pid and started again a limited number of times, a crash mid-land leaves every lane and queue entry, and a
 * decision is made only where the owner's policy leaves it, written down first and undone by one command. The studios are
 * copies in a temp folder; the supervisor there is a stand-in, the clock is an argument, the processes, git and the
 * commands are real.
 *   node qa/verify-pb-12-autonomy.mjs [--root <checkout>]     Exit 0 when every check passes.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const at = process.argv.indexOf('--root');
const REPO = at > 0 ? path.resolve(process.argv[at + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const k of Object.keys(process.env)) if (/^(STUDIO_|AGENT_|CLAUDE|CODEX_|GEMINI_|AI_AGENT)/.test(k)) delete process.env[k];
const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pb12-')));
const MIN = 60000; const HOUR = 60 * MIN;
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const J = (v) => JSON.stringify(v);
const started = new Set(); // every process this suite started, or that a studio of this suite recorded
let n = 0; let failed = 0;
async function check(id, what, fn) {
  let ok = false; let detail = '';
  try { [ok, detail] = await fn(); } catch (e) { detail = `THREW ${e?.stack || e}`; }
  n += 1; if (!ok) failed += 1;
  const said = ok ? '' : String(typeof detail === 'string' ? detail : J(detail));
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${what}${ok ? '' : ` -> ${said.slice(0, 1600)}`}`);
  // scripts/verify-all.mjs shows the first 300 characters of a FAIL line: the whole result again, in lines that short.
  for (let i = 0; i < Math.min(said.length, 2400); i += 240) console.log(`FAIL ${id} result: ${said.slice(i, i + 240).replace(/\n/g, ' | ')}`);
}

const put = (S, rel, v) => { const f = path.join(S, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : J(v)); return f; };
const text = (S, rel) => { try { return fs.readFileSync(path.join(S, rel), 'utf8'); } catch { return ''; } };
const json = (S, rel) => { try { return JSON.parse(text(S, rel)); } catch { return null; } };
const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const node = (S, args, env = {}) => spawnSync(process.execPath, args, { cwd: S, encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, ...env } });
const events = (S, type = null) => text(S, '.studio/events.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => !type || e.type === type);
const notices = (S) => text(S, '.studio/comm/notices.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l).text);
const decisions = (S) => text(S, '.studio/decisions.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((d) => d.kind === 'decision');
const BOARD = '# NEXT\n\n## IN PROGRESS\n\n- [ ] **T-5** the door opens\n- [ ] **T-6** the lamp glows\n\n## BACKLOG\n\n- [ ] **T-1959** suspend and resume the pipeline around a land\n';

const CODE = ['harness', 'scripts', 'package.json'];
/**
 * A studio: this checkout's harness with a board, its own git history, and the modules imported from it. The copies of the
 * harness are kept between checks (a check that needs two studios at once names another `slot`); all else is made anew.
 */
async function studio({ slot = 0, game = {}, holds = null, policy = null, queue = null, commit = true } = {}) {
  const S = path.join(TMP, `studio-${slot}`);
  if (!fs.existsSync(S)) for (const d of CODE) fs.cpSync(path.join(REPO, d), path.join(S, d), { recursive: true });
  for (const d of fs.readdirSync(S)) if (!CODE.includes(d)) fs.rmSync(path.join(S, d), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  put(S, 'studio/NEXT.md', BOARD); put(S, 'studio/DONE.md', '# DONE\n');
  put(S, 'studio/game.json', { name: 'demo', ...game });
  if (holds) put(S, 'studio/task-holds.json', { tasks: holds });
  if (queue) put(S, '.studio/train/unity-queue.json', queue);
  put(S, '.gitignore', '.studio/\n.lanes/\n');
  git(S, 'init', '-q', '-b', 'main'); git(S, 'add', '-A'); git(S, 'commit', '-qm', 'studio');
  if (policy) { put(S, 'studio/policy.json', policy); if (commit) { git(S, 'add', '-A'); git(S, 'commit', '-qm', 'the owner sets the policy'); } }
  const mod = (f) => import(pathToFileURL(path.join(S, 'harness', f)).href);
  return { S, mod, P: await mod('decision-policy.mjs').catch(() => null), A: await mod('ask.mjs') };
}
const AUTONOMOUS = { autonomous: { allowed: true, agent: 'overseer-1', actions: ['hold', 'quarantine', 'train-release'], by: 'the owner', at: iso(NOW - HOUR) } };
const ask = (msg, { agent = 'builder-1', task = 'T-5', ago = 1 } = {}) => ({ type: 'agent.ask', agent, to: 'producer', task, msg, ts: iso(NOW - ago * MIN) });
const landed = (task) => ({ type: 'task.train.unity.landed', agent: 'unity-train', ts: iso(NOW - HOUR), meta: { lanes: [task] } });
const revert = (S, id) => node(S, ['harness/decisions.mjs', 'revert', id, '--by', 'sam']);

// ---- the settings ----

const fragment = () => import(pathToFileURL(path.join(REPO, 'harness/config-schemas/autonomy.mjs')).href);
await check('PB12-CFG-STRICTER', 'game.json only makes a decision stricter: a looser level is refused by the check and ignored by the reader', async () => {
  const F = await fragment();
  const loose = { autonomy: { decisions: { 'test-bar': 'auto', spend: 'notify' } } };
  const tight = { autonomy: { decisions: { 'restart-own-process': 'owner' } } };
  const l = F.autonomyOf(loose).levels;
  return [F.default.validate(loose).length === 2 && l['test-bar'] === 'owner' && l.spend === 'owner'
    && !F.default.validate(tight).length && F.autonomyOf(tight).levels['restart-own-process'] === 'owner', [F.default.validate(loose), l]];
});
await check('PB12-CFG-BAD', 'bad values are named and never used; the shipped fragments load with no key owned twice', async () => {
  const F = await fragment();
  const bad = { autonomy: { ownerTimeoutMin: 0, ownerOnly: ['x'], decisions: { nope: 'auto' }, selfWatch: { on: 'yes', maxRestarts: 99, silentMin: 1 } } };
  const c = F.autonomyOf(bad);
  const R = await import(pathToFileURL(path.join(REPO, 'harness/config-registry.mjs')).href);
  const own = (await R.loadFragments()).filter((x) => x.id === 'autonomy').length;
  return [F.default.validate(bad).length === 6 && c.ownerTimeoutMin === 30 && c.selfWatch.maxRestarts === 3 && c.selfWatch.silentMin === 30 && own === 1, [F.default.validate(bad), c, own]];
});

// ---- decisions ----

await check('PB12-OWNER-ASK', 'what is the owner\'s (a test\'s bar, money, a force-push, deleting work, an upgrade) becomes one open question each, with a recommendation and the answer command, and nothing is done', async () => {
  const { S, P, A } = await studio();
  const asked = ['May I lower the fps test threshold to 40?', 'May I buy the tree pack for $30?', 'Should I force-push the branch?', 'May I delete the old save files and logs?', 'May I upgrade the engine?'];
  const evs = asked.map((m, i) => ask(m, { agent: `builder-${i + 1}`, task: null }));
  const out = await P.decisionPass({ now: NOW, events: evs });
  const again = await P.decisionPass({ now: NOW + 3 * MIN, events: evs });
  A.expireAsks(NOW + 48 * HOUR);
  const open = A.openAsks();
  const line = notices(S).find((t) => /lower the fps/.test(t)) || '';
  return [out.length === 5 && out.every((x) => x.kind === 'owner-ask') && !again.length && open.length === 5 && open.every((a) => !a.deadline && !a.default)
    && !decisions(S).length && /Recommended: keep the bar/.test(line) && /npm run ask -- answer A-001 "/.test(line)
    && events(S, 'ask.passed_on').length === 5, { out, again, open: open.map((a) => [a.question, a.deadline, a.default, a.status]), line }];
});
await check('PB12-CAP', 'at most 6 questions an hour reach the owner; the rest come later, none is lost or asked twice', async () => {
  const { P, A } = await studio();
  const evs = Array.from({ length: 9 }, (_, i) => ask(`May I buy pack ${i} for $5?`, { agent: `b-${i}`, task: null }));
  await P.decisionPass({ now: NOW, events: evs });
  const first = A.openAsks().length;
  await P.decisionPass({ now: NOW + 61 * MIN, events: evs });
  return [first === 6 && A.openAsks().length === 9 && new Set(A.openAsks().map((a) => a.question)).size === 9, [first, A.openAsks().length]];
});
await check('PB12-LANDED', '"has my task landed?" is answered from the landing on record, written down with its evidence; the one undo command takes the answer back and asks the owner', async () => {
  const { S, P, A } = await studio();
  const out = await P.decisionPass({ now: NOW, events: [landed('T-5'), ask('Is T-5 already landed?'), ask('Is it already landed?', { agent: 'builder-2', task: 'T-6' })] });
  const [d] = decisions(S);
  const told = events(S, 'ask.ruled');
  const r = d ? revert(S, d.id) : {};
  const back = events(S, 'ask.passed_on').filter((e) => e.to === 'builder-1');
  return [out.length === 1 && out[0].kind === 'ruling' && decisions(S).length === 1 && d.by === 'decision-policy' && /landed .*engine, unity/.test(d.evidence) && d.undo.kind === 'policy'
    && told.length === 1 && told[0].to === 'builder-1' && r.status === 0 && back.length === 1 && A.openAsks().length === 1, { out, d, told, revert: [r.stdout, r.stderr], back }];
});
await check('PB12-RECORD-FIRST', 'no record, no act: a decision that cannot be written down, or not undone, is not carried out; one that fails while it is done is said', async () => {
  const { S, P, A } = await studio();
  let did = 0;
  const d = { cls: 'restart-own-process', why: 'a test', undo: { kind: 'policy', what: 'stop-supervisor' }, apply: () => { did += 1; } };
  const seen = []; const deps = { log: (r) => { seen.push(did); return { id: 'D-1', ...r }; } };
  const noLog = await P.decide(d, { now: NOW, deps: { log: () => null } });
  const noUndo = await P.decide({ ...d, undo: null }, { now: NOW });
  const none = did;
  const ok = await P.decide(d, { now: NOW, deps });
  const bad = await P.decide({ ...d, apply: () => { throw new Error('disk full'); } }, { now: NOW, deps });
  const what = await P.decide({ ...d, cls: 'invented' }, { now: NOW });
  return [none === 0 && noLog.failed && noUndo.asked && ok.done && seen[0] === 0 && did === 1 && bad.failed === 'disk full'
    && events(S, 'decision.not_applied').length === 1 && what.asked && A.openAsks().length === 2, { none, noLog, noUndo, ok, bad, what, did }];
});
await check('PB12-POLICY-NEVER', 'the owner\'s policy decides: a class its "never" names, or a policy file that is there but does not count, is a question and no act', async () => {
  const never = await studio({ policy: { never: ['restart'] } });
  const loose = await studio({ slot: 1, policy: { never: [] }, commit: false });
  const none = await studio({ slot: 2 });
  let did = 0;
  const d = { cls: 'restart-own-process', why: 'a test', undo: { kind: 'policy', what: 'stop-supervisor' }, apply: () => { did += 1; } };
  const a = await never.P.decide(d, { now: NOW }); const b = await loose.P.decide(d, { now: NOW }); const before = did;
  const c = await none.P.decide(d, { now: NOW });
  return [a.asked && b.asked && before === 0 && c.done && did === 1 && /says never: restart/.test(never.A.openAsks()[0].why) && /isn't committed/.test(loose.A.openAsks()[0].why), { a, b, c, did }];
});
await check('PB12-TIMEOUT', 'silence decides only what the owner\'s policy gave its agent: without it a hold question stays open; with it the hold is applied after 30 min (10 when the task is on a train), said with its undo, and one command lifts it', async () => {
  const q = ask('Should I hold T-5 until the art lands?'); const q6 = ask('Should I hold T-6 too?', { agent: 'builder-2', task: 'T-6' });
  const no = await studio({ slot: 1 });
  await no.P.decisionPass({ now: NOW, events: [q] }); no.A.expireAsks(NOW + 48 * HOUR);
  const { S, P, A } = await studio({ policy: AUTONOMOUS, queue: [{ task: 'T-6' }] });
  await P.decisionPass({ now: NOW, events: [q, q6] });
  const early = A.expireAsks(NOW + 9 * MIN); const ten = A.expireAsks(NOW + 11 * MIN);
  await P.decisionPass({ now: NOW + 11 * MIN, events: [] });
  const held10 = Object.keys(json(S, 'studio/task-holds.json')?.tasks || {});
  A.expireAsks(NOW + 31 * MIN); await P.decisionPass({ now: NOW + 31 * MIN, events: [] }); await P.decisionPass({ now: NOW + 34 * MIN, events: [] });
  const ds = decisions(S); const d5 = ds.find((d) => d.subject === 'T-5');
  const said = notices(S).find((t) => /T-5 is held/.test(t)) || '';
  const r = d5 ? revert(S, d5.id) : {};
  const after = Object.keys(json(S, 'studio/task-holds.json')?.tasks || {});
  return [no.A.openAsks().length === 1 && !json(no.S, 'studio/task-holds.json') && !early.length && ten.length === 1 && held10.join() === 'T-6' && ds.length === 2 && d5.by === 'overseer-1' && d5.as === 'autonomous'
    && /decided by overseer-1 after 30 min owner timeout/.test(said) && said.includes(`npm run decisions -- revert ${d5.id}`) && r.status === 0 && after.join() === 'T-6', { early, ten, held10, ds, said, revert: [r.stdout, r.stderr], after }];
});
await check('PB12-TIMEOUT-MONEY', 'with the same policy a money question, a test bar and a release never time out; a hold question that ran out after the owner paused the policy is asked again, not applied', async () => {
  const { S, P, A } = await studio({ policy: AUTONOMOUS });
  await P.decisionPass({ now: NOW, events: [ask('May I buy the pack for $30?', { task: null }), ask('May I skip that test?', { agent: 'b-2' }), ask('Please release lane T-6', { agent: 'b-3', task: 'T-6' }), ask('Should I hold T-5?', { agent: 'b-4' })] });
  put(S, '.studio/autonomy-paused.json', { by: 'sam', at: iso(NOW) });
  const gone = A.expireAsks(NOW + 48 * HOUR);
  const out = await P.decisionPass({ now: NOW + 48 * HOUR, events: [] });
  return [gone.length === 1 && A.openAsks().length === 4 && !json(S, 'studio/task-holds.json') && !decisions(S).length && /asked again/.test(out[0]?.msg), { gone, out, open: A.openAsks().map((a) => a.question) }];
});

// ---- the task the owner keeps ----

/** Every byte the studio holds about its tasks. */
const kept = (S) => ['studio/NEXT.md', 'studio/DONE.md', 'studio/task-holds.json', '.studio/train/unity-queue.json'].map((f) => text(S, f)).join('\n--\n');
for (const [id, why, game, holds] of [
  ['TITLE', 'by its title on the board alone', {}, null],
  ['LIST', 'by autonomy.ownerOnly', { autonomy: { ownerOnly: ['T-1959', 'T-6'] } }, null],
  ['HOLD', 'by the hold a person set', {}, { 'T-1959': { held: { by: 'sam', why: 'mine to release', at: iso(NOW) } }, 'T-6': { held: { by: 'sam', why: 'mine', at: iso(NOW) } } }],
]) {
  await check(`PB12-KEPT-${id}`, `T-1959 stays the owner's, ${why}: no question about it is answered, times out or changes its hold, queue place or board line, whatever the policy gives the overseer`, async () => {
    const { S, P, A, mod } = await studio({ game, holds, policy: AUTONOMOUS, queue: [{ task: 'T-1959' }, { task: 'T-6' }] });
    const before = kept(S);
    const T = id === 'TITLE' ? ['T-1959'] : ['T-1959', 'T-6'];
    const evs = T.flatMap((task) => [landed(task), ...['Is it already landed?', `Should I hold ${task}?`, `release ${task} please`, 'the lane is stale: may I rebase?'].map((m, i) => ask(m, { agent: `b-${task}-${i}`, task }))]);
    for (let h = 0; h < 6; h += 1) { await P.decisionPass({ now: NOW + h * HOUR, events: evs }); A.expireAsks(NOW + h * HOUR); }
    await (await mod('boot-recovery.mjs')).beginRecovery({ root: S, now: NOW });
    const other = await P.decide({ cls: 'answer-landed', task: 'T-1959', why: 'x', undo: { kind: 'policy', what: 'ask-owner' }, apply: () => { throw new Error('acted'); } }, { now: NOW });
    return [kept(S) === before && !decisions(S).length && !events(S, 'ask.ruled').length && A.openAsks().length === A.allAsks().length && A.openAsks().length >= 4 && other.asked && !other.done,
      { same: kept(S) === before, decisions: decisions(S), asks: A.allAsks().map((a) => [a.question, a.status, a.why]) }];
  });
}

// ---- the watch over the supervisor ----

const STANDIN = `import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
export const readStatus = () => null;
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
const f = path.join(process.cwd(), '.studio', 'supervisor.json'); const t0 = Date.now(); let passes = 0;
const { selfIdentity } = await import('./proc-identity.mjs');
const write = (x = {}) => fs.writeFileSync(f, JSON.stringify({ pid: process.pid, identity: selfIdentity(), status: 'running', startedAt: new Date(t0).toISOString(), lastLoop: new Date().toISOString(), passes, ...x }));
fs.rmSync(path.join(process.cwd(), '.studio', 'supervisor-stop'), { force: true }); write(); console.log('last words');
setInterval(() => { passes += 1; if (fs.existsSync(path.join(process.cwd(), '.studio', 'supervisor-stop'))) { write({ status: 'stopped', stopReason: 'studio:stop' }); process.exit(0); } write(); }, 300);
}
`;
const SLEEPER = "setInterval(() => {}, 1000); console.log('last words')";
const running = (pid) => { try { process.kill(pid, 0); } catch { return false; } if (process.platform !== 'linux') return true; return !/^State:\s*Z/m.test(text('/proc', `${pid}/status`)); };
const until = async (fn, ms) => { for (const end = Date.now() + ms; Date.now() < end;) { if (fn()) return true; await new Promise((r) => { setTimeout(r, 100); }); } return Boolean(fn()); };
const bystander = () => { const c = spawn(process.execPath, ['-e', SLEEPER], { stdio: 'ignore', windowsHide: true }); started.add(c.pid); return c; };
const silent = (S, pid, x = {}) => put(S, '.studio/supervisor.json', { pid, status: 'running', startedAt: iso(NOW - 3 * HOUR), lastLoop: iso(NOW - 2 * HOUR), passes: 4, ...x });

/** A studio, its watch module and a watch state whose child is a real process that never answers. */
async function watched(opts = {}) {
  const st = await studio(opts);
  const W = await st.mod('self-watchdog.mjs');
  const script = put(st.S, 'sleeper.mjs', SLEEPER);
  const deps = { start: (root, args, o) => { const c = W.startSupervisor(root, args, { ...o, script }); started.add(c.pid); silent(st.S, c.pid); return c; } };
  const { st: state } = W.takeWatch(st.S, { now: NOW });
  state.child = { ...deps.start(st.S, [], { now: NOW - 2 * HOUR }) };
  await until(() => /last words/.test(text(st.S, '.studio/logs/supervisor.log')), 10000);
  return { ...st, W, deps, state };
}

await check('PB12-WATCH-RESTART', 'a supervisor of its own that stops answering is ended (its last words kept) and started again 3 times in the hour, each written down first; the fourth time a person is asked and nothing starts', async () => {
  const { S, W, A, deps, state } = await watched();
  const pids = [state.child.pid]; const acts = [];
  let now = NOW;
  for (let i = 0; i < 4; i += 1) {
    const r = await W.watchTick(S, state, { now, deps }); acts.push(r.act);
    if (state.child.pid !== pids.at(-1)) pids.push(state.child.pid);
    state.child.at = now - 2 * HOUR; now += MIN; // the new one answers no better
  }
  const words = fs.readdirSync(path.join(S, '.studio', 'self-watch')).map((f) => json(S, `.studio/self-watch/${f}`));
  const ds = decisions(S);
  return [acts.join() === 'restart,restart,restart,give-up' && pids.length === 4 && pids.slice(0, 3).every((p) => !running(p)) && running(pids[3])
    && ds.length === 3 && ds.every((d) => d.action === 'restart-own-process' && /its loop has said nothing for/.test(d.why) && d.undo) && words.length === 3 && words.every((w) => /last words/.test(w.log))
    && A.openAsks().length === 1 && /The supervisor needs a person/.test(A.openAsks()[0].question) && events(S, 'selfwatch.handed_over').length === 1, { acts, pids, alive: pids.map(running), ds, asks: A.openAsks(), words: words.length }];
});
await check('PB12-WATCH-STRANGER', 'a process it did not start is never ended: a silent supervisor somebody else started is only reported (once), and a child\'s number that is another program\'s now, or that nobody can tell, is left alone', async () => {
  const { S, W, A, state, deps } = await watched();
  const other = bystander(); const reused = bystander();
  silent(S, other.pid); const own = state.child;
  const a = await W.watchTick(S, state, { now: NOW, deps }); const b = await W.watchTick(S, state, { now: NOW + MIN, deps });
  const calls = [];
  const kill = (...x) => { calls.push(x); process.kill(...x); };
  const e = await W.endChild({ pid: reused.pid, identity: { start: NOW - 5 * HOUR }, at: NOW - 5 * HOUR }, { kill });
  const none = await W.endChild({ pid: reused.pid, identity: null, at: 0 }, { kill });
  const asked = A.openAsks().length; const before = state.restarts.length;
  silent(S, reused.pid); state.child = { pid: reused.pid, identity: { start: NOW - 5 * HOUR }, at: NOW - 5 * HOUR };
  const c = await W.watchTick(S, state, { now: NOW + 2 * MIN, deps: { ...deps, alive: () => true } });
  return [a.act === 'ask' && b.act === 'ask' && asked === 1 && before === 0 && e.ok === true && none.ok === false && !calls.length && c.act === 'restart' && state.child.pid !== reused.pid
    && running(other.pid) && running(reused.pid) && running(own.pid), { a, b, asked, e, none, calls, c, alive: [other.pid, reused.pid, own.pid].map(running) }];
});
await check('PB12-WATCH-STOP', 'a stop that was asked for ends the watch and starts nothing; a supervisor that ended by itself is started again; a PC that slept ends nobody', async () => {
  const { S, W, deps, state } = await watched();
  silent(S, state.child.pid, { lastLoop: iso(NOW) });
  await W.watchTick(S, state, { now: NOW, deps });
  const slept = await W.watchTick(S, state, { now: NOW + 8 * HOUR, deps }); const aliveAfter = running(state.child.pid);
  const woke = await W.watchTick(S, state, { now: NOW + 8 * HOUR + MIN, deps });
  const pid = state.child.pid;
  process.kill(pid, 'SIGKILL'); await until(() => !running(pid), 5000);
  const died = await W.watchTick(S, state, { now: NOW + 8 * HOUR + 2 * MIN, deps }); const next = state.child.pid;
  put(S, '.studio/supervisor.json', { pid: next, status: 'stopped', stopReason: 'stopped by hand', lastLoop: iso(NOW + 9 * HOUR) });
  const stop = await W.watchTick(S, state, { now: NOW + 8 * HOUR + 3 * MIN, deps });
  return [slept.act === 'wait' && aliveAfter && woke.act === 'ok' && died.act === 'restart' && next !== pid && stop.act === 'end' && stop.over && state.child.pid === next, { slept, woke, died, stop, pid, next }];
});
if (process.platform === 'darwin') console.log('SKIP PB12-WATCH-UNREAPED: a process nobody collected is read from /proc, which this system has not');
else await check('PB12-WATCH-UNREAPED', 'a supervisor that ended counts as ended at once, also while its number is still taken because nobody collected it', async () => {
  const { S, W, deps, state } = await watched();
  const { pid } = state.child; silent(S, pid, { lastLoop: iso(NOW) });
  process.kill(pid, 'SIGKILL');
  // Blocking on purpose: this process is the parent, and collects the child only when its event loop turns.
  for (const end = Date.now() + 10000; running(pid) && Date.now() < end;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  let taken = true; try { process.kill(pid, 0); } catch { taken = false; }
  const r = await W.watchTick(S, state, { now: NOW + MIN, deps });
  return [(taken || process.platform !== 'linux') && r.act === 'restart' && state.child.pid !== pid && state.restarts.length === 1, { taken, r, pid, next: state.child.pid }];
});
await check('PB12-WATCH-POLICY', 'where the owner keeps a new start for themselves (game.json "owner"), a silent supervisor is a question: it is neither ended nor started', async () => {
  const { S, W, A, deps, state } = await watched({ game: { autonomy: { decisions: { 'restart-own-process': 'owner' } } } });
  const { pid } = state.child;
  const r = await W.watchTick(S, state, { now: NOW, deps });
  return [r.act === 'give-up' && r.over && running(pid) && state.child.pid === pid && !decisions(S).length && A.openAsks().length === 1, { r, asks: A.openAsks() }];
});
await check('PB12-WATCH-UNDO', 'one command undoes a new start: the supervisor is asked to stop, and the watch ends instead of starting another', async () => {
  const { S, W, deps, state } = await watched();
  await W.watchTick(S, state, { now: NOW, deps });
  const [d] = decisions(S);
  const r = revert(S, d.id);
  silent(S, state.child.pid, { lastLoop: iso(NOW) });
  const next = await W.watchTick(S, state, { now: NOW + MIN, deps });
  return [r.status === 0 && fs.existsSync(path.join(S, '.studio/supervisor-stop')) && next.act === 'end' && state.restarts.length === 1, { r: [r.stdout, r.stderr], next }];
});
await check('PB12-WATCH-ONE', 'one watch per studio; the starts of the last hour still count for the next watch, until a person was asked', async () => {
  const { S, W } = await watched();
  put(S, '.studio/self-watch.json', { watch: { pid: process.pid + 0 }, restarts: [NOW] });
  const other = bystander();
  put(S, '.studio/self-watch.json', { watch: { pid: other.pid }, restarts: [NOW] }); const busy = W.takeWatch(S);
  put(S, '.studio/self-watch.json', { watch: { pid: 999999999 }, restarts: [NOW] }); const next = W.takeWatch(S);
  put(S, '.studio/self-watch.json', { watch: { pid: 999999999 }, restarts: [NOW], over: 'asked' }); const fresh = W.takeWatch(S);
  return [busy.busy === other.pid && next.st.restarts.length === 1 && fresh.st.restarts.length === 0, { busy, next, fresh }];
});

// ---- coming back ----

/** A dead process's number. */
const deadPid = () => Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8', windowsHide: true }).stdout);
/** Every file under a folder with its bytes' hash, .git left out. */
function treeOf(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).filter((d) => d.name !== '.git').flatMap((d) => {
    const r = path.join(rel, d.name);
    return d.isDirectory() ? treeOf(dir, r) : [`${r} ${crypto.createHash('sha1').update(fs.readFileSync(path.join(dir, r))).digest('hex')}`];
  }).sort();
}
/** A studio whose PC went down while a train was landing T-5 and T-6: real worktrees with work nobody committed. */
async function crashed(slot = 0) {
  const st = await studio({ slot, queue: [{ task: 'T-5', branch: 'unity/t-5' }, { task: 'T-6', branch: 'unity/t-6' }], holds: { 'T-1959': { held: { by: 'sam', why: 'mine', at: iso(NOW) } } } });
  const { S } = st;
  for (const [dir, b] of [['builder-1', 'lane/b1'], ['engine/T-5', 'unity/t-5'], ['engine/T-6', 'unity/t-6']]) {
    git(S, 'worktree', 'add', '-q', '-b', b, path.join(S, '.lanes', dir), 'main');
    put(S, `.lanes/${dir}/unsaved.txt`, `work of ${dir}`);
  }
  put(S, '.studio/locks/unity-train.lock', { pid: deadPid(), id: 'tr-7', by: 'line-producer', at: NOW - HOUR, lanes: ['T-5', 'T-6'], stage: 'play' });
  silent(S, deadPid());
  return st;
}

await check('PB12-BOOT', 'after a crash mid-land `studio:boot` keeps every lane copy, unsaved file, queue entry and hold as it was, says which train was landing what, and clears only the dead lock', async () => {
  const { S } = await crashed();
  const before = J([treeOf(path.join(S, '.lanes')), kept(S), git(S, 'worktree', 'list')]);
  const r = node(S, ['harness/boot.mjs', '--no-supervisor']);
  const line = r.stdout.split('\n').find((l) => /recovery/.test(l)) || '';
  const rec = json(S, '.studio/boot-recovery.json');
  return [r.status === 0 && J([treeOf(path.join(S, '.lanes')), kept(S), git(S, 'worktree', 'list')]) === before && !fs.existsSync(path.join(S, '.studio/locks/unity-train.lock'))
    && /3 lane copies and 2 queued lane\(s\) are there; train tr-7 was at play with T-5, T-6, all still queued/.test(line) && rec?.lanes.join() === 'builder-1,engine/T-5,engine/T-6' && events(S, 'boot.recovery').length === 1, { out: r.stdout.slice(0, 900), err: r.stderr, rec }];
});
await check('PB12-BOOT-TORN', 'a queue cut short by the crash is copied before anything can write over it, stays in place, and the lanes it names are told', async () => {
  const { S, mod } = await crashed();
  const B = await mod('boot-recovery.mjs');
  const half = '[{"task":"T-5","branch":"unity/t-5"},{"task": "T-6","bra'; put(S, '.studio/train/unity-queue.json', half);
  const rec = B.beginRecovery({ root: S, now: NOW });
  const say = B.recoveryText(rec);
  return [text(S, rec.torn[0].kept) === half && text(S, '.studio/train/unity-queue.json') === half && /queue these again: T-5, T-6/.test(say) && !B.laneLoss(S, rec).length, { rec, say }];
});
await check('PB12-BOOT-LOSS', 'a lane or a queue entry that is gone after the clean-up is named (the check can fail); a studio reached through another name of its folder has lost nothing', async () => {
  const { S, mod } = await crashed();
  const B = await mod('boot-recovery.mjs');
  const link = path.join(TMP, 'studio~1'); fs.symlinkSync(S, link, 'junction');
  const rec = B.beginRecovery({ root: link, now: NOW });
  const none = B.laneLoss(S, rec);
  fs.renameSync(path.join(S, '.lanes', 'builder-1'), path.join(S, '.lanes', '_train-x')); put(S, '.studio/train/unity-queue.json', [{ task: 'T-6' }]);
  return [!none.length && B.laneLoss(S, rec).join() === 'lane copy builder-1,T-5 in .studio/train/unity-queue.json' && /WARN gone since/.test(B.recoveryLines(S, rec).join()), { none, some: B.laneLoss(S, rec) }];
});
await check('PB12-BOOT-SAID', 'Studio Status gets "Recovered after <reason> in N min" once, when the supervisor has finished a pass; after 15 min without one it says that instead; an ordinary start says nothing', async () => {
  const { S, mod } = await crashed();
  const B = await mod('boot-recovery.mjs');
  B.beginRecovery({ root: S, now: NOW, deps: { bootAt: NOW - 3 * MIN } });
  const up = (min, passes) => ({ pid: 1, status: 'running', lastLoop: iso(NOW + min * MIN), passes });
  const starting = B.finishRecovery({ root: S, now: NOW + MIN, status: up(1, undefined) });
  const late = [16, 17].map((m) => B.finishRecovery({ root: S, now: NOW + m * MIN, status: up(1, undefined) }));
  const done = [18, 19].map((m) => B.finishRecovery({ root: S, now: NOW + m * MIN, status: up(m, 1) }));
  const clean = await studio({ slot: 1 }); put(clean.S, '.studio/supervisor.json', { pid: 1, status: 'stopped', lastLoop: iso(NOW - HOUR) });
  const quiet = (await clean.mod('boot-recovery.mjs')).beginRecovery({ root: clean.S, now: NOW });
  return [starting === null && /Not back yet 19 min after the PC was restarted/.test(late[0]) && late[1] === null && /^Recovered after the PC was restarted in 21 min\. It was down 2 h\.$/.test(done[0])
    && done[1] === null && notices(S).length === 2 && quiet === null && !fs.existsSync(path.join(clean.S, '.studio/boot-recovery.json')), { starting, late, done, quiet, notices: notices(S) }];
});
await check('PB12-BOOT-LIVE', 'the whole way: `studio:boot` after a crash starts the watch, the watch starts the supervisor and says the studio is back; the supervisor killed under it comes back with no human step; studio:stop ends both', async () => {
  const { S } = await crashed('live');
  put(S, 'harness/supervisor.mjs', STANDIN); put(S, 'studio/game.json', { name: 'demo', autonomy: { selfWatch: { everySec: 10 } } });
  const r = node(S, ['harness/boot.mjs']);
  const sup = () => json(S, '.studio/supervisor.json'); const watch = () => json(S, '.studio/self-watch.json');
  const seen = await until(() => { if (sup()?.pid) started.add(sup().pid); return sup()?.passes > 0 && watch()?.watch; }, 15000);
  const first = sup()?.pid; const w = watch()?.watch?.pid; if (w) started.add(w);
  if (!seen || !w) return [false, { out: r.stdout.slice(0, 600), err: r.stderr, log: text(S, '.studio/logs/self-watchdog.log'), sup: sup() }];
  const card = r.stdout.includes(`supervisor  started (pid ${first})`);
  const back = await until(() => notices(S).some((t) => /^Recovered after/.test(t)), 25000);
  process.kill(first, 'SIGKILL');
  const again = await until(() => { const p = sup()?.pid; if (p) started.add(p); return p && p !== first && sup().passes > 0; }, 25000);
  const lane = text(S, '.lanes/engine/T-5/unsaved.txt') === 'work of engine/T-5';
  put(S, '.studio/supervisor-stop', iso(Date.now()));
  const over = await until(() => !running(sup().pid) && !running(w), 25000);
  return [card && back && again && lane && over && decisions(S).length === 1, { card, back, again, lane, over, out: r.stdout.slice(0, 500), log: text(S, '.studio/logs/self-watchdog.log'), d: decisions(S) }];
});

// ---- what was there already, held to this item's numbers ----

await check('PB12-HUNG-LAND', 'a land with a flat log for 20 min is hung: one more start, then it stops with its lanes queued and nobody blamed (harness/land-hang.mjs, unchanged)', async () => {
  const H = await import(pathToFileURL(path.join(REPO, 'harness/land-hang.mjs')).href);
  const hit = H.hangLook(H.hangStart(NOW), { now: NOW + 20 * MIN }, H.hangOf({})).hit;
  const [one, two] = [false, true].map((retried) => H.hangStep({ kind: 'hung', retried }));
  return [hit?.rule === 'stalled' && one.step === 'retry' && two.step === 'stop' && /lanes stay queued/.test(two.why), { hit, one, two }];
});
await check('PB12-DISK', 'with 45 GB free and janitor.minFreeGb 80 the janitor frees space by itself and leaves an unlanded lane (harness/janitor-pressure.mjs, unchanged)', async () => {
  const { S, mod } = await studio({ game: { janitor: { minFreeGb: 80 } } });
  const row = (agent, stale) => { put(S, `.lanes/${agent}/a.txt`, agent); return { agent, dir: path.join(S, '.lanes', agent), stale, why: stale ? 'landed' : 'commits not on main', bytes: 50 * 1024 ** 3, last: 1 }; };
  const rows = [row('landed-1', true), row('open-1', false)]; let free = 45;
  const deps = { lanes: () => rows.filter((l) => fs.existsSync(l.dir)), freeGb: () => free, measure: () => 1, worktrees: () => [], removeLane: (a) => { fs.rmSync(path.join(S, '.lanes', a), { recursive: true }); free = 95; } };
  const r = await (await mod('janitor.mjs')).janitorPass({ root: S, now: NOW, deps });
  return [r.pressure === true && r.freeGbAfter === 95 && !fs.existsSync(rows[0].dir) && fs.existsSync(rows[1].dir), r];
});
await check('PB12-PASS', 'the supervisor\'s watchdog pass takes the questions, with no switch to turn on (structure: the one call)', () => {
  const src = text(REPO, 'harness/watchdog.mjs');
  const mine = ['self-watchdog', 'boot-recovery', 'decision-policy'].map((f) => text(REPO, `harness/${f}.mjs`));
  return [/decisionPass\(\{ now, events \}\)/.test(src) && mine.every((t) => t && !/taskkill|pkill|killall/.test(t)) && mine.join('').match(/\bspawn\(/g).length === 1 && /windowsHide: true/.test(mine[0])
    && !/suspendCmd|resumeCmd/.test(mine.join('')), ''];
});

for (const pid of started) { try { process.kill(pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') console.error(`pid ${pid}: ${e.message}`); } }
try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.error(`left ${TMP}: ${e.message}`); }
console.log(`PB-12 verify summary: ${n - failed}/${n} PASS`);
process.exitCode = failed ? 1 : 0;
