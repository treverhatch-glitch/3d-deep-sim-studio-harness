#!/usr/bin/env node
/**
 * qa/verify-pb-05-admission.mjs — PB-05: builders start beside a land run on measured memory, a train that ended gives
 * queued builder starts five minutes before the next one, and no session starts on a task that waits for or rides a train.
 * The real admission pipeline, start gate, Line Producer plan and engine pass over temp studios; free RAM is the harness's
 * own stand-in reading (STUDIO_TEST_LIVE_MEM).   node qa/verify-pb-05-admission.mjs [--root <checkout>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checker, imp, worldKit, write } from './verify-pb-02-eject.mjs';

const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pb05-')));
for (const k of Object.keys(process.env)) if (/^(STUDIO_|AGENT_)/.test(k)) delete process.env[k];
process.env.AGENT_EVENTS_FILE = path.join(T, 'events.jsonl');
const { ok, end } = checker();
const J = JSON.stringify;
const { admissionDecision } = await imp('harness/pipelines/lane-hardware/core.mjs');
const LB = await imp('harness/pipelines/lane-hardware/land-builder.mjs').catch((e) => ({ missing: e.message }));
const MIN = 60000;
let n = 0;
/** A studio whose unity train holds a land run: kinds (measured runs), sample (GB its tree holds now), lock's extra fields. */
function studio({ game = {}, lock = {}, kinds = null, sampleGb = null, sampleAt = Date.now(), kind = 'land no-rules play-full' } = {}) {
  n += 1;
  const root = path.join(T, `s${n}`);
  write(root, 'studio/game.json', J({ engines: { unity: { land: 'x' } }, ...game }));
  write(root, '.studio/locks/unity-train.lock', J({ engine: 'unity', id: 'TR9', pid: process.pid, at: Date.now(), ramGb: 27.8, stage: 'land', ...lock }));
  if (kinds) write(root, '.studio/engine-ram.json', J({ unity: { kinds } }));
  if (sampleGb !== null) write(root, '.studio/engine/unity-samples/a.csv', `# ${J({ engine: 'unity', kind, pid: process.pid, at: Date.now() - 5 * MIN, everyMs: 10000 })}\n${sampleAt},6,1,60,20,${sampleGb},20,4,0\n`);
  return root;
}
const mem = (free, commit = 40) => (free === null ? 'fail' : J({ freeGb: free, commitUsedGb: 0, commitLimitGb: commit }));
const off = { diskGuard: null, agentGuard: null, lanesAtStart: null };
const ask = (root, free, o = {}) => { const r = admissionDecision({ kind: 'session', root, env: { STUDIO_TEST_LIVE_MEM: mem(free), ...o.env }, role: 'builder', key: `k${free}`, silent: true, deps: off, ...o }); return { ok: r.ok, why: r.why }; };
const runs = (gb, k = 5) => Array.from({ length: k }, (_, i) => ({ id: `r${i}`, at: Date.now() - i * 3600000, gb, cpu: 50, minutes: 40, when: 'middle', code: 0 }));

