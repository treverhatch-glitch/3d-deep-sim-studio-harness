/**
 * qa/selftest-300p.mjs — 3.00 (p): a task whose sessions never start work is tried on another road, and a road that
 * keeps doing it is set aside. A road is the tool and model a session ran on.
 * retry  two never-claimed sessions on one road: the next start goes to another free road and the event says why; the
 *   park waits for that one try and then names the roads tried; one road only parks at once.
 * aside  3 tasks never started on one road within an hour: it is marked out for 60 minutes like a quota mark, one alert;
 *   a studio with one road alerts only; sessions that claimed, hit an error or were stopped never count.
 * A temp copy of the studio per scenario; supervise() runs with fake sessions.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlIn as u, gEnvOf, gitArgsOf, guardOf, iso, nextLine as line, out, readJsonl as events } from './kit.mjs';

export async function selftest300P({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitArgsOf(gEnvOf(ident));
  const guard = guardOf(report);
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI|VERTEX)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_QUOTA_PROBE: 'off', STUDIO_MODEL_ROUTING: 'off', STUDIO_LANELESS: 'shared', STUDIO_LANE_INFER: 'off', STUDIO_REACHABILITY: 'off', STUDIO_TRAIN_AUTO: 'off',
    STUDIO_PRODUCER_NAME: 'prod-1', STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-300p-${process.pid}.pem`), npm_lifecycle_event: '', NODE_OPTIONS: '',
  };
  const now = Date.now();
  const min = 60000;
  let n = 0;
  const made = [];
  const end = (task, { tool = 'claude', model = 'm-one', ago = 5, claimed = false, ms = 40000, counts = true, noWork = true } = {}) => ({
    type: 'agent.session.end', agent: `builder-${++n}`, model, task, status: 'ok', ts: iso(now - ago * min),
    meta: { tool, outcome: { task, claimed, commits: 0, done: false, noWork, stuck: false, counts, why: claimed ? `it claimed ${task} but committed nothing` : `it never claimed ${task} (no task start ran in the session)`, ms } },
  });
  const studio = (name, { order = ['claude', 'codex'], tasks = ['T-001'], events: evs = [] } = {}) => {
    const S = path.join(tmpRoot, `300p-${name}-${process.pid}-${++n}`);
    fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    for (const x of ['.studio', '.env', 'studio/beta.json', 'studio/task-holds.json', 'studio/policy.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
    const ev = path.join(S, '.studio', 'events-300p.jsonl');
    fs.mkdirSync(path.dirname(ev), { recursive: true });
    const all = [...tasks.map((t) => ({ type: 'task.added', agent: 'producer', task: t, msg: `Queued ${t}`, meta: {}, ts: iso(now - 3 * 3600000) })), ...evs];
    fs.writeFileSync(ev, all.map((e, i) => JSON.stringify({ id: `evt_${i}`, status: 'ok', ...e })).join('\n') + '\n');
    fs.writeFileSync(path.join(S, 'studio', 'NEXT.md'), `# Studio Task Queue (\`studio/NEXT.md\`)\n\n## IN_PROGRESS\n\n## BACKLOG\n${tasks.map((t) => line({ id: t, title: `Work ${t}` })).join('\n')}\n\n## DONE\n`);
    fs.writeFileSync(path.join(S, 'studio', 'budget.json'), `${JSON.stringify({ order, tools: {} }, null, 2)}\n`);
    fs.writeFileSync(path.join(S, 'studio', 'mode.json'), `${JSON.stringify({ mode: 'extreme', autostart: { on: true, by: 'tester' }, history: [] }, null, 2)}\n`); // the supervisor starts on its own only with auto-start on
    g(S, ['init', '-q', '-b', 'main']); g(S, ['config', 'core.autocrlf', 'false']); g(S, ['add', '-A']); g(S, ['commit', '-qm', 'studio', '--no-verify']);
    made.push(S);
    return { S, ev, env: { AGENT_EVENTS_FILE: ev } };
  };
  const probe = (S, env, code) => {
    const f = path.join(S, `.probe-300p-${++n}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, encoding: 'utf8', env: { ...process.env, ...base, ...env }, timeout: 180000 });
    try { fs.rmSync(f, { force: true }); } catch { /* the sweep */ }
    const t = String(r.stdout || '').trim().split('\n').filter((x) => x.startsWith('{')).pop();
    try { return { ...JSON.parse(t), _err: out(r).slice(-1500) }; } catch { return { _err: out(r).slice(-2500) }; }
  };
  // One supervise() pass with fake sessions; the starts it made.
  const superviseCode = (S) => `const sup = await import(${u(S, 'harness/supervisor.mjs')});
const starts = [];
const deps = { sessions: () => [], launchableRoles: (r) => r, nextAgentName: (role) => role + '-t' + starts.length, startAgent: (o) => { starts.push(o); return { ok: true }; } };
const r = await sup.supervise({ watcher: true, deps }, { startedAt: Date.now(), names: [] });
const starts2 = starts.map((o) => ({ task: o.task, tool: o.tool || null, model: o.model || null }));`;
  const PARK = (S, task) => `const so = await import(${u(S, 'harness/session-outcome.mjs')});
const nw = await import(${u(S, 'harness/no-work-road.mjs')});
const evs = (await import(${u(S, 'harness/event.mjs')})).readRecentEvents(20000);
const parked = [];
const why = so.parkIfNoWork('${task}', evs, { park: (t, p, o) => { parked.push(o.msg); return true; }, freeRoads: nw.freeRoads });
const retry = nw.retryRoad('${task}', evs);`;
  const routed = (ev) => events(ev).filter((e) => e.type === 'model.routed');

  try {
    // a) two never-claimed sessions on one road, another road free
    {
      const { S, ev, env } = studio('a', { events: [end('T-001', { ago: 20 }), end('T-001', { ago: 10 })] });
      const r = probe(S, env, `${PARK(S, 'T-001')}${superviseCode(S)}\nconsole.log(JSON.stringify({ why, parked, retry, starts: starts2 }));`);
      const rt = routed(ev).filter((e) => e.meta?.arm === 'no-work-retry');
      await guard('3.00 (p1) two never-claimed sessions on one road with another road free: the task is not parked, the next start goes to the other road and the model.routed event says why (fails before this fix: the same road again, then the task was parked)', () => [
        r.why === null && r.parked?.length === 0 && r.retry?.tool === 'claude' && r.starts?.length === 1 && r.starts[0].task === 'T-001' && r.starts[0].tool === 'codex'
          && rt.length === 1 && /^2 sessions on m-one \(claude\) ended without claiming T-001: trying .*\(codex\)$/.test(rt[0].msg), JSON.stringify({ r, rt: rt.map((e) => e.msg) })]);
    }
    // b) the other road also ends with no work
    {
      const { S, env } = studio('b', { events: [end('T-001', { ago: 20 }), end('T-001', { ago: 10 }), end('T-001', { ago: 3, tool: 'codex', model: 'm-two' })] });
      const r = probe(S, env, `${PARK(S, 'T-001')}${superviseCode(S)}\nconsole.log(JSON.stringify({ why, parked, retry, starts: starts2 }));`);
      await guard('3.00 (p2) when the other road also ends with no work, the task is parked and the note names both roads; no third road is tried (fails before this fix: the park note named neither road)', () => [
        r.parked?.length === 1 && /roads tried: m-one \(claude\), m-two \(codex\)/.test(r.parked[0]) && r.retry === null, JSON.stringify(r)]);
    }
    // c) only one road
    {
      const { S, env } = studio('c', { order: ['claude'], events: [end('T-001', { ago: 20 }), end('T-001', { ago: 10 })] });
      const r = probe(S, env, `${PARK(S, 'T-001')}\nconsole.log(JSON.stringify({ why, parked, retry }));`);
      await guard('3.00 (p3) with one road only, the task is parked at once and the note says all sessions ran on one model (as before, with the model named)', () => [
        r.parked?.length === 1 && /ran on one model, m-one \(claude\), and no other road was free/.test(r.parked[0]), JSON.stringify(r)]);
    }
    // d) sessions that claimed and did no work
    {
      const { S, env } = studio('d', { events: [end('T-001', { ago: 20, claimed: true }), end('T-001', { ago: 10, claimed: true })] });
      const r = probe(S, env, `${PARK(S, 'T-001')}${superviseCode(S)}
const so2 = so.sessionOutcome({ agent: 'b1', task: 'T-009', startedAt: new Date(Date.now() - 50000).toISOString(), events: [{ type: 'task.start', agent: 'b1', task: 'T-009', ts: new Date().toISOString() }] });
console.log(JSON.stringify({ why, parked, retry, starts: starts2, so2 }));`);
      await guard('3.00 (p4) sessions that claimed their task and then did no work are parked at the limit as today, with no retry and no road note; the outcome records how long the session ran', () => [
        r.parked?.length === 1 && !/roads tried|one model/.test(r.parked[0]) && r.retry === null && r.so2?.claimed === true && r.so2?.noWork === true && r.so2.ms >= 49000 && r.so2.ms < 120000, JSON.stringify(r)]);
    }
    // e) three tasks never started on one road
    {
      const evs = ['T-001', 'T-002', 'T-003'].map((t, i) => end(t, { ago: 30 - i * 5 }));
      const { S, ev, env } = studio('e', { tasks: ['T-004'], events: evs });
      const r = probe(S, env, `const nw = await import(${u(S, 'harness/no-work-road.mjs')});
const b = await import(${u(S, 'harness/budget.mjs')});
const evs = (await import(${u(S, 'harness/event.mjs')})).readRecentEvents(20000);
const sent = []; const emitted = []; const state = {};
const t0 = Date.now();
const first = nw.setAsideRoads({ events: evs, now: t0, state, emit: (e) => emitted.push(e), notice: (x) => sent.push(x) });
const mark = b.quotaMark('claude');
const again = nw.setAsideRoads({ events: evs, now: t0 + 60000, state, emit: (e) => emitted.push(e), notice: (x) => sent.push(x) });
const line = b.quotaLine(b.quotaSummary(t0 + 120000), { short: false });
const during = b.pickTool('claude', t0 + 30 * 60000);
const after = b.pickTool('claude', t0 + 61 * 60000);
const gone = nw.setAsideRoads({ events: evs, now: t0 + 61 * 60000, state, emit: () => {}, notice: () => {} });
${superviseCode(S)}
console.log(JSON.stringify({ first, again: again.length, mark, line, during, after, gone: gone.length, emitted: emitted.length, sent: sent.length, starts: starts2, quotaNow: b.exhaustedUntil('claude') }));`);
      const mins = r.mark ? Math.round((Date.parse(r.mark.until) - Date.parse(r.mark.at)) / min) : null;
      await guard('3.00 (p5) three tasks never started on one road within an hour: the road is marked out for 60 minutes with the reason, one event and one alert, the router skips it, the status line shows it, and the mark ends by itself (fails before this fix: nothing was marked)', () => [
        r.first?.length === 1 && r.first[0].marked === true && mins === 60 && r.mark?.line === '3 tasks never started on it' && r.again === 0 && r.emitted === 1 && r.sent === 1
          && r.during === 'codex' && r.after === 'claude' && r.gone === 0 && /claude out until .* from "3 tasks never started on it"/.test(r.line || ''), JSON.stringify(r)]);
      const cleared = probe(S, env, `const b = await import(${u(S, 'harness/budget.mjs')}); console.log(JSON.stringify({ cleared: b.clearQuota('claude'), left: b.quotaMark('claude') }));`);
      await guard('3.00 (p6) the same command that clears a quota mark clears the mark (npm run budget -- clear <key>)', () => [cleared.cleared === true && cleared.left === null, JSON.stringify(cleared)]);
      await guard('3.00 (p7) a supervisor pass sets the road aside before it picks: the new start goes to the other road, not the set-aside one (fails before this fix: it started on the failing road)', () => [
        r.starts?.length === 1 && r.starts[0].task === 'T-004' && r.starts[0].tool === 'codex' && r.quotaNow, JSON.stringify({ starts: r.starts, quotaNow: r.quotaNow, err: r._err.slice(-300) })]);
      void ev;
    }
    // f) one road only
    {
      const evs = ['T-001', 'T-002', 'T-003'].map((t, i) => end(t, { ago: 30 - i * 5 }));
      const { S, env } = studio('f', { order: ['claude'], events: evs });
      const r = probe(S, env, `const nw = await import(${u(S, 'harness/no-work-road.mjs')});
const b = await import(${u(S, 'harness/budget.mjs')});
const evs = (await import(${u(S, 'harness/event.mjs')})).readRecentEvents(20000);
const sent = []; const state = {}; const t0 = Date.now();
const first = nw.setAsideRoads({ events: evs, now: t0, state, emit: () => {}, notice: (x) => sent.push(x) });
const again = nw.setAsideRoads({ events: evs, now: t0 + 600000, state, emit: () => {}, notice: (x) => sent.push(x) });
console.log(JSON.stringify({ first, again: again.length, sent: sent.length, mark: b.quotaMark('claude') }));`);
      await guard('3.00 (p8) a studio with one road never marks it out: one alert saying so, none again within the hour (fails before this fix: no alert)', () => [
        r.first?.length === 1 && r.first[0].marked === false && /only road/.test(r.first[0].msg) && r.again === 0 && r.sent === 1 && r.mark === null, JSON.stringify(r)]);
    }
    // g) what must not count
    {
      const evs = [
        end('T-001', { ago: 30, claimed: true }), end('T-002', { ago: 29, claimed: true }), end('T-003', { ago: 28, claimed: true }),
        end('T-004', { ago: 27, counts: false }), end('T-005', { ago: 26, counts: false }), end('T-006', { ago: 25, counts: false }),
        end('T-007', { ago: 24, ms: 300000 }), end('T-008', { ago: 23, ms: 300000 }), end('T-009', { ago: 22, ms: 300000 }),
        end('T-010', { ago: 90 }), end('T-011', { ago: 80 }), end('T-012', { ago: 70 }),
        end('T-013', { ago: 20, model: 'm-a' }), end('T-014', { ago: 19, model: 'm-b' }), end('T-015', { ago: 18, model: 'm-c' }),
        end('T-016', { ago: 17 }), end('T-016', { ago: 16 }), end('T-017', { ago: 15 }),
      ];
      const { S, env } = studio('g', { events: evs });
      const r = probe(S, env, `const nw = await import(${u(S, 'harness/no-work-road.mjs')});
const b = await import(${u(S, 'harness/budget.mjs')});
const evs = (await import(${u(S, 'harness/event.mjs')})).readRecentEvents(20000);
const sent = []; const did = nw.setAsideRoads({ events: evs, now: Date.now(), state: {}, emit: (e) => sent.push(e), notice: (x) => sent.push(x) });
console.log(JSON.stringify({ weak: nw.weakRoads(evs), did, sent: sent.length, mark: b.quotaMark('claude') }));`);
      await guard('3.00 (p9) a road is never marked out for sessions that claimed their task, were stopped or hit a provider error (they do not count), ran 3 minutes or more, are over an hour old, ran on three different models, or covered only 2 tasks (a guard: nothing is marked)', () => [
        r.weak?.length === 0 && r.did?.length === 0 && r.sent === 0 && r.mark === null, JSON.stringify(r)]);
    }
    // h) the road offered is one the router will take: Vertex does not take an engine-track task
    {
      const { S, env } = studio('h', { order: ['claude'], tasks: ['T-001', 'T-002'] });
      fs.writeFileSync(path.join(S, '.env'), 'VERTEX_API_KEY=k-test\nVERTEX_PROJECT_ID=p-test\n');
      fs.mkdirSync(path.join(S, '.studio', 'engine'), { recursive: true });
      fs.writeFileSync(path.join(S, '.studio', 'engine', 'tasks.json'), JSON.stringify({ 'T-001': { track: 'engine:unity', engine: 'unity' } }));
      const r = probe(S, { ...env, STUDIO_AIDER_CMD: process.execPath }, `const nw = await import(${u(S, 'harness/no-work-road.mjs')});
const road = { tool: 'claude', model: 'm-one' };
console.log(JSON.stringify({ engine: nw.freeRoads(road, { task: 'T-001' }), web: nw.freeRoads(road, { task: 'T-002' }), none: nw.freeRoads(road) }));`);
      await guard('3.00 (p10) the road offered for the one retry is one the router will take: Vertex is not named for an engine-track task (it is for a web task, and with no task named) (fails before this fix: it was named, the router refused it and the retry was lost)', () => [
        r.engine?.length === 0 && r.web?.join() === 'vertex' && r.none?.join() === 'vertex', JSON.stringify(r)]);
    }
  } finally {
    for (const S of made) try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
