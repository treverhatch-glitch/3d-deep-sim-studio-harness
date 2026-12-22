#!/usr/bin/env node
/**
 * qa/verify-pb-08-overseer.mjs — one overseer command with evidence written first; a task whose work is on the target closes
 * by itself with the commit that carries it, and one in doubt stays open; an ask nobody answers names the overseer and the
 * command that answers it. Real commands, board and git repositories on a copy of this studio.
 *   node qa/verify-pb-08-overseer.mjs [--root <checkout>]     Exit 0 when every check passes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { REPO, checker, git, imp, worldKit, write } = await import('./verify-pb-02-eject.mjs');
const { ok, end } = checker();
const kit = worldKit('pb08');
const { S } = kit;
// Every commit has one time, so equal worlds have equal hashes: what one check settled must never decide the next.
process.env.GIT_AUTHOR_DATE = process.env.GIT_COMMITTER_DATE = new Date().toISOString();
const url = (rel) => JSON.stringify(pathToFileURL(path.join(S, rel)).href);
const said = (r) => `${r.stdout}${r.stderr}`.trim();
const boardText = (f) => { try { return fs.readFileSync(path.join(S, 'studio', f), 'utf8'); } catch { return ''; } };
const isDone = (t) => new RegExp(`- \\[x\\] \\*\\*${t}\\*\\*[^\n]*`).exec(`${boardText('NEXT.md')}\n${boardText('DONE.md')}`)?.[0] || '';
/** Runs a module's code in the studio copy: the body's return value, or { raw }. */
function inStudio(body) {
  const f = write(S, `.studio/drive-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.mjs`,
    `import(${url('harness/task.mjs')}).then(async () => { ${body} }).then((v) => console.log('DRIVE ' + JSON.stringify(v ?? null)), (e) => { console.log('DRIVE ' + JSON.stringify({ threw: e.stack })); });\n`);
  const r = kit.node([f]);
  const line = String(r.stdout).split('\n').find((l) => l.startsWith('DRIVE '));
  return line ? JSON.parse(line.slice(6)) : { raw: said(r).slice(-1500) };
}
const reasonOf = (t) => inStudio(`return (await import(${url('harness/auto-close.mjs')})).landedProof({ root: ${JSON.stringify(S)}, task: '${t}' });`).why || '';
/** What the pass knows of a task, for a failed check: its proof, what it settled earlier, its hold and its branches. */
const candidate = (t) => ({ proof: inStudio(`return (await import(${url('harness/auto-close.mjs')})).landedProof({ root: ${JSON.stringify(S)}, task: '${t}' });`),
  settled: kit.read('.studio/auto-close.json'), hold: kit.read('studio/task-holds.json')?.tasks?.[t], engine: kit.read('.studio/engine/tasks.json')?.[t], onBoard: boardText('NEXT.md').includes(t) });
const board = (tasks) => { fs.rmSync(path.join(S, 'studio', 'DONE.md'), { force: true }); kit.board(tasks); };
const pass = () => {
  fs.rmSync(path.join(S, '.studio', 'dep-cleanup.json'), { force: true });
  return inStudio(`const m = await import(${url('harness/dep-cleanup.mjs')}); return m.depCleanStatus({ act: true });`);
};
const engineTasks = (ids) => write(S, '.studio/engine/tasks.json', JSON.stringify(Object.fromEntries(ids.map((id) => [id,
  { engine: 'unity', track: 'engine:unity', branch: `feat/${id.toLowerCase()}` }]))));

