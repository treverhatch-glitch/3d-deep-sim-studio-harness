#!/usr/bin/env node
/**
 * qa/verify-pb-06-held.mjs — a lane held for its own red is its builder's again: `train decide` holds every id it is given,
 * the task goes back to the board with the failing tests as its brief and can be started without a new task, it gets no
 * seat in a train while the tests it owes are red, and a lane queued too long is merged with the target or handed back
 * with its conflicts. Real commands, trains and board on a copy of this studio (qa/verify-pb-02-eject.mjs worldKit).
 *   node qa/verify-pb-06-held.mjs [--root <checkout>]     Exit 0 when every check passes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { checker, git, worldKit, write } = await import('./verify-pb-02-eject.mjs');
const { ok, end } = checker();
const kit = worldKit('pb06');
const { S } = kit;
const own = (cls, on) => ({ [`tests/${cls}.cs`]: `class ${cls} {} // red-if: ${on}\n`, [on]: 'x\n' });
const holds = () => kit.read('studio/task-holds.json')?.tasks || {};
const queue = () => (kit.read('.studio/train/unity-queue.json') || []).map((e) => e.task);
const handoff = (t) => { try { return fs.readFileSync(path.join(S, 'studio', 'handoffs', `${t}.md`), 'utf8'); } catch { return ''; } };
const said = (r) => `${r.stdout}${r.stderr}`;
const queueCli = (task) => {
  const r = kit.node([path.join(S, 'harness', 'unity-train.mjs'), 'queue', '--task', task, '--agent', 'claude-b', '--branch', `feat/${task.toLowerCase()}`]);
  try { return JSON.parse(r.stdout.split('\n').filter((l) => l.startsWith('{')).pop()); } catch { return { raw: said(r).slice(-1500) }; }
};
const ON_BOARD = ['T-201', 'T-202', 'T-203'].map((id) => ({ id, doing: true, title: `work ${id}` }));

/** decide holds every id. */
async function decide() {
  const lanes = { 'T-201': { 'a.txt': 'a\n' }, 'T-202': { 'b.txt': 'b\n' }, 'T-203': { 'c.txt': 'c\n' }, 'T-204': { 'd.txt': 'd\n' } };
  for (const [id, args, want] of [['TWO-FLAGS', ['--hold', 'T-201', '--hold', 'T-202'], 'T-201,T-202'], ['LIST', ['--hold', 'T-201,T-202', '--hold', 'T-203'], 'T-201,T-202,T-203']]) {
    kit.board([...ON_BOARD, { id: 'T-204', doing: true }]);
    kit.world({ files: { 'base.txt': 'b\n' }, lanes });
    const r = kit.task('train', 'decide', 'tr-1', ...args, '--by', 'owner', '--why', 'their exception is in the red');
    const got = Object.entries(holds()).filter(([, h]) => h.trainHold).map(([t]) => t).sort().join();
    const a = kit.train();
    ok(`PB06-DECIDE-${id}`, `train decide ${args.join(' ')}: every id is held, and the next batch has none of them`, got === want && !a.landed?.some((t) => want.includes(t)) && a.landed?.includes('T-204'), { got, said: said(r).slice(-600), landed: a.landed, raw: a.raw });
  }
  ok('PB06-DECIDE-BOARD', 'a lane held by a decision after the window is back on the board for a builder, with the reason', /- \[ \] \*\*T-201\*\*/.test(fs.readFileSync(path.join(S, 'studio/NEXT.md'), 'utf8')) && /their exception is in the red/.test(handoff('T-201')), fs.readFileSync(path.join(S, 'studio/NEXT.md'), 'utf8').slice(0, 800));
}

