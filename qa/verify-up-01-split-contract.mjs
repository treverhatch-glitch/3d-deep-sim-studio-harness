#!/usr/bin/env node
/**
 * qa/verify-up-01-split-contract.mjs — a task split by a plan gets parts that cannot collide, a contract they all read,
 * and an integrator that starts last. Runs the real `task split` in a scratch studio (its own board, holds and git), and
 * splitPlanCli with a stand-in where a step has to fail. Run: node qa/verify-up-01-split-contract.mjs (exit 0 = all pass).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'up-01-'));
const S = path.join(TMP, 'studio');
let pass = 0;
let total = 0;
async function check(id, what, fn) {
  total += 1;
  let r;
  try { r = await fn(); } catch (e) { r = { ok: false, detail: e.stack }; }
  if (r.ok) pass += 1;
  const why = r.ok ? '' : ` -> ${String(typeof r.detail === 'string' ? r.detail : JSON.stringify(r.detail)).slice(0, 1200)}`;
  console.log(`${r.ok ? 'PASS' : 'FAIL'} ${id}: ${what}${why}`);
}

// ---- the scratch studio ----
const DROP = /^(STUDIO_|CLAUDE|CODEX|CURSOR|AIDER|GEMINI|AGENT_|AI_AGENT|ANTHROPIC|OPENAI|VERTEX|GIT_|npm_)/i;
const EV = path.join(S, '.studio', 'events.jsonl');
const WHO = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x.invalid' };
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROP.test(k))), ...WHO, AGENT_EVENTS_FILE: EV, STUDIO_MAIN_ROOT: S,
  STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off',
  STUDIO_HOOKS_CHECK: 'off', STUDIO_WORKTREES: 'off', STUDIO_DONE_NOOP: 'allow', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
  STUDIO_LANDING_BUILD: 'off', STUDIO_TRAIN: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_OWNER_KEY: path.join(TMP, 'no-owner-key.pem'),
  STUDIO_VERIFY_KEY_DIR: path.join(TMP, 'verify-keys'), CI: '', GITHUB_ACTIONS: '',
};
const run = (args, env = {}) => spawnSync(process.execPath, args, { cwd: S, env: { ...ENV, ...env }, encoding: 'utf8', windowsHide: true, timeout: 180000 });
const task = (args, env) => run([path.join(S, 'harness', 'task.mjs'), ...args], env);
const git = (...a) => spawnSync('git', a, { cwd: S, env: ENV, encoding: 'utf8', windowsHide: true });
const put = (rel, text) => { const f = path.join(S, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const read = (rel) => { try { return fs.readFileSync(path.join(S, rel), 'utf8'); } catch { return ''; } };
const out = (r) => `${r.stdout || ''}${r.stderr || ''}`;
const holds = () => JSON.parse(read('studio/task-holds.json') || '{}').tasks || {};
const board = () => read('studio/NEXT.md').split('## DONE')[0];
const isDone = (id) => new RegExp(`- \\[x\\] \\*\\*${id}\\*\\*`).test(read('studio/DONE.md') + read('studio/NEXT.md').split('## DONE')[1]);
const events = () => read('.studio/events.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const added = (id) => events().filter((e) => e.type === 'task.added' && e.task === id).pop()?.meta || {};
const setGame = (split) => put('studio/game.json', `${JSON.stringify(split ? { split } : {}, null, 2)}\n`);
const url = (rel) => JSON.stringify(pathToFileURL(path.join(S, rel)).href);
/** Runs a module body in the scratch studio; its last line of JSON. */
const probe = (body, env) => {
  const r = run(['--input-type=module', '-e', body], env);
  try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { failed: out(r).slice(-900) }; }
};

function makeStudio() {
  const keep = (src) => !/[\\/](node_modules|\.git|\.studio|\.lanes)$/.test(src) && !/[\\/]qa[\\/]selftest[^\\/]*$/.test(src);
  for (const rel of ['harness', 'scripts', 'qa', 'studio', 'cartridges', 'package.json']) {
    if (fs.existsSync(path.join(REPO, rel))) fs.cpSync(path.join(REPO, rel), path.join(S, rel), { recursive: true, filter: keep });
  }
  for (const f of ['beta.json', 'task-holds.json', 'engine', 'mode.json', 'handoffs', 'bible', 'proposed.json', 'references/anchors.json']) {
    fs.rmSync(path.join(S, 'studio', f), { recursive: true, force: true });
  }
  setGame(null);
  put('studio/gates.json', `${JSON.stringify({ gates: [{ id: 'secrets', command: 'node scripts/secret-scan.mjs', required: true, lite: true }] })}\n`);
  put('studio/NEXT.md', '# Studio Task Queue\n\n## IN_PROGRESS\n\n## BACKLOG\n\n## DONE\n');
  put('studio/DONE.md', '# Done\n');
  for (const f of ['Assets/Game/Boats/Boat.cs', 'Assets/Game/Fees/Fee.cs', 'Assets/UI/Panel.cs', 'Assets/Shared/Registry.cs']) put(f, `${f}\n`);
  put('.gitignore', '.studio/\n');
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'studio', '--no-verify');
}