/** A world whose target gains `onTarget` under another hash; the lanes are not queued. */
function world(lanes, onTarget, message = 'the same work, landed another way') {
  const w = kit.world({ files: { 'base.txt': 'b\n' }, lanes, queue: [] });
  engineTasks(Object.keys(lanes));
  const gate = git(w.R, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)).find((d) => /gate-/.test(d));
  w.put = (set, msg) => {
    git(gate, 'checkout', '-q', '--detach', 'port/main');
    for (const [f, t] of Object.entries(set)) { if (t === null) fs.rmSync(path.join(gate, f)); else write(gate, f, t); }
    git(gate, 'add', '-A');
    git(gate, 'commit', '-qm', msg);
    git(w.R, 'update-ref', 'refs/heads/port/main', git(gate, 'rev-parse', 'HEAD'));
    return git(gate, 'rev-parse', 'HEAD');
  };
  w.carrier = Object.keys(onTarget).length ? w.put(onTarget, message) : null;
  return w;
}

// ---------- landed work closes ----------

function landedCloses() {
  const lanes = { 'T-301': { 'a.txt': 'a\n', 'dir/b.txt': 'b\n' }, 'T-302': { 'c.txt': 'mine\n' }, 'T-303': { 'd.txt': 'd\n' } };
  board(Object.keys(lanes).map((id) => ({ id })));
  const w = world(lanes, { 'a.txt': 'a\n', 'dir/b.txt': 'b\n', 'c.txt': 'not the same\n' });
  const r = pass();
  const ev = kit.events(/^task\.closed\.already_done$/);
  ok('PB08-CLOSE', 'the Line Producer\'s pass closes a task whose lane is byte for byte on the target, with the carrier\'s sha, no key and no force',
    r.closed?.map((x) => x.task).join() === 'T-301' && isDone('T-301').includes(w.carrier.slice(0, 8)) && ev.length === 1 && ev[0].meta?.carrier === w.carrier
    && !kit.events(/^task\.forced$/).length, { r, done: isDone('T-301'), ev, carrier: w.carrier });
  ok('PB08-OPEN', 'a lane with another content on the target, and one that is not there at all, stay open', !isDone('T-302') && !isDone('T-303'), boardText('NEXT.md').slice(0, 600));
  const again = pass();
  ok('PB08-ONCE', 'a second pass closes nothing more and says nothing again', again.closed?.length === 0 && kit.events(/^task\.closed\.already_done$/).length === 1, again);
}

function doneCloses() {
  board([{ id: 'T-311' }, { id: 'T-312' }]);
  const w = world({ 'T-311': { 'a.txt': 'a\n' }, 'T-312': { 'b.txt': 'b\n' } }, { 'a.txt': 'a\n' });
  for (const t of ['T-311', 'T-312']) kit.task('start', t, '--agent', 'claude-b');
  const check = kit.task('done', 'T-311', '--agent', 'claude-b', '--check');
  const open = !isDone('T-311');
  const other = kit.task('done', 'T-311', '--agent', 'claude-c', '--train');
  const taken = !isDone('T-311');
  const r = kit.task('done', 'T-311', '--agent', 'claude-b', '--train');
  const held = fs.existsSync(path.join(S, '.studio', 'locks')) ? fs.readdirSync(path.join(S, '.studio', 'locks')).filter((f) => f.includes('T-311')) : [];
  ok('PB08-DONE', 'task done of work that is on the target closes the task there and then: exit 0, the sha, the claim released, no train',
    r.status === 0 && said(r).includes(w.carrier.slice(0, 8)) && isDone('T-311').includes(w.carrier.slice(0, 8)) && !held.length
    && !(kit.read('.studio/train/unity-queue.json') || []).length, { out: said(r).slice(-900), held });
  ok('PB08-DONE-CHECK', 'task done --check closes nothing, and another agent\'s claim is respected', open && taken, { check: said(check).slice(-300), other: said(other).slice(-300) });
  const n = kit.task('done', 'T-312', '--agent', 'claude-b', '--train');
  ok('PB08-DONE-REST', 'task done of a lane that is not on the target goes its normal way', !isDone('T-312') && !/on the unity target already/.test(said(n)), said(n).slice(-500));
}