/** The whole way: red with its own test, back to a builder, refused while red, queued once green. */
async function ownRed() {
  kit.board(ON_BOARD.slice(0, 2));
  const w = kit.world({ files: { 'base.txt': 'b\n' }, lanes: { 'T-201': own('Fees', 'fees.on'), 'T-202': { 'b.txt': 'b\n' } } });
  const a = kit.train('board');
  const next = fs.readFileSync(path.join(S, 'studio/NEXT.md'), 'utf8');
  ok('PB06-BRIEF', 'a lane held for its own red is a waiting task again, and its handoff has the test, its message and the log', a.held?.join() === 'T-201' && a.landed?.join() === 'T-202' && /- \[ \] \*\*T-201\*\*/.test(next)
    && /Red: Game\.Tests\.Fees\.Run/.test(handoff('T-201')) && /Expected: 1/.test(handoff('T-201')) && /Its log: /.test(handoff('T-201')), { a: { ...a, logs: a.logs?.slice(-5) }, note: handoff('T-201').slice(-900) });
  const owes = kit.read('.studio/train/unity-owes.json');
  ok('PB06-OWES', 'the lane owes that test, and train status says so', owes?.['T-201']?.tests?.join() === 'Game.Tests.Fees.Run' && /T-201 owes Game\.Tests\.Fees\.Run/.test(kit.status()), owes);
  const dry = kit.task('start', 'T-201', '--agent', 'claude-b', '--dry-run');
  const st = kit.task('start', 'T-201', '--agent', 'claude-b');
  ok('PB06-RESTART', 'a builder starts the same task again: no "queued" refusal, and the lane has left the queue, so train dequeue agrees', st.status === 0 && dry.status === 0 && !queue().includes('T-201')
    && /\*\*T-201\*\*/.test(fs.readFileSync(path.join(S, 'studio/NEXT.md'), 'utf8').split('## BACKLOG')[0]), { dry: said(dry).slice(-500), st: said(st).slice(-700), queue: queue() });
  w.commit('T-201', { 'notes.txt': 'not the fix\n' });
  const red = queueCli('T-201');
  ok('PB06-DOOR-RED', 'handed in with the owed test still red: the queue door refuses, naming it, and the lane has no seat', red.ok === false && red.error === 'owed-tests' && /Game\.Tests\.Fees\.Run/.test(red.message) && !queue().includes('T-201'), red);
  w.commit('T-201', { 'fees.on': null });
  const green = queueCli('T-201');
  const b = kit.train();
  ok('PB06-DOOR-GREEN', 'with the test green by name the lane is queued, owes nothing, and lands', green.ok === true && /green by name/.test(green.message) && b.landed?.join() === 'T-201' && !kit.read('.studio/train/unity-owes.json')?.['T-201'], { green, landed: b.landed, raw: b.raw, msg: b.message });
}

/** Owed tests that get no answer by name: refused once with the reason, then alone on a complete run, never for ever. */
async function unjudged() {
  const lane = async (cfg, fix) => {
    kit.board(ON_BOARD.slice(0, 2));
    const w = kit.world({ files: { 'base.txt': 'b\n' }, lanes: { 'T-201': own('Fees', 'fees.on'), 'T-202': { 'b.txt': 'b\n' } }, cfg });
    kit.train('board');
    if (cfg.landProbe === false) fs.rmSync(path.join(S, '.studio/train/unity-probe.json'), { force: true });
    const owes = Boolean(kit.read('.studio/train/unity-owes.json')?.['T-201']);
    w.commit('T-201', { 'fees.on': null, ...fix });
    const one = queueCli('T-201');
    const two = one.ok ? null : queueCli('T-201');
    const entry = (kit.read('.studio/train/unity-queue.json') || []).find((e) => e.task === 'T-201');
    return { owes, one, two, alone: entry?.alone === true, alerts: kit.events(/owed_unjudged/).length };
  };
  const broken = await lane({}, { 'probe-broken': 'x\n' });
  ok('PB06-DOOR-UNKNOWN', 'a by-name run that gives no answer: refused once with the reason, the second hand-in lands alone, one alert', broken.owes && broken.one.ok === false && /could not run by name/.test(broken.one.message)
    && broken.two?.ok === true && broken.alone && broken.alerts === 1, broken);
  const none = await lane({ landProbe: false }, {});
  ok('PB06-DOOR-NO-RUNNER', 'a studio whose land script runs no test by name: queued at once to land alone on a complete run, one alert', none.owes && none.one.ok === true && none.alone && none.alerts === 1, none);
}

