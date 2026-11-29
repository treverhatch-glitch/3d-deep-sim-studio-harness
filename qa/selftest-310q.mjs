/**
 * qa/selftest-310q.mjs — 3.10 (q): the supervisor wakes the dispatcher on events (watch.heartbeats[].wake), and a studio
 * command runs after every landing (engines.<x>.onLanded). Real child processes write what they were given to a file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { guardCap3000Of } from './kit.mjs';

export async function selftest310Q({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const load = async (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const hb = await load('heartbeat.mjs');
  const hooks = await load('land-hooks.mjs');
  const R = path.join(tmpRoot, `s310q-${process.pid}`);
  const write = (rel, text) => { const f = path.join(R, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  const M = 60000;
  const t0 = Date.now();
  const ev = (type, at, rest = {}) => ({ id: `e${at}${type}`, ts: new Date(t0 + at * M).toISOString(), type, agent: 'builder', msg: '', meta: {}, ...rest });
  const landed = (at) => ev('task.train.unity.landed', at, { task: 'T-1', meta: { lanes: ['T-1'] } });
  const conf = (wake) => write('studio/game.json', JSON.stringify({ watch: { heartbeats: [{ name: 'overseer', ...(wake ? { wake } : {}) }] } }));
  const wakeFile = () => path.join(R, '.studio', 'heartbeat', 'wake-overseer.json');
  const wakeState = () => { try { return JSON.parse(fs.readFileSync(wakeFile(), 'utf8')); } catch { return {}; } };
  const mk = (pid = 2147480000) => { const c = { spawned: [], emitted: [] }; c.deps = (events) => ({ events, emit: (e) => c.emitted.push(e), notice: () => {}, wake: pid === null ? undefined : { spawn: (cmd, o) => { c.spawned.push({ cmd, o }); return { pid, unref() {}, on() {} }; } } }); return c; };
  const pass = (c, events, at) => hb.heartbeatPass({ now: t0 + at * M, root: R, deps: c.deps(events) });
  const waitFor = async (f) => { for (let i = 0; i < 300; i++) { try { if (fs.readFileSync(f, 'utf8').trim()) return fs.readFileSync(f, 'utf8'); } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 100)); } return ''; };
  const saved = { ...process.env };
  const evFile = path.join(R, '.studio', 'events-q.jsonl');
  const evs = () => { try { return fs.readFileSync(evFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  fs.mkdirSync(path.join(R, '.studio'), { recursive: true });
  try {
    // q1 + q4: a real command; a landing starts it once with the catch-up in {state}; its environment is cut down
    const dump = write('dump.mjs', "import fs from 'node:fs'; const [state, reason, out] = process.argv.slice(2); fs.writeFileSync(out + '.tmp', JSON.stringify({ reason, state: fs.readFileSync(state, 'utf8'), keys: Object.keys(process.env) })); fs.renameSync(out + '.tmp', out);\n");
    const out1 = path.join(R, 'out1.json');
    conf({ run: `node "${dump}" {state} {reason} "${out1}"` });
    Object.assign(process.env, { STUDIO_REPORT_WEBHOOK: 'http://x.invalid/a', STUDIO_COMM_WEBHOOK: 'http://x.invalid/b', STUDIO_ROLE: 'builder', STUDIO_TASK_PIN: 'T-9', KEEP_ME_Q: '1' });
    const c1 = mk(null);
    const events = [landed(1)];
    pass(c1, [], 0);
    const r1 = pass(c1, events, 6);
    const got = JSON.parse(await waitFor(out1) || '{}');
    const again = pass(c1, events, 7);
    await guard('3.10 (q1) a landing since the last wake starts the wake command once, with a state file holding the catch-up and the reason (fails before this fix: no wake)', () => [
      r1.actions.length === 1 && /Woke overseer \(landed\)/.test(r1.actions[0]) && got.reason === 'landed' && /Landed:/.test(got.state) && /T-1/.test(got.state) && !again.actions.length && c1.emitted.filter((e) => e.type === 'studio.heartbeat.wake').length === 1 && c1.emitted[0].meta.pid > 0, JSON.stringify({ r1, got, again })]);
    await guard('3.10 (q4) the wake command has no webhook secret, no STUDIO_ROLE and no STUDIO_TASK_PIN, and keeps its other variables (fails before this fix: no wake)', () => [
      Array.isArray(got.keys) && !got.keys.some((k) => /WEBHOOK|^STUDIO_ROLE$|^STUDIO_TASK_PIN$/.test(k)) && got.keys.includes('KEEP_ME_Q'), JSON.stringify(got.keys)]);
    Object.assign(process.env, saved);
    for (const k of ['STUDIO_REPORT_WEBHOOK', 'STUDIO_COMM_WEBHOOK', 'STUDIO_ROLE', 'STUDIO_TASK_PIN', 'KEEP_ME_Q']) if (!(k in saved)) delete process.env[k];

    // q2: nothing happened: no wake before everyMin, one after (reason timer)
    fs.rmSync(path.join(R, '.studio', 'heartbeat'), { recursive: true, force: true });
    conf({ run: 'wake-me {state} {reason}', everyMin: 20 });
    const c2 = mk();
    pass(c2, [], 0);
    const early = pass(c2, [], 19);
    const late = pass(c2, [], 21);
    await guard('3.10 (q2) with nothing happening there is no wake before everyMin and one after it, with the reason timer (fails before this fix: no wake)', () => [
      !early.actions.length && c2.spawned.length === 1 && /wake-me .*wake-overseer\.txt timer$/.test(c2.spawned[0].cmd) && late.actions.length === 1, JSON.stringify({ early, late, s: c2.spawned.map((s) => s.cmd) })]);

    // q3: minGapMin and "still running" hold a wake back
    fs.rmSync(path.join(R, '.studio', 'heartbeat'), { recursive: true, force: true });
    conf({ run: 'wake-me {state} {reason}', minGapMin: 5 });
    const c3 = mk(process.pid);
    pass(c3, [], 0);
    const early3 = pass(c3, [landed(1)], 2);
    pass(c3, [landed(1)], 6);
    const n1 = c3.spawned.length;
    const gap = pass(c3, [landed(1), landed(7)], 8);
    const busy = pass(c3, [landed(1), landed(7)], 13);
    const st = wakeState();
    fs.writeFileSync(wakeFile(), JSON.stringify({ ...st, pid: 2147480000 }));
    const free = pass(c3, [landed(1), landed(7)], 14);
    await guard('3.10 (q3) a wake is held back within minGapMin and while the last wake command still runs, then starts (fails before this fix: no wake)', () => [
      !early3.actions.length && n1 === 1 && !gap.actions.length && !busy.actions.length && c3.spawned.length === 2 && free.actions.length === 1, JSON.stringify({ n1, gap, busy, free, n: c3.spawned.length })]);

    // q5: a command that cannot start: one wake_failed event, no throw
    fs.rmSync(path.join(R, '.studio', 'heartbeat'), { recursive: true, force: true });
    const c5 = mk();
    c5.deps = (events) => ({ events, emit: (e) => c5.emitted.push(e), notice: () => {}, wake: { spawn: () => { throw new Error('spawn ENOENT'); } } });
    pass(c5, [], 0);
    let threw = false;
    let r5;
    try { r5 = pass(c5, [landed(1)], 6); } catch { threw = true; }
    const fails = c5.emitted.filter((e) => e.type === 'studio.heartbeat.wake_failed');
    const st5 = hb.status({ now: t0 + 7 * M, root: R, events: [] }).map((x) => x.text).join('\n');
    await guard('3.10 (q5) a wake command that cannot start is one wake_failed event, never an exception in the pass, and status says so (fails before this fix: no wake)', () => [
      !threw && fails.length === 1 && /spawn ENOENT/.test(fails[0].msg) && r5.ran && /could not start/.test(st5), JSON.stringify({ threw, fails, st5 })]);

    // q6: no wake set: nothing starts and no wake file is written
    fs.rmSync(path.join(R, '.studio', 'heartbeat'), { recursive: true, force: true });
    conf(null);
    const c6 = mk();
    pass(c6, [landed(1)], 0);
    pass(c6, [landed(1)], 60);
    await guard('3.10 (q6) with no wake set nothing starts and no wake state is written (fails before this fix: n/a, the 3.0 behaviour stays; unit 300f covers the rest)', () => [
      !c6.spawned.length && !fs.existsSync(wakeFile()) && !c6.emitted.some((e) => /wake/.test(e.type)), JSON.stringify(c6.emitted)]);

    // q7: onLanded runs after a landing with the task list, the commits and the train
    process.env.AGENT_EVENTS_FILE = evFile;
    const out7 = path.join(R, 'out7.json');
    const dump7 = write('dump7.mjs', "import fs from 'node:fs'; const [train, tasks, from, to, out] = process.argv.slice(2); fs.writeFileSync(out + '.tmp', JSON.stringify({ train, from, to, tasks: fs.readFileSync(tasks, 'utf8'), keys: Object.keys(process.env) })); fs.renameSync(out + '.tmp', out);\n");
    write('studio/game.json', JSON.stringify({ engines: { unity: { onLanded: [{ name: 'score', run: `node "${dump7}" {train} {tasks} {from} {to} "${out7}"` }] } } }));
    process.env.STUDIO_ROLE = 'builder';
    const s7 = await hooks.onLandedStart({ root: R, engine: 'unity', train: 'tr7', tasks: ['T-1', 'T-2'], from: 'aaa111', to: 'bbb222', env: { ...process.env }, deps: { titles: { 'T-1': 'Fees rounding' } } });
    const got7 = JSON.parse(await waitFor(out7) || '{}');
    for (let i = 0; i < 100 && !evs().some((e) => e.type === 'engine.onlanded.done'); i++) await new Promise((r) => setTimeout(r, 100));
    delete process.env.STUDIO_ROLE;
    await guard('3.10 (q7) onLanded runs after a landing with the train, the commits and a file of the landed task ids and titles, one done event, no STUDIO_ROLE (fails before this fix: no onLanded)', () => [
      s7.started && got7.train === 'tr7' && got7.from === 'aaa111' && got7.to === 'bbb222' && /^T-1 Fees rounding\nT-2\n$/.test(got7.tasks) && !got7.keys.includes('STUDIO_ROLE') && evs().filter((e) => e.type === 'engine.onlanded.done').length === 1, JSON.stringify({ s7, got7, e: evs().map((e) => e.type) })]);

    // q8: a failing or hanging hook is recorded; the caller's result is unchanged; a start failure is recorded too
    fs.writeFileSync(evFile, '');
    const job = { root: R, engine: 'unity', train: 'tr8', out: R, vars: { train: 'tr8', tasks: '', from: '', to: '' }, hooks: [
      { name: 'bad', run: 'node -e "process.exit(3)"', timeoutMin: 2 },
      { name: 'hang', run: 'node -e "setTimeout(()=>{},60000)"', timeoutMin: 0.03 },
      { name: 'fine', run: 'node -e "0"', timeoutMin: 2 }] };
    hooks.runHooks(job, { ...process.env });
    const seen = evs().map((e) => `${e.type}:${e.meta?.hook}`);
    const hangMsg = evs()[1]?.msg || '';
    write('studio/game.json', JSON.stringify({ engines: { unity: { onLanded: [{ name: 'x', run: 'node -e "0"' }] } } }));
    fs.writeFileSync(evFile, '');
    let s8;
    let threw8 = false;
    try { s8 = await hooks.onLandedStart({ root: R, engine: 'unity', train: 'tr9', tasks: [], to: 'c', deps: { titles: {}, spawn: () => { throw new Error('no runner'); } } }); } catch { threw8 = true; }
    await guard('3.10 (q8) a failing hook, a hanging hook (ended at its limit) and a hook that cannot start are each recorded, later hooks still run, and the caller never gets an exception (fails before this fix: no onLanded)', () => [
      seen.join(',') === 'engine.onlanded.failed:bad,engine.onlanded.failed:hang,engine.onlanded.done:fine' && /ran over its 0.03 min limit/.test(hangMsg) && !threw8 && s8?.why === 'no runner' && evs().length === 1 && evs()[0].type === 'engine.onlanded.failed', JSON.stringify({ seen, threw8, s8, e: evs() })]);

    // q9: none configured: nothing is made, nothing is recorded
    write('studio/game.json', JSON.stringify({ engines: { unity: {} } }));
    fs.writeFileSync(evFile, '');
    const s9 = await hooks.onLandedStart({ root: R, engine: 'unity', train: 'tr10', tasks: ['T-1'], to: 'd', deps: { spawn: () => { throw new Error('must not run'); } } });
    await guard('3.10 (q9) with no onLanded configured nothing is started, written or recorded (fails before this fix: n/a, the default stays quiet)', () => [
      s9.why === 'none configured' && !fs.existsSync(path.join(R, '.studio', 'engine', 'unity-on-landed', 'tr10')) && !evs().length, JSON.stringify({ s9, e: evs() })]);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    try { fs.rmSync(R, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
