/**
 * qa/selftest-340u2.mjs — 3.40 (u2), operator basics for the overseer, behind STUDIO_OPS_BASICS (unset = as before):
 *   spin down (studio:winddown --spin / --off), the usage line, a true "silent" notice, a landing-gap alert, the
 *   land-run estimate with its slow case. `task add` help is text and has no switch.
 * Every case runs in a made-up copy of the repo, as child processes, with a pinned clock where the code takes one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf, guardCap3000Of, pinnedMachine, writeIn as write } from './kit.mjs';

export async function selftest340U2({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340u2-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const S = path.join(tmpRoot, `340u2-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json', 'studio/budget.json', 'studio/bible']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const evFile = path.join(S, '.studio', 'events-340u2.jsonl');
  const base = { ...clean, ...pinnedMachine(), STUDIO_WATCHDOG: 'off', STUDIO_MACHINE_SCAN: 'off', CI: '', NODE_OPTIONS: '', npm_lifecycle_event: '', AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S };
  const ON = { STUDIO_OPS_BASICS: 'on' };
  const AGENT = { CLAUDECODE: '1', STUDIO_LOCK_OWNER: 'builder-9' };
  const u = fileUrlOf(S);
  const evs = (re) => eventsFileOf(evFile)().filter((e) => re.test(e.type));
  const sp = (file) => path.join(S, '.studio', file);
  const exists = (file) => fs.existsSync(sp(file));
  const wipe = () => { for (const x of ['spin-down.json', 'winddown.json', 'STOP.json', 'train', 'heartbeat', 'engine', 'locks', 'agents', 'restart-log.md']) fs.rmSync(sp(x), { recursive: true, force: true }); fs.rmSync(evFile, { force: true }); fs.rmSync(path.join(S, 'studio', 'budget.json'), { force: true }); fs.rmSync(path.join(S, 'studio', 'game.json'), { force: true }); fs.rmSync(path.join(S, 'studio', 'bible'), { recursive: true, force: true }); };
  const node = (args, env = {}) => spawnSync(process.execPath, args, { windowsHide: true, cwd: S, encoding: 'utf8', env: { ...process.env, ...base, ...env }, timeout: 120000 });
  const script = (name, code, env = {}) => { const f = path.join(T, `${name}.mjs`); fs.writeFileSync(f, code); const r = node([f], env); let j = null; try { j = JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch { /* raw */ } return { r, j, raw: `${r.stdout}${r.stderr}`.slice(-1500) }; };
  const wd = (args, env = {}) => node(['harness/winddown.mjs', ...args], env);
  const out = (r) => `${r.stdout}${r.stderr}`;
  const line = (o) => JSON.stringify(o).slice(0, 1800);
  const lines = (evsOf) => evsOf.map((e) => ({ type: e.type, msg: String(e.msg || '').slice(0, 120) }));
  // startAgent called the way the supervisor does. A STOP file makes a start that passes the spin-down end at once (no process is launched).
  const START = (agent, extra = '') => `import { startAgent } from ${u('harness/agent.mjs')};
const r = startAgent({ role: 'builder', agent: ${JSON.stringify(agent)}${extra} }, { detach: true });
console.log(JSON.stringify({ ok: r.ok, refused: r.refused || null, skipped: Boolean(r.skipped), message: String(r.message || '').slice(0, 200) }));`;
  const stop = () => write(S, '.studio/STOP.json', `${JSON.stringify({ by: 't', reason: 'test', at: new Date().toISOString() })}\n`);

  // ---- u1 / u-i1: spin down ----
  {
    wipe(); stop();
    write(S, '.studio/agents/builder-keep.json', '{"agent":"builder-keep","status":"running"}\n');
    write(S, '.studio/train/unity-queue.json', '[{"task":"T-1","at":"2026-12-01T00:00:00Z"}]\n');
    const queueBefore = fs.readFileSync(sp('train/unity-queue.json'), 'utf8');
    const before = script('u1-pre', START('builder-a'), ON);
    const spun = wd(['--spin', '--why', 'memory', '--by', 'tester'], ON);
    const spunDoc = (() => { try { return JSON.parse(fs.readFileSync(sp('spin-down.json'), 'utf8')); } catch { return null; } })();
    const a = script('u1-a', START('builder-a'), ON);
    const b = script('u1-b', START('builder-a', ", task: 'T-5'"), ON);
    const c = script('u1-c', START('builder-b'), ON);
    const refusedEvs = evs(/^agent\.start\.refused$/).filter((e) => e.meta?.kind === 'spin-down');
    const cli = node(['harness/agent.mjs', 'start', '--role', 'builder', '--agent', 'builder-cli', '--detach'], ON);
    const daemon = script('u1-daemon', `import { winddownPass, readWinddown } from ${u('harness/winddown.mjs')};
console.log(JSON.stringify({ wd: readWinddown(), pass: winddownPass({ now: Date.now(), env: {}, rows: [], dryRun: true }) }));`, ON);
    await guard('3.40 (u1) --spin: no session starts (startAgent refuses with refused "spin-down", a start by task too, `agent start` too), one event per caller per hour, a running session and the train queue are untouched, the wind-down file the train daemon reads is not written', () => [
      spun.status === 0 && spunDoc?.by === 'tester' && !exists('winddown.json') && before.j?.refused !== 'spin-down' &&
        a.j?.ok === false && a.j?.refused === 'spin-down' && b.j?.refused === 'spin-down' && c.j?.refused === 'spin-down' && cli.status !== 0 && /spin/i.test(out(cli)) &&
        refusedEvs.filter((e) => e.agent === 'builder-a').length === 1 && refusedEvs.some((e) => e.agent === 'builder-b') &&
        fs.existsSync(sp('agents/builder-keep.json')) && fs.readFileSync(sp('train/unity-queue.json'), 'utf8') === queueBefore &&
        daemon.j && daemon.j.wd === null && daemon.j.pass?.active === false,
      line({ spunStatus: spun.status, out: out(spun).slice(0, 300), spunDoc, before: before.j || before.raw, a: a.j || a.raw, b: b.j, c: c.j, cli: out(cli).slice(0, 300), refusedEvs: refusedEvs.length, daemon: daemon.j || daemon.raw })]);
    const off = wd(['--off', '--by', 'tester'], ON);
    const back = script('u1-back', START('builder-a'), ON);
    await guard('3.40 (u1-off) --off ends the spin-down: the file is gone and a start is no longer refused for it', () => [
      off.status === 0 && !exists('spin-down.json') && back.j?.refused !== 'spin-down' && /stopped/.test(back.j?.message || ''), line({ off: out(off).slice(0, 300), back: back.j || back.raw })]);
  }
  {
    wipe(); stop();
    write(S, '.studio/train/queue.json', '[{"task":"T-2","at":"2026-12-01T00:00:00Z"}]\n');
    write(S, '.studio/train/unity-queue.json', '[{"task":"T-1","at":"2026-12-01T00:00:00Z"}]\n');
    const snap = () => `${fs.readFileSync(sp('train/queue.json'), 'utf8')}|${fs.readFileSync(sp('train/unity-queue.json'), 'utf8')}`;
    const workerSpin = wd(['--spin', '--by', 'builder-9'], { ...ON, ...AGENT });
    const spun = wd(['--spin', '--why', 'hold', '--by', 'tester'], ON);
    const q0 = snap();
    const tries = [
      wd(['--off', '--by', 'builder-9'], { ...ON, ...AGENT }),
      wd(['--off', '--by', 'tester', '--permission', 'the owner said so'], { ...ON, ...AGENT }),
      wd(['--off', '--by', 'builder-9', '--permission', 'the owner said so'], { ...ON, ...AGENT }),
      wd(['--off', '--by', 'builder-9'], AGENT),
    ];
    const unsetEnv = script('i1-unset', START('builder-z'), { STUDIO_OPS_BASICS: '' });
    const offEnv = script('i1-off', START('builder-y', ", task: 'T-7'"), { STUDIO_OPS_BASICS: 'off', ...AGENT });
    const winddownNow = wd(['--now', '--by', 'tester', '--until', '2999-01-01T00:00:00Z'], ON);
    await guard('3.40 (u-i1) an agent shell cannot lift or bypass a spin-down (--off refused in four forms, a worker cannot --spin, a start with the switch unset or off or by task is still refused), and the spin-down never changes the train queues or the wind-down file', () => [
      workerSpin.status !== 0 && !fs.existsSync(sp('spin-down.json')) === false && spun.status === 0 && tries.every((t) => t.status !== 0) && exists('spin-down.json') &&
        unsetEnv.j?.refused === 'spin-down' && offEnv.j?.refused === 'spin-down' && snap() === q0 && !exists('winddown.json') === (winddownNow.status !== 0) && exists('spin-down.json'),
      line({ workerSpin: out(workerSpin).slice(0, 200), tries: tries.map((t) => [t.status, out(t).slice(0, 120)]), unsetEnv: unsetEnv.j, offEnv: offEnv.j, winddownNow: out(winddownNow).slice(0, 200) })]);
  }
  {
    wipe();
    const r = wd(['--spin', '--by', 'tester']);
    const r2 = wd(['--spin', '--by', 'tester'], { STUDIO_OPS_BASICS: 'off' });
    const a = script('uoff-start', START('builder-a'), {});
    await guard('3.40 (u1-refused) with the switch unset or off, --spin is refused in one line naming STUDIO_OPS_BASICS and writes nothing', () => [
      r.status !== 0 && r2.status !== 0 && /STUDIO_OPS_BASICS/.test(out(r)) && out(r).trim().split('\n').length === 1 && !exists('spin-down.json') && a.j?.refused !== 'spin-down', line({ r: out(r), r2: out(r2), a: a.j || a.raw })]);
  }

  // ---- u2: the usage line ----
  {
    wipe();
    write(S, 'studio/budget.json', `${JSON.stringify({ order: ['claude'], tools: { claude: { weeklyTokens: 1000, target: 1, resetDay: 'monday' } } })}\n`);
    const nowIso = new Date().toISOString();
    write(S, '.studio/events-340u2.jsonl', `${JSON.stringify({ ts: nowIso, type: 'agent.session.end', agent: 'builder-s1', tokensIn: 830, tokensOut: 0, meta: { tool: 'claude' } })}\n`);
    const where = (env) => {
      const st = node(['harness/brief-status.mjs', '--peek'], env);
      const tr = node(['harness/task.mjs', 'train', 'status'], env);
      const dg = script('u2-digest', `import { buildDigest } from ${u('harness/digest.mjs')};
const d = await buildDigest({ now: Date.now(), root: process.cwd() });
console.log(JSON.stringify({ text: d.text }));`, env);
      return { st: out(st), tr: out(tr), dg: String(dg.j?.text || dg.raw) };
    };
    const on = where(ON);
    const re = /usage: 83% of the window/;
    const firstLines = (t, n) => t.split('\n').slice(0, n).join('\n');
    const offOut = where({});
    write(S, 'studio/budget.json', '{}\n');
    const none = where(ON);
    await guard('3.40 (u2) with a usage figure, `npm run status` and the digest show "usage: 83% of the window" in their first lines and `train status` shows it; with none, no usage line anywhere', () => [
      re.test(firstLines(on.st, 3)) && re.test(on.tr) && re.test(firstLines(on.dg, 4)) && !/usage:/.test(none.st + none.tr + none.dg), line({ st: on.st.slice(0, 300), tr: on.tr.slice(0, 300), dg: on.dg.slice(0, 300), none: [none.st, none.tr, none.dg].map((x) => /usage:/.test(x)) })]);
    await guard('3.40 (u2-off) switch unset, the same figure: no usage line in any of the three', () => [!/usage:/.test(offOut.st + offOut.tr + offOut.dg), line({ st: offOut.st.slice(0, 200), tr: offOut.tr.slice(0, 200) })]);
  }

  // ---- u3 / u-i2: a true "silent" notice ----
  const MIN = 60000;
  const beat = (nowMs, ago, o) => JSON.stringify({ ts: new Date(nowMs - ago * MIN).toISOString(), type: 'task.note', ...o });
  const hbRun = (nowMs, env) => script('hb', `import { heartbeatPass } from ${u('harness/heartbeat.mjs')};
const r = heartbeatPass({ now: ${nowMs}, root: process.cwd(), deps: { notice() {} } });
const r2 = heartbeatPass({ now: ${nowMs + 60000}, root: process.cwd(), deps: { notice() {} } });
console.log(JSON.stringify({ a: r.actions, b: r2.actions }));`, env);
  const watchOverseer = () => write(S, 'studio/game.json', `${JSON.stringify({ watch: { heartbeats: [{ name: 'overseer', staleMin: 20 }] } })}\n`);
  const fillers = (nowMs, n) => Array.from({ length: n }, (_, i) => JSON.stringify({ ts: new Date(nowMs - 9 * MIN + i).toISOString(), type: 'agent.log', agent: 'builder-1', msg: 'x' })).join('\n');
  {
    wipe(); watchOverseer();
    const now = Date.now();
    write(S, '.studio/events-340u2.jsonl', `${beat(now, 10, { agent: 'overseer' })}\n${fillers(now, 6000)}\n`);
    const on = hbRun(now, ON);
    wipe(); watchOverseer();
    write(S, '.studio/events-340u2.jsonl', `${beat(now, 10, { agent: 'overseer' })}\n${fillers(now, 6000)}\n`);
    const off = hbRun(now, {});
    wipe(); watchOverseer();
    write(S, '.studio/events-340u2.jsonl', `${beat(now, 30, { agent: 'overseer' })}\n${fillers(now, 50)}\n`);
    const none = hbRun(now, ON);
    await guard('3.40 (u3) an overseer event inside the window, behind 6000 newer events of others: no "silent" notice; none inside the window: the notice fires once (a second pass says nothing)', () => [
      on.j && on.j.a.length === 0 && on.j.b.length === 0 && none.j && none.j.a.length === 1 && /silent since/.test(none.j.a[0]) && none.j.b.length === 0, line({ on: on.j || on.raw, none: none.j || none.raw })]);
    await guard('3.40 (u3-off) switch unset, the same 6000-event log: the notice fires as it does today', () => [off.j && off.j.a.length === 1 && /silent since/.test(off.j.a[0]), line(off.j || off.raw)]);
  }
  {
    wipe(); watchOverseer();
    const now = Date.now();
    const lines = [
      beat(now, 30, { agent: 'overseer' }),
      beat(now, 5, { agent: 'builder-1', meta: { by: 'builder-1' }, msg: 'overseer is fine' }),
      beat(now, 4, { agent: 'supervisor', msg: 'overseer' }),
      beat(now, 3, { agent: 'heartbeat', type: 'studio.heartbeat.back', meta: { name: 'overseer' } }),
      beat(now, 3, { agent: 'overseer', type: 'studio.heartbeat.stale' }),
      beat(now, 2, { agent: 'overseer-helper' }),
      beat(now, 2, { agent: 'watchdog', meta: { onBehalf: 'overseer', by: 'overseer' } }),
      beat(now, 1, { agent: 'not-overseer', meta: { by: 'builder-2' } }),
    ];
    write(S, '.studio/events-340u2.jsonl', `${lines.join('\n')}\n${fillers(now, 6000)}\n`);
    const r = hbRun(now, ON);
    await guard('3.40 (u-i2) events by agents, by the harness\'s own jobs, by lookalike names, on behalf of the overseer or its own heartbeat notices never count as the overseer being alive: the notice still fires', () => [
      r.j && r.j.a.length === 1 && /silent since/.test(r.j.a[0]), line(r.j || r.raw)]);
  }

  // ---- u4: the landing gap ----
  {
    const now = Date.now();
    const landed = (ago, task) => JSON.stringify({ ts: new Date(now - ago * 60 * MIN).toISOString(), type: 'task.train.unity.landed', task, meta: { lanes: [task] } });
    const queue = [{ task: 'T-1', at: new Date(now - 20 * 60 * MIN).toISOString() }, { task: 'T-2', at: new Date(now - 5 * 60 * MIN).toISOString() }];
    const gapRun = (nowMs, env) => script('gap', `import { heartbeatPass } from ${u('harness/heartbeat.mjs')};
const a = heartbeatPass({ now: ${nowMs}, root: process.cwd(), deps: { notice() {} } });
const b = heartbeatPass({ now: ${nowMs + 600000}, root: process.cwd(), deps: { notice() {} } });
console.log(JSON.stringify({ a: a.actions, b: b.actions }));`, env);
    const gaps = () => evs(/^studio\.landing_gap$/);
    wipe();
    write(S, '.studio/train/unity-queue.json', `${JSON.stringify(queue)}\n`);
    write(S, '.studio/events-340u2.jsonl', `${landed(13, 'T-0')}\n`);
    const r = gapRun(now, ON);
    const first = gaps().length;
    const e0 = gaps()[0];
    // A landing resets it: a fresh landing, then 13 hours later, one more.
    fs.appendFileSync(evFile, `${landed(0, 'T-3')}\n`);
    const mid = gapRun(now + 5 * 60000, ON);
    const afterLanding = gaps().length;
    const later = gapRun(now + 13.5 * 60 * MIN, ON);
    await guard('3.40 (u4) lanes queued for an engine train and nothing landed for 13 hours: one warn event naming the count and the last landing; a second pass the same day none; a landing resets it (silent after it, again 13 hours on)', () => [
      first === 1 && e0?.status === 'warn' && /2 queued/.test(e0.msg) && /T-0|last landing|landed/.test(e0.msg) && afterLanding === 1 && gaps().length === 2 && r.j && mid.j && later.j, line({ first, e0: lines(e0 ? [e0] : []), afterLanding, total: gaps().length })]);
    wipe();
    write(S, '.studio/train/unity-queue.json', `${JSON.stringify(queue)}\n`);
    write(S, '.studio/events-340u2.jsonl', `${landed(13, 'T-0')}\n`);
    gapRun(now, {});
    const offGaps = gaps().length;
    wipe();
    write(S, '.studio/train/unity-queue.json', '[]\n');
    write(S, '.studio/events-340u2.jsonl', `${landed(30, 'T-0')}\n`);
    gapRun(now, ON);
    const emptyGaps = gaps().length;
    wipe();
    write(S, '.studio/train/unity-queue.json', `${JSON.stringify(queue)}\n`);
    write(S, '.studio/events-340u2.jsonl', `${landed(2, 'T-0')}\n`);
    gapRun(now, ON);
    await guard('3.40 (u4-off) the alert never fires with the switch unset, with an empty queue, or with a landing inside the gap', () => [offGaps === 0 && emptyGaps === 0 && gaps().length === 0, line({ offGaps, emptyGaps, recent: gaps().length })]);
  }

  // ---- u5: `task add` help ----
  {
    wipe();
    const help = node(['harness/task.mjs', 'add']);
    const text = out(help);
    const types = ['bug', 'chore', 'study', 'research', 'balance', 'fun', 'playtest', 'review', 'docs'];
    write(S, 'studio/bible/bible.json', `${JSON.stringify({ signed: { by: 'tester', at: new Date().toISOString() }, pillars: [{ name: 'Clarity' }], layers: {}, phase: { open: 1 } })}\n`);
    const gate = script('u5-gate', `import { gateTask } from ${u('harness/task.mjs')};
const a = gateTask({ title: 'Add a thing', role: 'builder', meta: { requireLane: false, lane: 'src' } });
const b = gateTask({ title: 'Add a thing', role: 'builder', meta: { requireLane: false, lane: 'src', phase: 1 } });
const c = gateTask({ title: 'Add a thing', role: 'builder', meta: { requireLane: false, lane: 'src', serves: 'pillar:Clarity' } });
console.log(JSON.stringify({ a: a.message, b: b.message, c: c.message }));`);
    const g = gate.j || {};
    const works = (m, flag) => String(m || '').includes(flag) && /npm run task -- add "Add a thing"[^\n]*--phase 1[^\n]*--serves pillar:Clarity/.test(String(m || ''));
    await guard('3.40 (u5) the `task add` usage holds one complete example per task type, and a missing --phase or --serves is refused naming the flag and showing a working command', () => [
      help.status === 1 && types.every((t) => new RegExp(`add "[^"]+" --role \\w+[^\\n]*--type ${t}\\b`).test(text)) && /--phase/.test(g.a || '') && works(g.a, '--phase') && /--serves/.test(g.b || '') && works(g.b, '--serves') && /--phase/.test(g.c || '') && works(g.c, '--phase'),
      line({ status: help.status, text: text.slice(0, 600), g })]);
  }

  // ---- u6: the land-run estimate ----
  {
    const now = Date.parse('2026-12-08T10:00:00Z');
    const dur = (mins) => ({ unity: mins.map((m, i) => ({ kind: 'land', ms: m * 60000, status: 'pass', at: new Date(now - (mins.length - i) * 3600000).toISOString() })) });
    const stage = (mins, env) => { wipe(); write(S, '.studio/engine/durations.json', `${JSON.stringify(dur(mins))}\n`); return script('u6', `Date.now = () => ${now};
import fs from 'node:fs';
import path from 'node:path';
const { unityStatusText } = await import(${u('harness/unity-train.mjs')});
fs.mkdirSync('.studio/locks', { recursive: true });
fs.writeFileSync('.studio/locks/unity-train.lock', JSON.stringify({ pid: process.pid, at: ${now - 5 * 60000}, id: 'tr1', by: 't', lanes: [], stage: { name: 'land', at: ${now - 5 * 60000} }, stages: [] }));
const text = unityStatusText(process.cwd(), { engine: 'unity' });
console.log(JSON.stringify({ line: text.split('\\n').filter((l) => /^Expected finish/.test(l)) }));`, env); };
    const five = stage([60, 70, 80, 90, 150], ON);
    const two = stage([60, 150], ON);
    const offFive = stage([60, 70, 80, 90, 150], {});
    const offTwo = stage([60, 150], {});
    const hh = (min) => new Date(now + min * 60000).toISOString().slice(11, 16);
    await guard('3.40 (u6) five recorded land runs give the median and the slow case ("usually about 80 min, up to about 150 min when the machine is loaded"); two give "no estimate yet (2 of 3 runs recorded)"', () => [
      /usually about 80 min/.test(five.j?.line?.[0] || '') && /up to about 150 min when the machine is loaded/.test(five.j?.line?.[0] || '') && five.j.line.length === 1 && /^Expected finish: no estimate yet \(2 of 3 runs recorded\)/.test(two.j?.line?.[0] || ''), line({ five: five.j || five.raw, two: two.j || two.raw })]);
    await guard('3.40 (u6-off) switch unset: the expected-finish line is byte-for-byte what it is today for five runs and for two', () => [
      offFive.j?.line?.[0] === `Expected finish: about ${hh(75)} UTC (about 75 min), from the median of the last 5 land run(s).` && offTwo.j?.line?.[0] === `Expected finish: about ${hh(145)} UTC (about 145 min), from the median of the last 2 land run(s).`, line({ offFive: offFive.j || offFive.raw, offTwo: offTwo.j || offTwo.raw })]);
  }

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
