/**
 * qa/selftest-340e.mjs — 3.40 (e): no relaunch onto a task the environment blocks, and no Producer wake for what it
 * cannot clear. `task pause --cause env|scope|blocked|train|other` (meta.cause, the attempt record); env and scope park
 * the task; the same cause twice trips the breaker; a refused start for a missing lane copy records cause env without
 * the agent; the "nothing can start" wake is skipped when only parked, held or train tasks wait.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { guardSyncOf, out, readJsonl as readEvents } from './kit.mjs';

export async function selftest340E({ dir, run, report, tmpRoot }) {
  const base = { STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_AGENT_TOOL: '', STUDIO_BUILDER_TOOL: '', STUDIO_BUILDER_CMD: '', STUDIO_AGENT_CMD: '', STUDIO_WATCHDOG_LAUNCH: 'off', STUDIO_AUTO_TRICKS: '0', STUDIO_LANE_INFER: 'off', STUDIO_FLOW_IDLE_MIN: '999', STUDIO_LOCK_OWNER: '', STUDIO_ATTEMPTS: 'record' };
  const guard = guardSyncOf(report);
  let n = 0;
  const probe = (code, env = {}) => {
    const u = (rel) => JSON.stringify(pathToFileURL(path.join(dir, rel)).href);
    const f = path.join(tmpRoot, `p340e-${++n}-${process.pid}.mjs`);
    fs.writeFileSync(f, code(u));
    const r = run(dir, `node "${f}"`, { ...base, ...env });
    try { return JSON.parse(r.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop()); } catch { return { error: out(r) }; }
  };
  const cli = (args, env) => run(dir, `node harness/task.mjs ${args}`, { ...base, ...env });
  const evFile = path.join(dir, '.studio', 'events-340e.jsonl');
  const env = { AGENT_EVENTS_FILE: evFile };
  const add = (title) => (cli(`add "${title}" --role builder`, env).stdout.match(/"id":\s*"(T-\d+)"/) || [])[1];
  const state = (id) => probe((u) => `import { readHolds, holdReason } from ${u('harness/task-hold.mjs')};
import { startRefusal, lastAttempt } from ${u('harness/attempts.mjs')};
import { parseNextQueue } from ${u('harness/task.mjs')};
const q = parseNextQueue();
console.log(JSON.stringify({ parked: readHolds()[${JSON.stringify(id)}]?.parked || null, refusal: startRefusal(${JSON.stringify(id)}, { role: 'builder', q })?.kind || null, attempt: lastAttempt(${JSON.stringify(id)}) }));`, env);
  const pausedMeta = (id) => readEvents(evFile).filter((e) => e.type === 'task.paused' && e.task === id).map((e) => e.meta || {});
  const handBack = (id, who, note, cause) => { cli(`start ${id} --agent ${who}`, env); return cli(`pause ${id} --agent ${who} --note "${note}"${cause ? ` --cause ${cause}` : ''}`, env); };

  // e1, e2: --cause env parks, the pick skips it; an unblock lets it start again
  const t1 = add('E1 lane path missing');
  const hb = handBack(t1, 'e-a1', 'The lane path ./lane/x does not exist here', 'env');
  const s1 = state(t1);
  guard('3.40 (e1) a hand-back with --cause env parks the task ("environment: <first line>"), the cause rides on the event (meta.cause) and the attempt record, and the start pick refuses it (fails before this change: --cause was ignored and the task was offered again)', () => [
    s1.parked && /^environment: The lane path/.test(s1.parked.why) && pausedMeta(t1).at(-1)?.cause === 'env' && s1.attempt?.cause === 'env' && s1.refusal === 'held', JSON.stringify({ s1, m: pausedMeta(t1), hb: out(hb).slice(0, 300) })]);
  const un = cli(`unblock ${t1} --by e-person`, env);
  const s2 = state(t1);
  guard('3.40 (e2) after an unblock the pick takes the task again', () => [!s2.parked && s2.refusal === null, JSON.stringify({ s2, un: out(un).slice(0, 300) })]);

  // e3: a refused start for a missing lane copy (no agent involved) records cause env; the second parks
  const t3 = add('E3 refused start');
  cli(`start ${t3} --agent e-a3`, env); cli(`pause ${t3} --agent e-a3 --note "back to the queue"`, env);
  const ev = (ts) => ({ ts, type: 'agent.start_refused', agent: 'launcher-x', task: t3, status: 'warn', msg: 'Not started: no lane copy could be made for launcher-x (git worktree add failed)', meta: { role: 'builder', dir: '.lanes/launcher-x', error: 'git worktree add failed' } });
  const pass = (events) => probe((u) => `import { gatherFacts } from ${u('harness/line-producer.mjs')};
import { readHolds } from ${u('harness/task-hold.mjs')};
import { lastAttempt } from ${u('harness/attempts.mjs')};
await gatherFacts({ now: Date.now(), env: { STUDIO_LINE_PRODUCER: 'on' }, deps: { events: ${JSON.stringify(events)}, sessions: [], rig: { ok: true } } });
console.log(JSON.stringify({ parked: readHolds()[${JSON.stringify(t3)}]?.parked || null, attempt: lastAttempt(${JSON.stringify(t3)}) }));`, env);
  const at1 = new Date(Date.now() + 1000).toISOString(); const at2 = new Date(Date.now() + 2000).toISOString();
  const p1 = pass([ev(at1)]); const p1b = pass([ev(at1)]); const p2 = pass([ev(at1), ev(at2)]);
  guard('3.40 (e3) a launcher-refused start for a missing lane copy records cause env on the attempt without the agent; seen twice by the same pass it is one record; a second refusal in a row parks the task (fails before this change: no cause, nothing recorded)', () => [
    p1.attempt?.cause === 'env' && !p1.parked && p1b.attempt?.n === p1.attempt?.n && p2.attempt?.n === p1.attempt.n + 1 && /^environment:/.test(p2.parked?.why || ''), JSON.stringify({ p1, p1b, p2 })]);

  // e4: two hand-backs with the same cause trip the breaker though the notes differ
  const t4 = add('E4 waits twice');
  handBack(t4, 'e-a4', 'Cannot go on: the staging token is missing', 'blocked');
  const mid = state(t4);
  handBack(t4, 'e-a5', 'The export job has not finished, nothing to test yet', 'blocked');
  const s4 = state(t4);
  guard('3.40 (e4) two hand-backs in a row with the same --cause (blocked) trip the breaker though their notes differ; one does not (fails before this change: the free-text keys differ, no trip)', () => [
    !mid.parked && s4.parked?.breaker === true && /same cause \(blocked\)/.test(s4.parked.why), JSON.stringify({ mid, s4 })]);

  // e7: no --cause behaves as before
  const t7 = add('E7 plain');
  handBack(t7, 'e-a7', 'The lane path ./lane/y does not exist here');
  const s7 = state(t7);
  guard('3.40 (e7) a hand-back with no --cause is not parked, has no meta.cause and no attempt cause (as before)', () => [
    !s7.parked && pausedMeta(t7).at(-1)?.cause === undefined && s7.attempt && s7.attempt.cause === undefined, JSON.stringify({ s7, m: pausedMeta(t7) })]);
  const bad = cli(`pause ${t7} --agent e-a7 --note x --cause nonsense`, env);
  guard('3.40 (e8) --cause takes only env, scope, blocked, train, other', () => [bad.status === 1 && /--cause takes one of/.test(out(bad)), out(bad).slice(0, 300)]);

  // e5, e6: the "nothing can start" wake
  const refill = (tasks, holds, inTrain = []) => probe((u) => `import { refillPass } from ${u('harness/producer-refill.mjs')};
const tasks = ${JSON.stringify(tasks)}.map((id) => ({ id, title: 'x ' + id, role: 'builder', priority: 'P1' }));
const wakes = []; const events = [];
const r = await refillPass({ min: 2, deps: { queue: { inProgress: [], backlog: tasks, done: [] }, canStart: () => false, holds: ${JSON.stringify(holds)}, inTrain: (id) => ${JSON.stringify(inTrain)}.includes(id), wake: (w) => { wakes.push(w); return { started: true }; }, events } });
console.log(JSON.stringify({ wakes, skipped: r.skipped || null }));`, { ...env, STUDIO_REFILL_WAKE: 'on' });
  const r5 = refill(['T-901', 'T-902', 'T-903'], { 'T-901': { parked: { by: 'x' } }, 'T-902': { held: true }, 'T-903': { after: ['T-901'] } }, []);
  const r5b = refill(['T-901', 'T-902'], { 'T-901': { parked: { by: 'x' } } }, ['T-902']);
  const skips = readEvents(evFile).filter((e) => e.type === 'line.producer_wake_skipped');
  guard('3.40 (e5) with every open task parked, held, queued for a train or waiting only for such a task: no wake, and a line.producer_wake_skipped event with the counts per state, once an hour (fails before this change: the Producer was woken "nothing can start")', () => [
    r5.wakes?.length === 0 && r5.skipped && r5b.wakes?.length === 0 && skips.length >= 1 && skips[0].meta?.counts?.parked === 1 && skips[0].meta?.counts?.held === 1 && skips[0].meta?.counts?.waits === 1, JSON.stringify({ r5, r5b, skips: skips.map((e) => e.meta) })]);
  const r6 = refill(['T-911', 'T-912', 'T-913'], { 'T-911': { parked: { by: 'x' } }, 'T-912': { held: true } }, []);
  const r6b = refill(['T-921', 'T-922'], { 'T-921': { parked: { by: 'x' } }, 'T-922': { after: ['T-923'] } }, []);
  guard('3.40 (e6) one task a planning session could unblock among them (no hold; or waiting for a task that is not on the board): the wake fires as today', () => [
    r6.wakes?.length === 1 && /^nothing can start/.test(r6.wakes[0]) && r6b.wakes?.length === 1, JSON.stringify({ r6, r6b })]);
}