/** Each doubt, one at a time: the same landed lane stays open, and the reason names the doubt. */
function doubts() {
  const lane = { 'T-321': { 'a.txt': 'a\n' } };
  const at = new Date(Date.now() + 60000).toISOString();
  const cases = [
    ['REOPENED', 'the task was reopened after that landing', () => write(S, 'studio/handoffs/T-321.md', `# notes\n\n## ${at} · producer (reopened)\nstill broken\n`), /reopen|no train landed/],
    ['SLICE', 'only a slice of it landed', () => fs.appendFileSync(path.join(S, '.studio', 'events.jsonl'), `${JSON.stringify({ ts: at, type: 'task.slice_landed', agent: 'train', task: 'T-321', msg: 'x' })}\n`), /reopen|no train landed/],
    ['UNDONE', 'the target took the work out again', (w) => w.put({ 'a.txt': null }, 'Revert T-321'), /not the same now/],
    ['UNSAVED', 'its lane copy has a file that is saved nowhere else', (w) => { git(w.R, 'worktree', 'add', '-q', path.join(kit.T, `wt-${kit.m}`), 'feat/t-321'); write(path.join(kit.T, `wt-${kit.m}`), 'new.txt', 'x'); }, /uncommitted/],
    ['CHECKLIST', 'a checklist item is open', () => write(S, 'studio/task-holds.json', JSON.stringify({ tasks: { 'T-321': { checklist: [{ text: 'the sound', state: 'open' }] } } })), /checklist/],
    ['HELD', 'a person holds it', () => write(S, 'studio/task-holds.json', JSON.stringify({ tasks: { 'T-321': { held: { by: 'owner', why: 'look first', at } } } })), /held/],
    ['CONDITION', 'its done-condition fails on the target', () => write(S, 'studio/task-holds.json', JSON.stringify({ tasks: { 'T-321': { doneWhen: { cmd: 'node -e "process.exit(3)"' } } } })), /done-condition/],
  ];
  for (const [id, what, make, why] of cases) {
    board([{ id: 'T-321' }]);
    const w = world(lane, lane['T-321']);
    make(w);
    const r = pass();
    ok(`PB08-DOUBT-${id}`, `landed, but ${what}: it stays open, with the reason`, !isDone('T-321') && why.test(r.kept?.find((x) => x.task === 'T-321')?.why || reasonOf('T-321')), { r, ...candidate('T-321') });
  }
}

/** A doubt that goes away without a commit: the very next pass closes the task, whatever the pass before it answered. */
function doubtsEnd() {
  const lane = { 'T-325': { 'a.txt': 'a\n' } };
  const start = () => { board([{ id: 'T-325' }]); return world(lane, lane['T-325']); };
  const check = (id, what, first, again) => ok(`PB08-AGAIN-${id}`, what, !first && Boolean(isDone('T-325')), { first, again, ...candidate('T-325') });
  const w = start();
  const copy = path.join(kit.T, `wt-again-${kit.m}`);
  git(w.R, 'worktree', 'add', '-q', copy, 'feat/t-325');
  write(copy, 'new.txt', 'x');
  pass();
  const dirty = isDone('T-325');
  fs.rmSync(path.join(copy, 'new.txt'));
  check('UNSAVED', 'the stray file of a landed lane is gone, no commit moved: the next pass closes the task', dirty, pass());
  start();
  const when = (cmd) => write(S, 'studio/task-holds.json', JSON.stringify({ tasks: { 'T-325': { doneWhen: { cmd } } } }));
  when('node -e "process.exit(3)"');
  pass();
  const failing = isDone('T-325');
  when('node -e "process.exit(0)"');
  check('CONDITION', 'a corrected done-condition is asked again, no commit moved', failing, pass());
  board([{ id: 'T-325' }]);
  const o = kit.world({ files: { 'base.txt': 'b\n' }, lanes: lane, queue: [] });
  engineTasks(['T-325']);
  git(o.R, 'checkout', '-q', 'feat/t-325');
  git(o.R, 'commit', '-q', '--allow-empty', '-m', 'last step\n\nStudio-Task: T-325');
  git(o.R, 'update-ref', 'refs/heads/port/main', 'HEAD');
  git(o.R, 'checkout', '-q', 'dev');
  pass();
  const early = isDone('T-325');
  fs.appendFileSync(path.join(S, '.studio', 'events.jsonl'), `${JSON.stringify({ ts: new Date(Date.now() + 5000).toISOString(), type: 'task.train.unity.landed', agent: 'unity-train', meta: { train: 'tr-9', engine: 'unity', lanes: ['T-325'] } })}\n`);
  check('EVENT', 'a pass that ran between the landing and the train\'s word for it does not lose the task', early, pass());
}

