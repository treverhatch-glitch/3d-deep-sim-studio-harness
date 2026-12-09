/**
 * qa/selftest-340w2.mjs — 3.40 (w2): four follow-ups, each under the switch of the part it completes.
 *   w2-1/i1: probe on and accept-tests share one "a person or the overseer" test (harness/permission.mjs); a matrix of
 *   callers runs through all four commands that ask who may (probe on, accept-tests, train unalone, --off).
 *   w2-2: `engine accept-tests` reaches the same function as `queue-compile accept-tests`.
 *   w2-3/off: STUDIO_FAILURE_CLASS puts meta.class on a refused start (task.start_refused, agent.start.refused).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { eventsOf, gitAsT as g, guardCap3000Of, out, writeIn as write } from './kit.mjs';

// What each command said on 8 December before this part, per caller (yes / no: refused for who is asking / other).
const BEFORE = {
  person: { probe: 'yes', accept: 'yes', unalone: 'yes', off: 'yes' },
  overseer: { probe: 'yes', accept: 'yes', unalone: 'yes', off: 'no' },
  worker: { probe: 'no', accept: 'no', unalone: 'no', off: 'no' },
  shell: { probe: 'no', accept: 'no', unalone: 'no', off: 'no' },
  cleared: { probe: 'no', accept: 'no', unalone: 'no', off: 'no' },
  blank: { probe: 'yes', accept: 'yes', unalone: 'yes', off: 'yes' },
  roleOvr: { probe: 'no', accept: 'no', unalone: 'no', off: 'no' },
  otherBy: { probe: 'no', accept: 'no', unalone: 'yes', off: 'no' },
  pin: { probe: 'no', accept: 'no', unalone: 'no', off: 'no' }, // a pinned session is an agent (since the follow-up; was yes in all four)
  pinOvr: { probe: 'no', accept: 'no', unalone: 'no', off: 'no' },
};

export async function selftest340W2({ dir, run, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const url = (rel) => JSON.stringify(pathToFileURL(path.join(dir, rel)).href);
  const T = path.join(tmpRoot, `340w2-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const evFile = path.join(T, 'events.jsonl');
  const base = { ...clean, STUDIO_TASK_BUDGET: 'off', STUDIO_WATCHDOG: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_GAME: 'demo', STUDIO_OWNER_KEY: path.join(T, 'no-owner-key.pem'), AGENT_EVENTS_FILE: evFile, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const evs = eventsOf(evFile);

  // ---- the studio: dir as a repo with a board; and R, a small repo that names an overseer ----
  fs.rmSync(path.join(dir, '.studio'), { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
  g(dir, 'init', '-q', '-b', 'main'); g(dir, 'add', '-A'); g(dir, 'commit', '-qm', 'studio');
  const R = path.join(T, 'overseer-root');
  write(R, 'studio/overseer.json', `${JSON.stringify({ stage: 1, agent: 'ovr' })}\n`);
  g(R, 'init', '-q', '-b', 'main'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'overseer');
  const HEAD = 'a'.repeat(40);

  // ---- w2-1: one process per caller; the four commands, each from a fresh state ----
  const matrixScript = path.join(T, 'matrix.mjs');
  fs.writeFileSync(matrixScript, `import fs from 'node:fs'; import path from 'node:path';
const [R, by] = process.argv.slice(2);
const ev = await import(${url('harness/event.mjs')});
const perm = await import(${url('harness/permission.mjs')});
const { probeOn } = await import(${url('harness/unity-train.mjs')});
const { acceptUnproven } = await import(${url('harness/queue-compile.mjs')});
const { unaloneLane } = await import(${url('harness/train-hold.mjs')});
const { winddownOff, winddownSpin, SPIN_FILE } = await import(${url('harness/winddown.mjs')});
const put = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
const env = process.env; const why = 'matrix';
const say = (ok, no, text) => (ok ? 'yes' : no.test(String(text)) ? 'no' : 'other: ' + String(text).slice(0, 120));
put(path.join(R, '.studio/train/unity-probe.json'), JSON.stringify({ revoked: true, honoured: false, why: 'moved', at: '2026-12-05T03:29:00.000Z' }));
const probe = probeOn(R, { engine: 'unity', by, why, env });
const accept = acceptUnproven(R, { engine: 'unity', task: 'T-1', head: ${JSON.stringify(HEAD)}, by, why, env });
put(path.join(R, '.studio/train/unity-queue.json'), JSON.stringify([{ task: 'T-1', agent: 'a', branch: 'b', head: ${JSON.stringify(HEAD)}, at: new Date().toISOString(), alone: true, aloneBy: 'train' }]));
const un = await unaloneLane(R, { task: 'T-1', engine: 'unity', by, why, env: { ...env, STUDIO_STORM_GUARD: 'on' } });
put(SPIN_FILE(), JSON.stringify({ at: new Date().toISOString(), by: 'x', why: 'matrix' }));
const off = await winddownOff({ by, permission: '', env });
fs.rmSync(SPIN_FILE(), { force: true });
const sp = await winddownSpin({ by, why, env });
fs.rmSync(SPIN_FILE(), { force: true });
const h = typeof perm.personOrOverseer === 'function' ? (perm.personOrOverseer({ by, env, overseer: 'ovr', what: 'x' }) ? 'no' : 'yes') : 'none';
console.log(JSON.stringify({ probe: say(probe.ok, /Refused/, probe.message), accept: say(accept.ok, /Refused/, accept.message), unalone: say(un.ok, /Only a person in their own terminal/, un.message), off: say(off.code === 0 && !fs.existsSync(SPIN_FILE()), /Refused|Say who/, off.text), helper: h, spin: sp.code === 0 ? 'yes' : 'no' }));
`);
  const ROWS = {
    person: [{}, 'pat'],
    overseer: [{ STUDIO_LOCK_OWNER: 'ovr' }, 'ovr'],
    worker: [{ CLAUDECODE: '1', STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-a' }, 'pat'],
    shell: [{ CLAUDECODE: '1' }, 'pat'],
    cleared: [{ CLAUDECODE: '', AI_AGENT: '', CODEX_SANDBOX: '', GEMINI_CLI: '', STUDIO_LOCK_OWNER: 'builder-a' }, 'pat'],
    blank: [{ CLAUDECODE: ' ', AI_AGENT: '\t' }, 'pat'],
    roleOvr: [{ STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'ovr' }, 'ovr'],
    otherBy: [{ STUDIO_LOCK_OWNER: 'ovr' }, 'pat'],
    pin: [{ STUDIO_TASK_PIN: 'T-1' }, 'pat'],
    pinOvr: [{ STUDIO_TASK_PIN: 'T-1', STUDIO_LOCK_OWNER: 'ovr' }, 'ovr'],
  };
  const got = {};
  for (const [name, [env, by]] of Object.entries(ROWS)) {
    const r = run(dir, `node "${matrixScript}" "${R}" ${by}`, { ...base, STUDIO_OPS_BASICS: 'on', ...env });
    try { got[name] = JSON.parse(out(r).trim().split('\n').pop()); } catch { got[name] = { error: out(r).slice(-300) }; }
    console.log(`[w2] matrix ${name}: ${J(got[name])}`);
  }
  const cmds = ['probe', 'accept', 'unalone', 'off'];
  const same = Object.keys(BEFORE).every((n) => cmds.every((c) => got[n]?.[c] === BEFORE[n][c]));
  await guard('3.40 (w2-1) one helper for "a person or the overseer": permission.mjs exports personOrOverseer, its verdict equals probe on\'s and accept-tests\' for ten callers (person, overseer, worker, agent shell, cleared markers, blank markers, overseer under a role, overseer name by another --by, a task pin alone, a task pin with the overseer name), a pinned session is refused by all four and by --spin, and all four commands answer as they did before (fails before: no helper)', () => [
    Object.keys(BEFORE).every((n) => got[n]?.helper === got[n]?.probe && got[n]?.helper === got[n]?.accept) && same && got.pin?.spin === 'no' && got.pinOvr?.spin === 'no' && got.person?.spin === 'yes', J(got)]);
  // i1: the helper never says yes where an old copy of the test said no; where it says yes and unalone/--off said no, only the overseer's row.
  const yesWhereNo = Object.keys(BEFORE).filter((n) => got[n]?.helper === 'yes' && cmds.some((c) => BEFORE[n][c] !== 'yes'));
  await guard('3.40 (w2-i1) ADVERSARIAL: the helper says yes only where probe on and accept-tests said yes before; where --off said no and it says yes is the overseer row only, as before (those two commands keep their own rules); no command answers yes where it answered no', () => [
    Object.keys(BEFORE).every((n) => got[n]?.helper !== 'yes' || (BEFORE[n].probe === 'yes' && BEFORE[n].accept === 'yes')) && Object.keys(BEFORE).every((n) => cmds.every((c) => BEFORE[n][c] !== 'no' || got[n]?.[c] === 'no'))
      && J(yesWhereNo) === J(['overseer']), J({ yesWhereNo, got })]);

  // ---- w2-2: engine accept-tests ----
  const acc = (extra = {}) => run(dir, `node harness/engine.mjs accept-tests --engine unity --task T-9 --head ${HEAD} --by pat --why "coverage only"`, { ...base, ...extra });
  const accFile = path.join(dir, '.studio', 'engine', 'unity-prove-accepted.json');
  const wasOff = acc();
  const offFile = fs.existsSync(accFile);
  const asAgent = acc({ STUDIO_PROVE_TEST: 'block', CLAUDECODE: '1', STUDIO_LOCK_OWNER: 'builder-a' });
  const agentFile = fs.existsSync(accFile);
  const asPerson = acc({ STUDIO_PROVE_TEST: 'block' });
  const rec = (() => { try { return JSON.parse(fs.readFileSync(accFile, 'utf8')); } catch { return null; } })();
  await guard('3.40 (w2-2) npm run engine -- accept-tests reaches the same function: with STUDIO_PROVE_TEST unset it says the switch is off (exit 1) and writes nothing; an agent shell is refused as by the old command and writes nothing; a person\'s call under block writes the acceptance for that head (fails before: no such verb)', () => [
    wasOff.status === 1 && /STUDIO_PROVE_TEST/.test(out(wasOff)) && /off/.test(out(wasOff)) && !offFile && asAgent.status === 1 && /Refused/.test(out(asAgent)) && !agentFile && asPerson.status === 0 && rec?.['T-9']?.head === HEAD && rec['T-9'].by === 'pat',
    J({ off: [wasOff.status, out(wasOff).slice(0, 200)], agent: [asAgent.status, out(asAgent).slice(0, 200)], person: [asPerson.status, out(asPerson).slice(0, 200)], rec })]);

  // ---- w2-3 / w2-off: a refused start and its class ----
  const ON = { STUDIO_FAILURE_CLASS: 'on' };
  const OFF = { STUDIO_FAILURE_CLASS: 'off' };
  const bc = await import(pathToFileURL(path.join(dir, 'harness', 'breaker.mjs')).href);
  const add = (title, env, extra = '') => (out(run(dir, `node harness/task.mjs add "${title}" --role builder --priority P1 ${extra}`, env)).match(/"id": "(T-\d+)"/) || [])[1];
  const agentStart = path.join(T, 'agent-start.mjs');
  fs.writeFileSync(agentStart, `import { startAgent } from ${url('harness/agent.mjs')};
const r = startAgent({ role: 'builder', agent: process.argv[2], task: process.argv[3] }, { detach: true });
console.log(JSON.stringify({ ok: r.ok, refused: r.refused || null }));`);
  const cases = (tag, extra) => {
    const e = { ...base, ...extra }; const mark = evs().length;
    const first = add(`First ${tag}`, e);
    const held = add(`Held ${tag}`, e, `--after ${first}`);
    const queued = add(`Queued ${tag}`, e);
    const budget = add(`Budget ${tag}`, e);
    const locked = add(`Locked ${tag}`, e);
    write(dir, '.studio/train/queue.json', JSON.stringify([{ task: queued, agent: `other-${tag}`, branch: 'feat/x', head: HEAD, at: new Date().toISOString() }]));
    fs.appendFileSync(evFile, `${JSON.stringify({ ts: new Date().toISOString(), type: 'task.start', agent: `outside-${tag}`, task: budget })}\n`);
    run(dir, `node harness/lock.mjs claim task:${locked} --owner other-${tag}`, e);
    const bud = { ...e, STUDIO_TASK_BUDGET: '', STUDIO_TASK_MAX_SESSIONS: '1' };
    const st = (id, env = e) => run(dir, `node harness/task.mjs start ${id} --agent w2-${tag}`, env);
    const ag = { held: run(dir, `node "${agentStart}" w2-a-${tag} ${held}`, e), budget: run(dir, `node "${agentStart}" w2-b-${tag} ${budget}`, bud) };
    const res = { held: st(held), queued: st(queued), budget: st(budget, bud), locked: st(locked) };
    const all = evs().slice(mark);
    const of = (type, id) => all.filter((x) => x.type === type && x.task === id);
    return { res, ag, ids: { held, queued, budget, locked }, start: (id) => of('task.start_refused', id).pop(), aref: (id) => of('agent.start.refused', id).pop() };
  };
  const on = cases('on', ON);
  const klass = (c, k) => c.start(c.ids[k])?.meta?.class;
  await guard('3.40 (w2-3) switch on: a refused task start carries meta.class from its structured reason: waits for a task = waiting, its lane queued for a train = waiting, over its budget = person, a lock held by another = unknown (fails before: no class)', () => [
    ['held', 'queued', 'budget', 'locked'].every((k) => on.start(on.ids[k])) && J(['held', 'queued', 'budget', 'locked'].map((k) => klass(on, k))) === J(['waiting', 'waiting', 'person', 'unknown']),
    J({ ids: on.ids, held: on.start(on.ids.held), queued: on.start(on.ids.queued), budget: on.start(on.ids.budget), locked: on.start(on.ids.locked), codes: Object.fromEntries(Object.entries(on.res).map(([k, r]) => [k, r.status])) })]);
  await guard('3.40 (w2-3b) switch on: a session start refused for a task that waits for another carries class waiting, for one over its budget class person; the class table gives the other kinds unknown or waiting by kind, and never reads the message (fails before: no class)', () => {
    const fx = (kind, msg) => bc.classMeta('agent.start.refused', { kind }, null, ON).class ?? `${msg}`;
    return [on.aref(on.ids.held)?.meta?.class === 'waiting' && on.aref(on.ids.budget)?.meta?.class === 'person'
      && J(['held', 'train', 'over-budget', 'spin-down', 'merge-conflict', 'tool-model'].map((k) => fx(k, 'waiting for the person'))) === J(['waiting', 'waiting', 'person', 'unknown', 'unknown', 'unknown'])
      && bc.classMeta('task.start_refused', { error: 'locked' }, null, ON).class === 'unknown' && J(bc.classMeta('task.start_refused', { error: 'held' }, null, OFF)) === '{}',
    J({ held: on.aref(on.ids.held), budget: on.aref(on.ids.budget), ag: [out(on.ag.held).slice(-200), out(on.ag.budget).slice(-200)] })];
  });
  const off = cases('off', OFF);
  const startKeys = ['held', 'queued', 'budget', 'locked'].map((k) => off.start(off.ids[k])).filter(Boolean);
  const refKeys = ['held', 'budget'].map((k) => off.aref(off.ids[k])).filter(Boolean);
  await guard('3.40 (w2-off) switch off: the same refusals write task.start_refused with no meta fields and agent.start.refused with exactly today\'s meta keys (role, kind, reason); same exit codes as with it on', () => [
    startKeys.length === 4 && startKeys.every((x) => !x.meta || !Object.keys(x.meta).length) && refKeys.length === 2 && refKeys.every((x) => J(Object.keys(x.meta).sort()) === J(['kind', 'reason', 'role']))
      && J(Object.values(off.res).map((r) => r.status)) === J(Object.values(on.res).map((r) => r.status)),
    J({ start: startKeys.map((x) => x.meta), ref: refKeys.map((x) => x.meta), off: Object.values(off.res).map((r) => r.status), on: Object.values(on.res).map((r) => r.status) })]);
}