let seq = 0;
/** A new open task with this lane; its id. */
function parentTask(lane = 'Assets/Game,Assets/UI,Assets/Shared', more = []) {
  seq += 1;
  const r = task(['add', `Harbour feature number ${seq}`, '--role', 'builder', '--priority', 'P0', ...(lane ? ['--lane', lane] : ['--lane', 'all']), ...more]);
  const id = (out(r).match(/"id":\s*"(T-\d+)"/) || [])[1];
  if (!id) throw new Error(`no task: ${out(r).slice(-600)}`);
  return id;
}
const INTERFACE = 'INTERFACE-MARK FeeTable.For(Boat) returns whole cents';
const part = (title, scope, more = {}) => ({ title, scope, done: `${title} is seen in the harbour`, ...more });
const good = () => ({ interface: INTERFACE, integrator: { scope: ['Assets/Shared'] }, parts: [
  part('boats dock', ['Assets/Game/Boats/**'], { wiring: ['Assets/Shared/Registry.cs: register BoatDock'] }),
  part('fees are charged', ['Assets/Game/Fees']),
  part('the panel shows both', ['Assets/UI/*.cs'], { after: [1], wiring: ['Assets/Shared/Registry.cs: register DockPanel'] }),
] });
const planFile = (plan) => { const f = path.join(TMP, `plan-${seq}-${Math.random().toString(36).slice(2, 8)}.json`); fs.writeFileSync(f, JSON.stringify(plan)); return f; };
const split = (id, plan, env, by = 'overseer') => task(['split', id, '--plan', planFile(plan), '--by', by], env);
const kidsOf = (id) => (holds()[id]?.split?.children || []);

makeStudio();

// ---- the settings ----
await check('settings', 'split.maxParts is 6 and split.requireIntegrator true unless set; a value that is not allowed is named and not used', async () => {
  const m = await import(pathToFileURL(path.join(REPO, 'harness/config-schemas/split.mjs')).href);
  const bad = m.default.validate({ split: { maxParts: 0, requireIntegrator: 'yes', most: 1 } });
  const got = [m.splitSettings({}), m.splitSettings({ split: { maxParts: 2, requireIntegrator: false } }), m.splitSettings({ split: { maxParts: 0 } })];
  return { ok: JSON.stringify(got) === JSON.stringify([{ maxParts: 6, requireIntegrator: true }, { maxParts: 2, requireIntegrator: false },
    { maxParts: 6, requireIntegrator: true }]) && bad.length === 3 && !m.default.validate({}).length, detail: { got, bad } };
});