/** The lane itself is in the target (its own commits): a train's word and no revert are asked for. */
function ownCommits() {
  const setUp = (event) => {
    board([{ id: 'T-331' }]);
    const w = kit.world({ files: { 'base.txt': 'b\n' }, lanes: { 'T-331': { 'a.txt': 'a\n' } }, queue: [] });
    engineTasks(['T-331']);
    git(w.R, 'checkout', '-q', 'feat/t-331');
    git(w.R, 'commit', '-q', '--allow-empty', '-m', 'last step\n\nStudio-Task: T-331');
    const own = git(w.R, 'rev-parse', 'HEAD');
    git(w.R, 'checkout', '-q', 'dev');
    git(w.R, 'merge', '-q', '--no-ff', '-m', 'land T-331', 'feat/t-331');
    git(w.R, 'update-ref', 'refs/heads/port/main', 'HEAD');
    if (event) fs.appendFileSync(path.join(S, '.studio', 'events.jsonl'), `${JSON.stringify({ ts: new Date(Date.now() + 5000).toISOString(), type: 'task.train.unity.landed', agent: 'unity-train', meta: { train: 'tr-9', engine: 'unity', lanes: ['T-331'] } })}\n`);
    return { ...w, own };
  };
  const w = setUp(true);
  const r = pass();
  ok('PB08-OWN', 'a lane that is in the target whole, which a train landed and could not close, closes with its own commit', isDone('T-331').includes(w.own.slice(0, 8)), { r, own: w.own });
  setUp(false);
  const none = pass();
  ok('PB08-OWN-WORD', 'the same with no train\'s word for it stays open: a branch in the target is no proof of finished work', !isDone('T-331'), none);
  const u = setUp(true);
  git(u.R, 'commit', '-q', '--allow-empty', '-m', `Revert "land T-331"\n\nThis reverts commit ${git(u.R, 'rev-parse', 'HEAD')}.`);
  git(u.R, 'update-ref', 'refs/heads/port/main', 'HEAD');
  const back = pass();
  ok('PB08-OWN-REVERT', 'and one whose merge was reverted stays open', !isDone('T-331'), back);
}

/** The studio's own repository, and a task with work in both. */
function studioLane() {
  board([{ id: 'T-341' }, { id: 'T-342' }]);
  const w = world({ 'T-342': { 'e.txt': 'e\n' } }, { 'e.txt': 'e\n' });
  if (!fs.existsSync(path.join(S, '.git'))) { git(S, 'init', '-q', '-b', 'main'); write(S, '.gitignore', 'node_modules\n.studio/\n'); git(S, 'add', '-A'); git(S, 'commit', '-qm', 'studio'); }
  const lane = (name, set) => {
    git(S, 'checkout', '-q', '-b', name);
    for (const [f, t] of Object.entries(set)) write(S, f, t);
    git(S, 'add', '-f', ...Object.keys(set)); git(S, 'commit', '-qm', name);
    git(S, 'checkout', '-q', 'main');
  };
  lane('lane/a', { 'tools/a.txt': 'a\n' });
  lane('lane/b', { 'tools/b.txt': 'b\n' });
  write(S, 'tools/a.txt', 'a\n'); git(S, 'add', '-f', 'tools/a.txt'); git(S, 'commit', '-qm', 'landed by another lane');
  const carrier = git(S, 'rev-parse', 'HEAD');
  write(S, '.studio/lane-branches.json', JSON.stringify({ 'T-341': 'lane/a', 'T-342': 'lane/b' }));
  const r = pass();
  ok('PB08-STUDIO', 'a lane of the studio\'s own repository closes the same way', isDone('T-341').includes(carrier.slice(0, 8)), { r, carrier });
  ok('PB08-HALF', 'a task with work in two repositories stays open while one half is not landed', !isDone('T-342') && Boolean(w.carrier), r);
}