// ---------- 1. a small builder beside a land stage ----------
{
  const root = studio();
  const got = Object.fromEntries([6, 4.1, 3, 1, null].map((g) => [String(g), ask(root, g)]));
  ok('PB05-1', 'a land stage running (it claims 27.8 GB): with 6 GB free a 0.6 GB builder starts, with 1 GB it is refused with the reason, an unknown figure refuses',
    got['6'].ok && got['4.1'].ok && !got['3'].ok && !got['1'].ok && /1 GB of RAM free is under/.test(got['1'].why) && !got.null.ok && /unknown_ram/.test(got.null.why), got);
  const roomy = { env: { STUDIO_RAM_FLOOR_GB: '0', STUDIO_TEST_LIVE_MEM: mem(2.5) } };
  const guard = ask(root, 2.5, roomy);
  ok('PB05-1-MARGIN', 'the margin beside the stage holds by itself (the floor turned off): 2.5 GB free is under the session and 2 GB', !guard.ok && /beside the land stage \(the session 0\.6 GB \+ its reserve 2 GB\)/.test(guard.why), guard);
  const big = ask(root, 6, { env: { STUDIO_SESSION_RAM_GB: '3', STUDIO_TEST_LIVE_MEM: mem(6) } });
  const commit = ask(root, 6, { env: { STUDIO_TEST_LIVE_MEM: mem(6, 2) } });
  ok('PB05-1-BIG', 'a session of 3 GB is no small builder and keeps the stage\'s reserve; a commit limit with no room refuses a small one', !big.ok && !commit.ok && /commit/.test(commit.why), { big, commit });
  for (const i of [1, 2, 3, 4]) write(root, `.studio/locks/task_T-${i}.x.lock`, J({ key: `task:T-${i}`, owner: `b${i}`, claimedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 36e5).toISOString() }));
  const burst = [ask(root, 4.1), ask(root, 6)];
  ok('PB05-1-BURST', 'four builders claimed in the last 90 s are counted before their memory shows: at 4.1 GB a fifth waits, at 6 GB it starts', !burst[0].ok && burst[1].ok, burst);
}
// ---------- the reserve of a full run is what its measured peak still needs ----------
{
  const kinds = { 'land no-rules play-full': runs(20) };
  const lock = { full: { why: 'due' } };
  const at = studio({ lock, kinds, sampleGb: 19 });
  const near = [ask(at, 4.1), ask(at, 3.9)];
  const early = ask(studio({ lock, kinds, sampleGb: 4 }), 6);
  const unmeasured = ask(studio({ lock, sampleGb: 19 }), 6);
  const old = ask(studio({ lock, kinds, sampleGb: 19, sampleAt: Date.now() - 10 * MIN }), 6);
  ok('PB05-PEAK', 'beside a full run: 22 GB measured need less the 19 GB its tree holds now is kept free (3 GB and 1 for the builder); early in the run, with no measured run or an old sample the whole reserve holds',
    near[0].ok && !near[1].ok && !early.ok && !unmeasured.ok && !old.ok && /reserve 18 GB/.test(early.why) && /27\.8 GB/.test(unmeasured.why), { near, early, unmeasured, old });
}
// ---------- the supervisor's cap ----------
if (LB.missing) ok('PB05-CAP', 'the session cap beside a land', false, LB.missing);
else {
  const root = studio();
  const stage = { engine: 'unity', stage: 'land', reserveGb: 27.8, fullRun: false, source: 'fallback' };
  const cap = (free, running = 1, was = 0) => LB.besideLandCap({ cap: was, why: 'RAM' }, { root, configured: 6, stage, running, sessionGb: 0.6,
    deps: { headroom: () => ({ availRamGb: free, commitHeadroomGb: 30, commitApplies: true }) } }).cap;
  ok('PB05-CAP', 'the supervisor\'s cap beside a land is what runs now and what the free RAM carries: 6 GB: 5 more (6 at most), 4 GB: 3 more, 1 GB or unknown: as it was',
    J([cap(6), cap(4), cap(1), cap(null), cap(6, 1, 6)]) === '[6,4,0,0,6]', [cap(6), cap(4), cap(1), cap(null), cap(6, 1, 6)]);
}