// ---- each refusal: exit 1, the reason said, nothing changed ----
const R = parentTask();
const refuses = (id, what, change, want, { on = R, game = null } = {}) => check(id, what, () => {
  setGame(game);
  const plan = good();
  const before = [read('studio/NEXT.md'), read('studio/task-holds.json')];
  const r = split(on, change(plan) || plan);
  const after = [read('studio/NEXT.md'), read('studio/task-holds.json')];
  setGame(null);
  const said = [].concat(want).filter((w) => !w.test(r.stderr));
  return { ok: r.status === 1 && !said.length && before.join() === after.join() && /Nothing was created/.test(r.stderr),
    detail: { status: r.status, missing: said.map(String), text: out(r).slice(-700), changed: before.join() !== after.join() } };
});
await refuses('refuse-overlap', 'two parts that can run together with overlapping globs', (p) => { p.parts[1].scope = ['Assets/Game/**/*.cs']; }, /parts 1 and 2 can run together and both hold/);
await refuses('refuse-overlap-case', 'overlap is read without case: one folder on Windows', (p) => {
  p.parts[0].scope = ['Assets/UI/fees']; p.parts[1].scope = ['Assets/UI/Fees']; p.parts[2].scope = ['Assets/Game/Fees'];
}, /parts 1 and 2 can run together/);
await refuses('refuse-outside', 'a scope outside the parent\'s lane, of a part and of the integrator', (p) => {
  p.parts[1].scope = ['Assets/Audio']; p.integrator.scope = ['Assets/Shared', 'Assets/Game2'];
}, [/part 2: Assets\/Audio is outside the parent's lane/, /the integrator: Assets\/Game2 is outside/]);
await refuses('refuse-escape', 'a scope that climbs out, names a drive or is the whole project', (p) => {
  p.parts[0].scope = ['Assets/Game/../../harness']; p.parts[1].scope = ['C:/x']; p.parts[2].scope = ['**/*.cs'];
}, [/part 1: scope .*not a path inside the project/, /part 2: scope .*not a path inside/, /part 3: scope .*whole project/]);
await refuses('refuse-cycle', 'a cycle in after', (p) => { p.parts[0].after = [3]; }, /parts 1, 3 wait for each other/);
await refuses('refuse-no-scope', 'a part without scope', (p) => { delete p.parts[1].scope; }, /part 2 has no scope/);
await refuses('refuse-no-done', 'a part without done', (p) => { p.parts[1].done = ' '; }, /part 2 has no done/);
await refuses('refuse-max', 'more parts than split.maxParts (set to 2)', () => {}, /3 parts, over split\.maxParts \(2\)/, { game: { maxParts: 2 } });
await refuses('refuse-wiring', 'a shared file in wiring that no integrator scope covers', (p) => { p.parts[1].wiring = ['Assets/Shared2/Other.cs: add the fee row']; }, /part 2: wiring names Assets\/Shared2\/Other\.cs, which the integrator's scope does not cover/);
await refuses('refuse-no-integrator', 'no integrator while split.requireIntegrator is true', (p) => { delete p.integrator; }, /the plan has no integrator/);
await refuses('refuse-key', 'a key the plan does not have, and text too long to be kept whole, are named rather than dropped', (p) => {
  p.parts[0].wirings = []; p.parts[1].wiring = [`Assets/Shared/Registry.cs: ${'x'.repeat(200)}`];
}, [/part 1: "wirings" is not a key/, /part 2: wiring .* over 160/]);
await refuses('refuse-all', 'every problem of a plan is said at once', (p) => {
  p.interface = ''; p.parts[0].after = [3]; delete p.parts[1].done; p.parts[1].scope = ['Assets/Game/Boats', 'Assets/Audio']; p.parts[2].wiring = ['Assets/X.cs: y'];
}, [/no interface/, /part 2 has no done/, /part 2: Assets\/Audio is outside/, /wait for each other/, /parts 1 and 2 can run together/, /part 3: wiring names Assets\/X\.cs/]);
await check('refuse-studio', 'a parent with no lane (the whole game) gives its parts the game\'s folders, never the studio\'s own', () => {
  const id = parentTask(null);
  const bad = good();
  bad.parts[1].scope = ['harness'];
  const r = split(id, bad);
  const ok = split(id, good());
  return { ok: r.status === 1 && /part 2: harness is outside the game/.test(r.stderr) && ok.status === 0 && kidsOf(id).length === 4, detail: [out(r).slice(-500), out(ok).slice(-500)] };
});
await check('refuse-in-progress', 'a parent somebody works on is not split under them, and a split task is not split twice', () => {
  const id = parentTask();
  task(['start', id, '--agent', 'claude-busy']);
  const a = split(id, good());
  task(['pause', id, '--agent', 'claude-busy', '--note', 'handing it to a planner']);
  const b = split(id, good());
  const c = split(id, good());
  return { ok: a.status === 1 && /is in progress/.test(a.stderr) && b.status === 0 && c.status === 1 && /already split into/.test(c.stderr) && kidsOf(id).length === 4,
    detail: [a, b, c].map((r) => `${r.status}: ${out(r).slice(-300)}`) };
});

// ---- a good plan ----
const P = parentTask();
task(['checklist', P, 'add', 'PARENT-ITEM the harbour master agrees']);
const made = split(P, good());
const [k1, k2, k3, joiner] = kidsOf(P);
await check('lanes', 'three parts and an integrator, each with its own folders: none the parent\'s, no two that clash, at the parent\'s priority', () => {
  const r = probe(`import { laneOf, lanesClash } from ${url('harness/task-hold.mjs')};
    const l = ${JSON.stringify([k1, k2, k3, joiner])}.map((x) => laneOf(x));
    console.log(JSON.stringify({ l, clash: l.flatMap((a, i) => l.slice(i + 1).filter((b) => lanesClash(a, b))) }));`);
  const want = ['Assets/Game/Boats', 'Assets/Game/Fees', 'Assets/UI', 'Assets/Shared'];
  return { ok: made.status === 0 && JSON.stringify(r.l) === JSON.stringify(want) && !r.clash.length && kidsOf(P).every((k) => board().includes(`**${k}** [P0]`)),
    detail: { r, made: out(made).slice(-900) } };
});
const why = (...ids) => probe(`import { holdReason } from ${url('harness/task-hold.mjs')}; import { parseNextQueue } from ${url('harness/task.mjs')};
  const q = parseNextQueue(); console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(ids)}.map((i) => [i, holdReason(i, q)]))));`);
await check('order', 'parts with nothing to wait for can start; part 3 waits for part 1; the integrator waits for all three; the parent starts no session', () => {
  const w = why(k1, k2, k3, joiner, P);
  const r = task(['start', joiner, '--agent', 'claude-early']);
  return { ok: w[k1] === null && w[k2] === null && String(w[k3]).includes(k1) && [k1, k2, k3].every((k) => String(w[joiner]).includes(k)) && /it is split into/.test(w[P]) && r.status !== 0,
    detail: { w, r: out(r).slice(-300) } };
});
await check('joiner-list', 'the integrator\'s checklist holds every part\'s wiring, the parent\'s own open items and the proof of the whole; the parent has no open item left', () => {
  const items = (holds()[joiner]?.checklist || []).map((i) => i.text);
  const rest = (holds()[P]?.checklist || []).map((i) => `${i.state}:${i.to}`);
  return { ok: items.length === 4 && /From part 1: .*register BoatDock/.test(items[0]) && /From part 3: .*register DockPanel/.test(items[1]) && /PARENT-ITEM/.test(items[2])
    && new RegExp(`Prove ${P} as a whole: changes exist`).test(items[3]) && rest.join() === `split:${joiner}`, detail: { items, rest } };
});
await check('brief', 'the brief of each part holds the interface, its paths, its done and what it leaves to the integrator, inside the marked block and nowhere else', () => {
  const r = probe(`import { buildFocus, renderFocus } from ${url('harness/focus.mjs')}; import { outsideUntrusted } from ${url('harness/untrusted.mjs')};
    const md = (i) => renderFocus(buildFocus(i)); const a = ${JSON.stringify([k1, k2, joiner, R])}.map(md);
    console.log(JSON.stringify({ a: a.map((x) => x.slice(x.indexOf('BEGIN: written'), x.indexOf('END: written'))), o: a.map((x) => outsideUntrusted(x).includes('INTERFACE-MARK')) }));`);
  const [a, b, j, other] = r.a || [];
  return { ok: Boolean(r.a) && [a, b, j].every((x) => x.includes(INTERFACE)) && !other.includes('INTERFACE-MARK') && r.o.every((x) => x === false)
    && a.includes('Your paths: Assets/Game/Boats/**') && a.includes('Done when: boats dock is seen') && a.includes(`Left to ${joiner}`) && a.includes(`checklist ${joiner} add`)
    && !b.includes('Left to') && j.includes('Proof of the whole:'), detail: r.failed || { a: a?.slice(0, 900), o: r.o } };
});
await check('parent-check', 'the parent keeps the state of the plan check ("not checked" when none is set up) with the plan\'s hash; one task.split event', () => {
  const c = holds()[P]?.planCheck;
  const e = events().filter((x) => x.type === 'task.split' && x.task === P);
  return { ok: c?.status === 'not checked' && /^[0-9a-f]{16}$/.test(c.hash) && c.hash === holds()[P].split.plan.hash && e.length === 1 && e[0].meta.integrator === joiner,
    detail: { c, e } };
});
await check('close', 'the parent stays open while its parts land and closes by itself when the integrator does', () => {
  const finish = (id) => {
    const s = task(['start', id, '--agent', `claude-${id.toLowerCase()}`]);
    for (const i of holds()[id]?.checklist || []) task(['checklist', id, 'done', i.text]);
    const d = task(['done', id, '--agent', `claude-${id.toLowerCase()}`, '--force', '--reason', 'a stand-in part closes on purpose']);
    return `${s.status}/${d.status} ${isDone(id) ? 'done' : out(d).slice(-300)}`;
  };
  const said = [finish(k1), finish(k2), finish(k3)];
  const waiting = why(joiner);
  const open = board().includes(`**${P}**`) && !isDone(P);
  said.push(finish(joiner));
  return { ok: [k1, k2, k3, joiner].every(isDone) && waiting[joiner] === null && open && isDone(P) && read('studio/DONE.md').includes(`split into ${[k1, k2, k3, joiner].join(', ')}`),
    detail: { said, waiting, open, P: isDone(P) } };
});
await check('done-when', 'the parent\'s done-condition is the integrator\'s too; phase and pillar go to every part; the parent\'s scope and size do not', () => {
  const id = parentTask('Assets/Game,Assets/UI,Assets/Shared', ['--done-when', 'node -e "process.exit(0)"', '--phase', '1', '--serves', 'pillar:Harbour', '--size', '3']);
  const r = split(id, good());
  const kids = kidsOf(id);
  const m = kids.map(added);
  return { ok: r.status === 0 && holds()[kids[3]]?.doneWhen?.cmd === 'node -e "process.exit(0)"' && !holds()[kids[0]]?.doneWhen && m.length === 4
    && m.every((x) => x.phase === 1 && x.serves === 'pillar:Harbour' && x.splitOf === id && !x.size), detail: { r: out(r).slice(-500), m } };
});
await check('no-integrator', 'with split.requireIntegrator false a plan may leave it out: the parent keeps its own items', () => {
  setGame({ requireIntegrator: false });
  const id = parentTask();
  task(['checklist', id, 'add', 'own item']);
  const p = good();
  delete p.integrator;
  for (const x of p.parts) delete x.wiring;
  const r = split(id, p);
  setGame(null);
  return { ok: r.status === 0 && kidsOf(id).length === 3 && holds()[id].checklist[0].state === 'open', detail: out(r).slice(-500) };
});

// ---- all or nothing, and the place where a check of the plan goes ----
/** splitPlanCli on the scratch board with parts of it replaced by `swap` (module code giving an object). */
const inside = (id, plan, swap) => probe(`import * as T from ${url('harness/task.mjs')}; import { splitPlanCli } from ${url('harness/task-checklist.mjs')};
  import { readHolds } from ${url('harness/task-hold.mjs')}; const log = []; const E = []; console.error = (...a) => E.push(a.join(' '));
  const real = { parseNextQueue: T.parseNextQueue, addTask: T.addTask, dropTask: T.dropTask, withBoard: T.withBoard,
    splitChild: () => ({ priority: 'P0', lane: 'Assets/Game,Assets/UI,Assets/Shared' }) };
  const n0 = T.parseNextQueue().backlog.length; const h0 = JSON.stringify(readHolds());
  const code = await splitPlanCli(${JSON.stringify(id)}, { by: 'overseer', plan: ${JSON.stringify(planFile(plan))} }, { ...real, ...(${swap}) });
  const h = readHolds(); console.log(JSON.stringify({ code, log, E, made: T.parseNextQueue().backlog.length - n0, same: JSON.stringify(h) === h0, h: h[${JSON.stringify(id)}] || {}, all: h }));`);
await check('all-or-nothing', 'a failure on the third part drops the two already made, puts the parent\'s hold back and says so', () => {
  const id = parentTask();
  task(['checklist', id, 'add', 'own item']);
  const r = inside(id, good(), '{ addTask: (o) => (log.push(o.title) === 3 ? { error: "gated", message: "STAND-IN no" } : T.addTask(o)) }');
  const dropped = events().filter((e) => e.type === 'task.dropped').length;
  return { ok: r.code === 1 && r.made === 0 && r.same && r.log?.length === 3 && dropped === 2 && /STAND-IN no/.test(r.E.join('\n')) && /Every part already made was dropped/.test(r.E.join('\n')),
    detail: { ...r, all: undefined, dropped } };
});
await check('all-or-nothing-throw', 'the same when the board throws at the integrator; a part that cannot be dropped is named and stays the parent\'s', () => {
  const id = parentTask();
  const a = inside(id, good(), '{ addTask: (o) => { if (/integrator/.test(o.title)) throw new Error("STAND-IN disk full"); return T.addTask(o); } }');
  const b = inside(id, good(), `{ addTask: (o) => (log.push(o.title) === 2 ? { error: "x", message: "STAND-IN no" } : T.addTask(o)),
    dropTask: () => ({ ok: false, message: "held" }) }`);
  return { ok: a.code === 1 && a.made === 0 && a.same && /disk full/.test(a.E.join()) && b.code === 1 && b.made === 1 && b.h.split.children.length === 1
    && b.E.join().includes(`could not be taken back: ${b.h.split.children[0]}`), detail: { a: { ...a, all: undefined }, b: { ...b, all: undefined } } };
});
await check('hook', 'a plan check is asked once, after the refusals and before a part exists, with the plan, its hash and the lane; its notes and items reach the parts', () => {
  const id = parentTask();
  const bad = good();
  bad.parts[0].after = [3];
  const asks = '{ checkPlan: async (x) => { log.push([x.id, x.hash, x.lane.length, x.plan.parts.length, T.parseNextQueue().backlog.length - n0]); return { go: true, status: "passed", why: "STAND-IN", integratorItems: ["Open blocker: X"], partNotes: { 2: ["NOTE-MARK"] } }; } }';
  const refused = inside(id, bad, asks);
  const r = inside(id, good(), asks);
  const plan = r.h.split?.plan;
  return { ok: refused.code === 1 && !refused.log.length && r.code === 0 && r.log.length === 1 && r.log[0].join() === `${id},${plan.hash},3,3,0` && r.h.planCheck.status === 'passed'
    && plan.parts[1].notes[0] === 'NOTE-MARK' && r.all[plan.integrator.id].checklist.some((i) => i.text === 'Open blocker: X'), detail: { refused: refused.E, r: { ...r, all: undefined } } };
});
await check('hook-stop', 'a check that says no makes no part and is kept on the parent; one that throws or answers nonsense never stops the split and is kept as "not checked"', () => {
  const [x, y, z] = [parentTask(), parentTask(), parentTask()];
  const a = inside(x, good(), '{ checkPlan: async () => ({ go: false, status: "refused", blockers: ["FeeTable has no For"] }) }');
  const b = inside(y, good(), '{ checkPlan: async () => { throw new Error("no route"); } }');
  const c = inside(z, good(), '{ checkPlan: async () => "looks fine" }');
  return { ok: a.code === 1 && a.made === 0 && a.h.planCheck.status === 'refused' && a.h.planCheck.blockers[0] === 'FeeTable has no For' && !a.h.split && /FeeTable has no For/.test(a.E.join())
    && b.code === 0 && b.h.planCheck.status === 'not checked' && /no route/.test(b.h.planCheck.why) && c.code === 0 && c.h.planCheck.status === 'not checked',
  detail: [a, b, c].map((r) => ({ ...r, all: undefined })) };
});

// ---- who may, and what stays ----
await check('who', 'a launched worker cannot set lanes through a plan; the planner given this split can, and only this one', () => {
  const big = parentTask('Assets/Game,Assets/UI,Assets/Shared', ['--size', '5']);
  const plan = events().filter((e) => e.type === 'task.added' && e.meta?.splits === big).pop()?.task;
  const other = parentTask();
  const planner = { STUDIO_ROLE: 'planner', STUDIO_LOCK_OWNER: 'planner-1', STUDIO_TASK_PIN: plan };
  const a = split(big, good(), { STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-w1' }, 'builder-w1');
  const b = split(other, good(), planner, 'planner-1');
  const c = split(big, good(), planner, 'planner-1');
  return { ok: Boolean(plan) && a.status === 1 && b.status === 1 && [a, b].every((r) => /Refused/.test(r.stderr)) && !kidsOf(other).length && c.status === 0 && kidsOf(big).length === 4,
    detail: { plan, r: [a, b, c].map((r) => `${r.status}: ${out(r).slice(-400)}`) } };
});
await check('every', '--every is as it was: a part for every n items, each with the parent\'s whole lane (both folders), no contract and no plan check', () => {
  const id = parentTask('Assets/Game,Assets/UI');
  for (const x of ['first thing', 'second thing']) task(['checklist', id, 'add', x]);
  const r = task(['split', id, '--every', '1', '--by', 'overseer']);
  const kids = kidsOf(id);
  const h = holds()[id];
  return { ok: r.status === 0 && kids.length === 2 && kids.every((k) => added(k).lane === 'Assets/Game,Assets/UI') && !h.split.plan && !h.planCheck
    && h.checklist.every((i) => i.state === 'split') && holds()[kids[0]].checklist.length === 1, detail: { r: out(r).slice(-500), h } };
});

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`UP-01 verify summary: ${pass}/${total} PASS`);
process.exit(pass === total ? 0 : 1);