// ---------- the one command ----------

const logRows = () => { try { return fs.readFileSync(path.join(S, '.studio', 'overseer.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const overseer = (...a) => kit.node([path.join(S, 'harness', 'overseer.mjs'), ...a]);
const EV = ['--evidence', 'the log of train tr-1 names its test'];

async function command() {
  board([{ id: 'T-351', doing: true }]);
  const w = kit.world({ files: { 'base.txt': 'b\n' }, lanes: { 'T-351': { 'a.txt': 'a\n' } } });
  const hold = () => kit.read('studio/task-holds.json')?.tasks?.['T-351']?.trainHold;
  const state = () => kit.read('.studio/train/unity-two-phase.json');
  const { saveState, readState } = await imp('harness/two-phase-state.mjs');
  saveState(S, 'unity', { ...readState(S, 'unity'), hold: { why: 'a red after landing', at: new Date().toISOString() } });
  const bare = overseer('clear', '--by', 'watcher');
  ok('PB08-EVIDENCE', 'overseer clear without --evidence is refused: nothing is logged and the hold stands', bare.status === 2 && /--evidence/.test(said(bare)) && !logRows().length && Boolean(readState(S, 'unity').hold), said(bare));
  const clear = overseer('clear', '--engine', 'unity', '--by', 'watcher', ...EV);
  const rows = logRows();
  ok('PB08-CLEAR', 'with evidence it is logged (who, what, why, the result) and the existing command clears the hold', clear.status === 0 && !readState(S, 'unity').hold
    && rows.map((r) => r.phase).join() === 'start,end' && rows[0].by === 'watcher' && rows[0].action === 'clear' && /names its test/.test(rows[0].evidence.text) && rows[1].code === 0 && rows[0].id === rows[1].id, { out: said(clear), rows, state: state() });
  const file = write(kit.T, 'evidence.log', 'NUnit: Fees.Run failed\n');
  const h = overseer('hold', 'T-351', '--by', 'watcher', '--evidence', file);
  const held = hold();
  const rel = overseer('release', 'T-351', '--by', 'watcher', ...EV);
  const f = logRows().find((r) => r.action === 'hold')?.evidence;
  ok('PB08-HOLD', 'hold and release go to the train\'s own commands; a file is logged by its path, size and hash', h.status === 0 && held?.by === 'watcher' && rel.status === 0 && !hold()
    && f?.kind === 'file' && f.bytes === 23 && /^[0-9a-f]{64}$/.test(f.sha256) && !JSON.stringify(logRows()).includes('Fees.Run failed'), { h: said(h), held, rel: said(rel), f });
  const q = overseer('quarantine', 'add', '--test', 'Game.Tests.Fees.Run', '--task', 'T-351', '--by', 'watcher', ...EV);
  ok('PB08-QUARANTINE', 'quarantine add goes to the engine\'s own command', q.status === 0 && /Quarantined Game\.Tests\.Fees\.Run/.test(said(q)), said(q));
  const c = overseer('cancel', '--engine', 'unity', '--by', 'watcher', ...EV);
  const d = overseer('decide', 'tr-none', '--hold', 'T-999', '--by', 'watcher', ...EV);
  ok('PB08-REST', 'cancel and decide reach their commands, whose refusals and exit codes come back and are logged', c.status === 1 && /No Unity train is running/i.test(said(c)) && d.status === 1 && /T-999/.test(said(d))
    && logRows().filter((r) => r.phase === 'end' && ['cancel', 'decide'].includes(r.action)).every((r) => r.code === 1), { c: said(c), d: said(d) });
  const n = logRows().length;
  const bad = [overseer('hold', 'T-351', '--by', 'builder-s3', ...EV), overseer('clear', '--by', 'watcher', '--force', 'x', ...EV), overseer('clear', '--by', 'watcher', '--evidence', 'ok'),
    overseer('clear', '--by', 'watcher', '--evidence', 'logs/none.txt'), overseer('hold', '--by', 'watcher', ...EV), overseer('clear', ...EV)];
  ok('PB08-REFUSE', 'a worker, an unknown flag, empty words, a file that is not there, no subject and no name are refused before anything is logged or run',
    bad.every((r) => r.status === 1 || r.status === 2) && logRows().length === n && !hold(), bad.map((r) => [r.status, said(r).slice(0, 160)]));
  const close = overseer('close', 'T-351', '--by', 'watcher', ...EV);
  const kept = !isDone('T-351');
  git(w.R, 'checkout', '-q', '--detach', 'port/main'); write(w.R, 'a.txt', 'a\n'); git(w.R, 'add', '-A'); git(w.R, 'commit', '-qm', 'other'); git(w.R, 'update-ref', 'refs/heads/port/main', 'HEAD');
  write(S, '.studio/train/unity-queue.json', '[]'); engineTasks(['T-351']);
  const closed = overseer('close', 'T-351', '--by', 'watcher', ...EV);
  ok('PB08-CLOSE-CMD', 'overseer close is refused while the work is not on the target and closes once it is: it is no force', close.status === 1 && kept && closed.status === 0 && Boolean(isDone('T-351')), { close: said(close), closed: said(closed) });
  const stage = overseer();
  ok('PB08-OLD', 'the stage, role and sheet commands answer as before', stage.status === 0 && /^Overseer: /.test(stage.stdout) && overseer('role').status === 0 && overseer('sheet').status === 0, said(stage).slice(0, 300));
}

async function order() {
  let m = null;
  try { m = await imp('harness/overseer-command.mjs'); } catch (err) { ok('PB08-FIRST', 'the overseer command is there', false, err.message); return; }
  const root = path.join(kit.T, 'log-root');
  const file = path.join(root, '.studio', 'overseer.jsonl');
  const argv = ['clear', '--by', 'watcher', '--evidence', 'key=abcdefghij0123456789ABCDEFGH seen in the log'];
  let atRun = '';
  const code = await m.overseerCommand(argv, { root, env: {}, deps: { run: () => { atRun = fs.readFileSync(file, 'utf8'); return 0; } } });
  ok('PB08-FIRST', 'the line with who and why is on disk before the action starts, and a key in the evidence is not', code === 0 && /"phase":"start"/.test(atRun) && /"by":"watcher"/.test(atRun) && !/abcdefghij0123/.test(atRun), atRun);
  fs.rmSync(file); fs.mkdirSync(file);
  let ran = false;
  const no = await m.overseerCommand(argv, { root, env: {}, deps: { run: () => { ran = true; return 0; } } });
  ok('PB08-NO-LOG', 'an action whose line cannot be written does not run', no === 1 && !ran, { no, ran });
}

// ---------- asks ----------

async function asks() {
  const A = await imp('harness/ask-escalate.mjs');
  const { callSites, codeReader } = await imp('harness/pipelines/graph.mjs');
  const now = Date.parse('2026-12-09T12:00:00Z');
  const ago = (m) => new Date(now - m * 60000).toISOString();
  const ask = (n, m) => ({ ts: ago(m), type: 'agent.ask', agent: `builder-q${n}`, to: 'producer', task: `T-${n}`, msg: 'which scene owns the gate?' });
  const root = path.join(kit.T, 'asks');
  const run = (events, game) => {
    fs.rmSync(root, { recursive: true, force: true });
    if (game) write(root, 'studio/game.json', JSON.stringify(game));
    write(root, 'studio/overseer.json', '{"agent":"watcher-o"}');
    const said0 = [];
    const deps = { root, emit: () => {}, notice: (n) => said0.push(n.text), overseer: 'watcher-o' };
    A.escalateAsks({ events: [], now: now - 3600000, deps });
    A.escalateAsks({ events, now, deps });
    return said0;
  };
  const text = run([ask(1, 31), ask(2, 29)]);
  ok('PB08-ASK', 'an ask unanswered for 30 minutes is one line for the Studio Status that names the overseer and carries the command that answers it', text.length === 1 && text[0].startsWith('watcher-o: builder-q1 asked') && /`node harness\/event\.mjs .*--to builder-q1 --task T-1 --msg "<answer>"`/.test(text[0]), text);
  const cmd = /`node (harness\/event\.mjs [^`]*)`/.exec(text[0] || '')?.[1];
  kit.world({ files: { 'base.txt': 'b\n' }, lanes: {} });
  if (cmd) kit.node(cmd.replace('<you>', 'watcher-o').replace('"<answer>"', 'gate.unity').split(' '));
  const answers = kit.events(/^agent\.answer$/);
  ok('PB08-ANSWER', 'that command, run as it is written, answers the ask', answers.length === 1 && A.unansweredAsks([ask(1, 31), ...answers], now + 60000).length === 0, { cmd, answers });
  ok('PB08-ASK-SET', 'the minutes are studio/game.json overseer.askAfterMin', run([ask(1, 12)], { overseer: { askAfterMin: 10 } }).length === 1 && run([ask(1, 12)]).length === 0, null);
  const line = A.blockingAsksLine([{ task: 'T-1', agent: 'b', ageMin: 31 }, { task: 'T-2', agent: 'c', ageMin: 40 }, { task: 'T-3', agent: 'd', ageMin: 40 }], [{ id: 'T-1', priority: 'P0' }, { id: 'T-3', priority: 'P2' }], [{ task: 'T-2' }]);
  const calls = (from, to) => callSites(codeReader(REPO), from, to).sites.filter((x) => x.kind === 'call').length;
  ok('PB08-ASK-COUNT', 'asks that block a P0 or a chain-breaker are counted, in the Line Producer\'s line and from the watchdog\'s pass, with no switch', /^2 unanswered asks/.test(line)
    && calls('harness/line-producer.mjs#cli', 'harness/ask-escalate.mjs#blockingAsksLine') > 0 && calls('harness/watchdog.mjs#watchdogPass', 'harness/ask-escalate.mjs#escalateAsks') > 0, line);
}

async function config() {
  let f = null;
  try { f = (await imp('harness/config-schemas/overseer.mjs')).default; } catch (err) { ok('PB08-CONFIG', 'the overseer settings are there', false, err.message); return; }
  const n = (o) => f.validate(o).length;
  ok('PB08-CONFIG', 'overseer.* takes askAfterMin from 5 to 1440 and nothing else', n({}) === 0 && n({ overseer: { askAfterMin: 45 } }) === 0 && n({ overseer: { askAfterMin: 1 } }) === 1 && n({ overseer: { soon: 1 } }) === 1 && n({ overseer: 3 }) === 1, null);
}

try {
  for (const part of [landedCloses, doneCloses, doubts, doubtsEnd, ownCommits, studioLane, command, order, asks, config]) {
    try { await part(); } catch (err) { ok(`PB08-${part.name.toUpperCase()}`, `${part.name} ran to its end`, false, err.stack); }
  }
} finally { kit.end(); }
end('PB-08');