/** train dequeue finds the engine by itself; a live queued lane still counts as queued. */
async function agree() {
  kit.board(ON_BOARD.slice(0, 1));
  kit.world({ files: { 'base.txt': 'b\n' }, lanes: { 'T-201': { 'a.txt': 'a\n' } } });
  const st = kit.task('start', 'T-201', '--agent', 'claude-c', '--dry-run');
  const code = `import { inAnyTrain, setHold } from ${JSON.stringify(pathToFileURL(path.join(S, 'harness/task-hold.mjs')).href)};
const before = inAnyTrain('T-201')?.engine; setHold('T-201', { trainHold: { by: 'unity-train', engine: 'unity', why: 'x', ownRed: { head: 'x', train: 't' } } });
const own = inAnyTrain('T-201'); setHold('T-201', { trainHold: { by: 'owner', engine: 'unity', why: 'x' } }); console.log(JSON.stringify({ before, own, person: inAnyTrain('T-201')?.engine })); setHold('T-201', { trainHold: null });`;
  const r = kit.node(['--input-type=module', '-e', code]);
  const seen = JSON.parse(r.stdout.trim().split('\n').pop() || '{}');
  ok('PB06-QUEUE-STATE', 'a queued lane and one a person holds count as in the train; one held for its own red does not', seen.before === 'unity' && seen.own === null && seen.person === 'unity', { seen, err: r.stderr.slice(-400), st: said(st).slice(-300) });
  const d = kit.task('train', 'dequeue', 'T-201', '--by', 'owner');
  ok('PB06-DEQUEUE', 'train dequeue without --engine takes the lane out of the engine queue it is in', d.status === 0 && !queue().includes('T-201'), said(d).slice(-500));
}

/** Stale lanes: merged with the target before they board, or handed back with the conflicts. */
async function stale() {
  // Every host is judged as a bare one: no git identity to borrow, as on a CI runner.
  // An empty file, not the null device: git on Windows cannot read that as a config file, and it needs its system config.
  const none = path.join(os.tmpdir(), `pb06-no-identity-${process.pid}.gitconfig`);
  fs.writeFileSync(none, '');
  Object.assign(kit.env, { GIT_CONFIG_GLOBAL: none }, process.platform === 'win32' ? {} : { GIT_CONFIG_NOSYSTEM: '1' });
  kit.board(ON_BOARD);
  const w = kit.world({ files: { 'base.txt': 'one\n', 'shared.txt': 'one\n' }, lanes: { 'T-201': { 'shared.txt': 'mine\n' }, 'T-202': { 'b.txt': 'b\n' }, 'T-203': { 'c.txt': 'c\n' } } });
  git(w.R, 'config', 'user.useConfigOnly', 'true');
  git(w.R, 'checkout', '-q', '--detach', 'port/main'); write(w.R, 'shared.txt', 'theirs\n'); git(w.R, 'add', '-A'); git(w.R, 'commit', '-qm', 'the target moved');
  git(w.R, 'branch', '-f', 'port/main', 'HEAD'); git(w.R, 'checkout', '-q', 'dev');
  const q = kit.read('.studio/train/unity-queue.json').map((e) => (e.task === 'T-203' ? e : { ...e, at: new Date(Date.now() - 30 * 3600000).toISOString() }));
  write(S, '.studio/train/unity-queue.json', JSON.stringify(q));
  const a = kit.train('board');
  const merged = git(w.R, 'log', '--format=%s', 'feat/t-202');
  ok('PB06-STALE', 'lanes queued over 24 h are merged with the target first: a clean one boards at its merged head, one that conflicts goes back with the file', a.landed?.includes('T-202') && a.landed?.includes('T-203') && a.dropped?.join() === 'T-201'
    && /shared\.txt/.test(handoff('T-201')) && /[Mm]erge/.test(merged), { landed: a.landed, dropped: a.dropped, merged, note: handoff('T-201').slice(-500), raw: a.raw, logs: a.logs?.slice(-6) });
}

try {
  await decide();
  await ownRed();
  await unjudged();
  await agree();
  await stale();
} finally { kit.end(); }
end('PB-06');