// ---------- 2 and 3: in a copy of the studio ----------
const kit = worldKit('pb05');
try {
  const at = (rel) => J(pathToFileURL(path.join(kit.S, rel)).href);
  const probe = (name, body, env = {}) => {
    const f = write(kit.S, `.studio/${name}.mjs`, `${body}\n`);
    const r = kit.node([f], env);
    const line = String(r.stdout || '').split('\n').filter((l) => l.startsWith('OUT')).pop();
    return line ? JSON.parse(line.slice(3)) : { raw: `${r.stdout}${r.stderr}`.slice(-1500) };
  };
  kit.world({ files: { 'base.txt': 'b\n' }, lanes: { 'T-301': { 'a.txt': 'a\n' } } });
  const facts = (running, ready = ['T-311', 'T-312', 'T-313'], more = {}) => ({ pace: { maxAgents: 6, perRole: { builder: 6 }, label: 'p' }, rig: { known: false }, handbacks: [], inTrain: { 'T-301': 'a Unity train' },
    sessions: Array.from({ length: running }, (_, i) => ({ agent: `b${i}`, role: 'builder', running: true, task: `T-9${i}` })),
    tasks: [...ready, 'T-301'].map((id) => ({ id, title: id, role: 'builder', state: 'ready', priority: 'P1', meta: {} })), ...more });
  const pass = (f, endedMin, free = 6) => probe('pass', `import fs from 'node:fs';
const lp = await import(${at('harness/line-producer.mjs')});
fs.rmSync('.studio/line', { recursive: true, force: true });
fs.writeFileSync('.studio/train/unity-last.json', JSON.stringify({ id: 'TR8', at: new Date(Date.now() - ${endedMin} * 60000).toISOString() }));
let started = 0; const line = ${J(f)}; line.handbacks = new Set(line.handbacks);
const rows = await lp.enginePass({ line, deps: { root: process.cwd(), rigBudget: async () => ({ running: [], freeGb: 64 }), machine: { cpu: { busy: 0.1 } }, sessions: async () => [], startTrain: async () => { started += 1; return { pid: 1 }; } } });
const plan = lp.linePlan(line);
console.log('OUT' + JSON.stringify({ started, why: rows[0]?.why, order: plan.order, skip: plan.skipWhy }));`, { STUDIO_TEST_LIVE_MEM: mem(free), STUDIO_MACHINE_SCAN: 'on' });
  const got = { one: pass(facts(1), 1), full: pass(facts(6), 1), late: pass(facts(1), 5.1), none: pass(facts(1, []), 1), ram: pass(facts(1), 1, 1.5) };
  ok('PB05-2', 'a train ended 1 min ago, three tasks ready, 1 of 6 builders: the next automatic train waits and says so, and the three starts are the plan',
    got.one.started === 0 && /3 builder start\(s\) go first \(1 of 6 builders run; ready: T-311, T-312, T-313\): up to 4 min more .*train\.builderWindowMin/.test(got.one.why) && got.one.order?.join() === 'T-311,T-312,T-313', got.one);
  ok('PB05-2-BOUND', 'it starts at once with builders at target, 5 min after the last train, with no task to start, or with no RAM for a builder', ['full', 'late', 'none', 'ram'].every((k) => got[k].started === 1), got);
  ok('PB05-3-PLAN', 'the Line Producer skips the task that waits for the train and hands out the others', got.one.skip?.['T-301'] === 'refused_already_queued' && !got.one.order.includes('T-301'), got.one);
  const gate = (where) => probe('gate', `import fs from 'node:fs';
const { startGate } = await import(${at('harness/start-gate.mjs')});
fs.mkdirSync('.studio/locks', { recursive: true });
if (${J(where)} === 'riding') { fs.writeFileSync('.studio/train/unity-queue.json', '[]'); fs.writeFileSync('.studio/locks/unity-train.lock', JSON.stringify({ id: 'TR9', pid: process.pid, at: Date.now(), lanes: ['T-301'], stage: 'rules check' })); }
const off = Object.fromEntries(['registryReport', 'bibleGuard', 'styleLockGuard', 'diskGuard', 'ramGuard', 'launchGuard', 'agentGuard', 'lanesAtStart'].map((k) => [k, null]));
const go = (task) => { const r = startGate({ role: 'builder', tool: 'claude', byHand: true, caller: 'b1', task, rows: [], deps: { ...off, budgetStatus: () => [], exhaustedUntil: () => null, spendBreaker: () => null } }); return { allow: r.allow, reasons: r.reasons }; };
console.log('OUT' + JSON.stringify({ queued: go('T-301'), other: go('T-311') }));`);
  const g = { queued: gate('queued'), riding: gate('riding') };
  ok('PB05-3', 'an agent start on a task queued for a train, or aboard one, is refused, also by hand; another task starts', g.queued.queued?.allow === false && /T-301 is queued for the next train/.test(g.queued.queued.reasons.join())
    && g.riding.queued?.allow === false && /T-301 rides in TR9/.test(g.riding.queued.reasons.join()) && g.queued.other?.allow === true && g.riding.other?.allow === true, g);
  const cap = probe('cap', `import fs from 'node:fs';
const sx = await import(${at('harness/supervisor-extra.mjs')});
fs.mkdirSync('.studio/locks', { recursive: true });
fs.writeFileSync('.studio/locks/unity-train.lock', JSON.stringify({ engine: 'unity', id: 'TR9', pid: process.pid, at: Date.now(), ramGb: 27.8, stage: 'land' }));
console.log('OUT' + JSON.stringify(sx.besideLand ? await sx.besideLand({ cap: 0, why: 'RAM: 0 left' }, 4, process.cwd()) : { missing: 'supervisor-extra.mjs besideLand' }));`, { STUDIO_TEST_LIVE_MEM: mem(6), STUDIO_MACHINE_SCAN: 'on' });
  ok('PB05-CAP-WIRED', 'the supervisor\'s own step raises its cap of 0 beside a land with 6 GB free', cap.cap === 4 && /beside the unity land/.test(cap.why), cap);
} finally { kit.end(); }

const L = await imp('harness/config-schemas/land.mjs').catch((e) => ({ missing: e.message }));
if (L.missing) ok('PB05-CONFIG', 'the settings', false, L.missing);
else {
  const bad = L.default.validate({ train: { builderWindowMin: 9, builderMarginGb: 0, landWait: { maxMin: 'x', odd: 1 } } });
  const used = L.landSettings({ train: { builderWindowMin: 9, builderMarginGb: 3 } });
  ok('PB05-CONFIG', 'a window over 5 min, a margin under 1 GB, a bad or unknown wait setting are config errors; a bad value is not used', bad.length === 4 && !L.default.validate({}).length && used.builderWindowMin === 5 && used.builderMarginGb === 3, { bad, used });
}
fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
end('PB-05');
