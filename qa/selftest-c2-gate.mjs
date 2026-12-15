/**
 * qa/selftest-c2-gate.mjs: switches that bind, and a red decided with no person (harness/start-gate.mjs,
 * harness/engine-steps.mjs stepInput / redWaitMin, harness/engine-quarantine.mjs quarantineTargetRed, the session-load and
 * quota-probe fixes).
 * gate    auto-start off, a wind-down, a tool at its week's line or over budget, a quota mark: each denies; a start by hand
 *         passes the first two, and passes an over-budget tool only with --over-budget --why.
 * order   startAgent calls the gate before its budget stop and before anything is spawned; a supervisor pass with
 *         auto-start off starts nothing and with it on starts a builder.
 * red     an owned red goes to the owner's run alone by name; a red no lane owns goes to the target alone first, then past
 *         it by quarantine when the studio allows it (engines.<x>.targetRed "past"), with no retry, wait or suspect run.
 * store   the quarantine is kept at most 48 h with one fix task; without the permission it is only proposed.
 * load    meta.loaded survives a failing leak check; a log with no init record says so once a day per role.
 * quota   a one-word probe does not clear a quota mark; a real session that ends clean does.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { guardOf } from './kit.mjs';

export async function selftestC2Gate({ dir, report, tmpRoot }) {
  const guard = guardOf(report);
  const mod = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const { startGate, gatedTool, gatePct, WINDDOWN_DEFAULT_PCT } = await mod('start-gate.mjs');
  const now = Date.parse('2026-01-10T12:00:00Z');
  const row = (tool, pct) => ({ tool, weekly: 100, pct });
  const deps = (o = {}) => ({ autostartOn: () => o.auto !== false, readWinddown: () => o.wd || null, budgetStatus: () => o.rows || [], exhaustedUntil: (t) => (o.out || {})[t] || null, readBudget: () => ({ order: o.order || [] }) });
  const gate = (o, d, env = {}) => startGate({ role: 'builder', tool: 'alpha', now, env, ...o, deps: deps(d) });

  await guard('C2 gate: with auto-start off a start that is not by hand is denied, and a start by hand passes', () => {
    const a = gate({ byHand: false }, { auto: false }); const b = gate({ byHand: true }, { auto: false }); const c = gate({ byHand: false }, { auto: true });
    return [!a.allow && /auto-start is off/.test(a.reasons[0]) && b.allow && c.allow, JSON.stringify({ a, b, c })];
  });
  await guard('C2 gate: an active wind-down denies a start that is not by hand; by hand it passes', () => {
    const wd = { manual: true, until: new Date(now + 3600000).toISOString(), why: 'asked by a person' };
    const a = gate({ byHand: false }, { wd }); const b = gate({ byHand: true }, { wd }); const over = gate({ byHand: false }, { wd: { ...wd, until: new Date(now - 1000).toISOString() } });
    return [!a.allow && /winding down/.test(a.reasons.join(' ')) && b.allow && over.allow, JSON.stringify({ a, b, over })];
  });
  await guard(`C2 gate (H6): with STUDIO_USAGE_WINDDOWN_PCT unset the line is ${WINDDOWN_DEFAULT_PCT}%: a tool at 91% starts nothing that is not by hand, another tool does`, () => {
    const rows = [row('alpha', 0.91), row('beta', 0.2)];
    const a = gate({ byHand: false }, { rows }); const b = gate({ byHand: false, tool: 'beta' }, { rows }); const hand = gate({ byHand: true }, { rows });
    const off = gate({ byHand: false }, { rows }, { STUDIO_USAGE_WINDDOWN_PCT: 'off' }); const set = gate({ byHand: false }, { rows: [row('alpha', 0.7)] }, { STUDIO_USAGE_WINDDOWN_PCT: '60' });
    return [gatePct({}) === 90 && gatePct({ STUDIO_USAGE_WINDDOWN_PCT: 'off' }) === null && !a.allow && b.allow && hand.allow && off.allow && !set.allow, JSON.stringify({ a, b, hand, off, set })];
  });
  await guard('C2 gate: a tool at 100% of its week starts nothing; by hand only with --over-budget and --why', () => {
    const rows = [row('alpha', 1.03)];
    const a = gate({ byHand: false }, { rows }); const b = gate({ byHand: true }, { rows }); const c = gate({ byHand: true, overBudget: true }, { rows }); const d = gate({ byHand: true, overBudget: true, why: 'a release is due' }, { rows });
    return [!a.allow && !b.allow && /--over-budget/.test(b.reasons[0]) && !c.allow && d.allow, JSON.stringify({ a, b, c, d })];
  });
  await guard('C2 gate: a builder of the API-key pool bills its own key: the plan at 103% of its week, a wind-down and a quota mark do not hold it; auto-start off does', () => {
    const rows = [row('alpha', 1.03)]; const wd = { manual: true, until: new Date(now + 3600000).toISOString(), why: 'asked' }; const out = { alpha: new Date(now + 3600000).toISOString() };
    const a = gate({ byHand: false, pool: true }, { rows, wd, out }); const plan = gate({ byHand: false }, { rows, wd, out }); const off = gate({ byHand: false, pool: true }, { rows, auto: false });
    return [a.allow && !plan.allow && !off.allow && /auto-start is off/.test(off.reasons[0]), JSON.stringify({ a, plan, off })];
  });
  await guard('C2 gate: a quota mark in force denies the tool, by hand too', () => {
    const out = { alpha: new Date(now + 3600000).toISOString() };
    const a = gate({ byHand: false }, { out }); const b = gate({ byHand: true }, { out }); const c = gate({ byHand: false, tool: 'beta' }, { out });
    return [!a.allow && !b.allow && /out of quota/.test(a.reasons[0]) && c.allow, JSON.stringify({ a, b, c })];
  });
  await guard('C2 gate: gatedTool passes over a tool at its line for the next tool of the budget order, and keeps the pick when none is free', () => {
    const rows = [row('alpha', 1.03), row('beta', 0.1)];
    const a = gatedTool('alpha', { now, env: {}, rows, deps: deps({ rows, order: ['alpha', 'beta'] }) });
    const b = gatedTool('alpha', { now, env: {}, rows: [row('alpha', 1.03)], deps: deps({ order: ['alpha'] }) });
    const c = gatedTool('alpha', { now, env: {}, rows: [row('alpha', 0.2)], deps: deps({ order: ['alpha', 'beta'] }) });
    return [a === 'beta' && b === 'alpha' && c === 'alpha', JSON.stringify({ a, b, c })];
  });

  await guard('C2 order: startAgent calls the start gate before anything is spawned or claimed (after its budget stop, which logs its own skip, and after the refusals that say who may start what); every call site is listed', () => {
    const src = fs.readFileSync(path.join(dir, 'harness', 'agent.mjs'), 'utf8');
    const at = src.indexOf('export function startAgent(');
    const body = src.slice(at, src.indexOf('\nexport ', at + 10));
    const g = body.indexOf('startGate(');
    const later = ['spawn(', 'spawnSync(', 'claim('].map((w) => body.indexOf(w)).filter((i) => i >= 0);
    const stop = body.indexOf('launchStop(');
    const noTask = body.indexOf('asking the game dev');
    const sites = String(spawnSync('git', ['grep', '-n', 'startAgent(', '--', 'harness/', 'scripts/'], { cwd: dir, encoding: 'utf8', windowsHide: true }).stdout || '').split('\n').filter(Boolean);
    const files = [...new Set(sites.map((l) => l.split(':')[0]))].sort();
    const known = ['harness/agent.mjs', 'harness/ask.mjs', 'harness/director.mjs', 'harness/supervisor.mjs', 'harness/watch.mjs'];
    return [at >= 0 && g > 0 && later.length > 0 && later.every((i) => g < i) && stop > 0 && stop < noTask && noTask < g && files.every((f) => known.includes(f)), `gate at ${g}, budget stop at ${stop}, later at ${later.join(',')}; call sites in ${files.join(', ')} (a new file that starts sessions must be added here after checking it goes through startAgent)`];
  });

  // A supervisor pass in the copy with stub launcher functions: what it asked to start.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(STUDIO_|AGENT_|CLAUDE|ANTHROPIC|AI_AGENT)/i.test(k))), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
    STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_TEST_MACHINE: 'none', STUDIO_TEST_FREEMEM_MB: '64000', STUDIO_QUOTA_PROBE: 'off', STUDIO_JANITOR: 'off',
    STUDIO_DAILY_TOKEN_CAP: 'off', STUDIO_LAUNCH_LOCK_SEC: '1', STUDIO_AGENT_TOOL: 'claude', AGENT_EVENTS_FILE: path.join(dir, '.studio', 'events-c2gate.jsonl'), AGENT_EVENTS_MIRROR: '' };
  const run = (args, more = {}) => spawnSync(process.execPath, args, { cwd: dir, env: { ...env, ...more }, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  fs.mkdirSync(path.join(dir, '.studio'), { recursive: true }); fs.writeFileSync(env.AGENT_EVENTS_FILE, '');
  for (const f of ['studio/budget.json', '.studio/winddown.json', '.studio/tool-quota.json']) fs.rmSync(path.join(dir, f), { force: true });
  run(['harness/task.mjs', 'add', 'Make the crate stack', '--role', 'builder', '--priority', 'P1']);
  const probe = path.join(tmpRoot, `c2gate-${process.pid}.mjs`);
  fs.writeFileSync(probe, `import { supervise } from ${JSON.stringify(pathToFileURL(path.join(dir, 'harness', 'supervisor.mjs')).href)};
const started = [];
const deps = { sessions: () => [], startAgent: (o) => { started.push(o.role); return { ok: true }; }, launchableRoles: (r) => r.filter((x) => x === 'builder'), nextAgentName: (role) => role + '-t' + (started.length + 1), pauseAgent: () => {} };
const r = await supervise({ deps }, { startedAt: Date.now() - 1000, names: [] });
console.log(JSON.stringify({ started, why: r.why || [] })); process.exit(0);
`);
  const pass = () => { const r = run([probe]); try { return JSON.parse(String(r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop()); } catch { return { err: `${r.stdout}${r.stderr}`.slice(-600) }; } };
  await guard('C2 order: a supervisor pass with auto-start off starts nothing and says why; with it on it starts a builder', () => {
    run(['harness/mode.mjs', 'autostart', 'off', '--by', 'tester']); const off = pass();
    run(['harness/mode.mjs', 'autostart', 'on', '--by', 'tester']); const on = pass();
    return [off.started?.length === 0 && /auto-start is off/.test((off.why || []).join(' ')) && on.started?.length >= 1, JSON.stringify({ off, on }).slice(0, 900)];
  });
  fs.rmSync(probe, { force: true });

  const { nextStep, stepInput, redWaitMin } = await mod('engine-steps.mjs');
  const lanes = ['L1', 'L2', 'L3'];
  const land = (failures) => ({ kind: 'land', group: lanes.slice(), status: 'red', failures });
  const state = { stageRetryOn: true, probeHonoured: true };
  const next = (o) => nextStep(stepInput({ cfg: {}, lanes: lanes.slice(), state, ...o }));
  await guard('C2 red: a red a lane owns goes straight to that owner alone by name: no retry, no ties, no check of the target first', () => {
    const results = [land(['S.Own', 'S.Other'])];
    const first = next({ results });
    const st = next({ results, owners: { 'S.Own': ['L2'], 'S.Other': [] } });
    return [first.step === 'owners' && st.step === 'owner-alone' && st.group[0] === 'L2' && st.run === 'name', JSON.stringify({ first: first.step, st })];
  });
  await guard('C2 red: where engines.<x>.targetRed is "past", a red no lane owns goes to the target alone first and, red there, is quarantined past; without it the order is as before and a red target waits', () => {
    const results = [land(['S.A', 'S.B'])]; const owners = { 'S.A': [], 'S.B': [] };
    const a = next({ cfg: { targetRed: 'past' }, results, owners }); const legacy = next({ cfg: {}, results, owners });
    const probed = [...results, { kind: 'probe', group: [], status: 'red', failures: ['S.A', 'S.B'], byName: true, check: true }];
    const past = next({ cfg: { targetRed: 'past' }, results: probed, owners });
    const stop = next({ cfg: {}, results: probed, owners, state: { ...state, stageRetried: true } });
    const green = next({ cfg: { targetRed: 'past' }, results: [...results, { kind: 'probe', group: [], status: 'pass', failures: [], byName: true, check: true }], owners });
    return [legacy.step === 'retry' && a.step === 'probe' && a.check === true && past.step === 'known-red' && past.quarantine === true && past.known.length === 2 && stop.step === 'wait-target' && !['probe', 'known-red', 'wait-target'].includes(green.step), JSON.stringify({ a, past: past.step, stop: stop.step, green: green.step })];
  });
  await guard('C2 red: a red only on listed flaky tests keeps its flaky path (no target-first, the stage retry is not taken away)', () => {
    const i = stepInput({ cfg: { flakyTests: ['S.Flaky'] }, lanes: lanes.slice(), results: [land(['S.Flaky'])], owners: { 'S.Flaky': [] }, state });
    return [i.targetFirst === false && i.stageRetry === true, JSON.stringify({ targetFirst: i.targetFirst, stageRetry: i.stageRetry })];
  });
  await guard('C2 red: no window for a person when a lane owns the red, or when the train may settle a red target itself and the tests run by name', () => {
    const cfg = { overseerWindowMin: 5, targetRed: 'past' };
    const a = redWaitMin({ cfg, owners: { 'S.A': [] }, tests: ['S.A'], lanes }); const stop = redWaitMin({ cfg: { overseerWindowMin: 5 }, owners: { 'S.A': [] }, tests: ['S.A'], lanes }); const b = redWaitMin({ cfg, owners: {}, tests: [], lanes });
    const c = redWaitMin({ cfg, owners: { 'S.A': [] }, tests: ['S.A'], lanes, byNameOk: false }); const d = redWaitMin({ cfg, owners: { 'S.A': ['L1'] }, tests: ['S.A'], lanes, byNameOk: false }); const e = redWaitMin({ cfg: {}, owners: {}, tests: [], lanes });
    return [a === 0 && stop === 5 && b === 5 && c === 5 && d === 0 && e === 0, JSON.stringify({ a, stop, b, c, d, e })];
  });

  const { quarantineTargetRed, activeQuarantine, TARGET_RED_HOURS } = await mod('engine-quarantine.mjs');
  const gameFile = path.join(dir, 'studio', 'game.json');
  const game = (() => { try { return JSON.parse(fs.readFileSync(gameFile, 'utf8')); } catch { return {}; } })();
  const setEngine = (cfg) => fs.writeFileSync(gameFile, `${JSON.stringify({ ...game, engines: { ...(game.engines || {}), benchengine: cfg } }, null, 2)}\n`);
  await guard('C2 store: tests red on the target alone are quarantined for at most 48 h with one fix task on the board', async () => {
    setEngine({ targetRed: 'past' });
    const r = await quarantineTargetRed({ root: dir, engine: 'benchengine', tests: ['S.A', 'S.B'], train: 'train-1', now });
    const act = activeQuarantine(dir, 'benchengine', now).filter((e) => ['S.A', 'S.B'].includes(e.test));
    const board = fs.readFileSync(path.join(dir, 'studio', 'NEXT.md'), 'utf8');
    return [r.ok === true && TARGET_RED_HOURS === 48 && act.length === 2 && act.every((e) => Date.parse(e.until) - now === 48 * 3600000 && e.task && board.includes(e.task)) && activeQuarantine(dir, 'benchengine', now + 49 * 3600000).length === 0, JSON.stringify({ r, act }).slice(0, 700)];
  });
  await guard('C2 store: without engines.<x>.targetRed "past" nothing is stored: the quarantine is only proposed', async () => {
    setEngine({});
    const r = await quarantineTargetRed({ root: dir, engine: 'benchengine', tests: ['S.C'], train: 'train-2', now });
    return [r.ok === false && r.proposed === true && activeQuarantine(dir, 'benchengine', now).length === 0, JSON.stringify(r)];
  });
  fs.writeFileSync(gameFile, `${JSON.stringify(game, null, 2)}\n`);

  const { sessionLoad, recordTypes } = await mod('session-load.mjs');
  await guard('C2 load: meta.loaded is read from an init record that follows hook records; a log with none is said once a day per role', () => {
    const hook = (s) => JSON.stringify({ type: 'system', subtype: s });
    const init = JSON.stringify({ type: 'system', subtype: 'init', tools: ['Read', 'mcp__a__b'], skills: [], plugins: [], slash_commands: ['x'], agents: [] });
    const log = [hook('hook_started'), hook('hook_started'), hook('hook_progress'), hook('hook_response'), hook('hook_response'), init, JSON.stringify({ type: 'assistant' })].join('\n');
    const sd = path.join(tmpRoot, `c2load-${process.pid}`); fs.mkdirSync(sd, { recursive: true });
    const seen = []; const emit = (e) => seen.push(e);
    const ok = sessionLoad({ agent: 'b-1', role: 'builder', tool: 'claude', log, stateDir: sd, emit });
    const none = sessionLoad({ agent: 'b-2', role: 'builder', tool: 'claude', log: [hook('hook_started'), JSON.stringify({ type: 'assistant' })].join('\n'), stateDir: sd, emit });
    const again = sessionLoad({ agent: 'b-3', role: 'builder', tool: 'claude', log: 'not a record', stateDir: sd, emit });
    const un = seen.filter((e) => e.type === 'agent.load.unverified');
    return [ok?.tools === 2 && ok.mcpTools === 1 && none === null && again === null && un.length === 1 && /system\/hook_started, assistant/.test(un[0].msg) && recordTypes(log, 3).join() === 'system/hook_started,system/hook_started,system/hook_progress', JSON.stringify({ ok, n: un.length, msg: un[0]?.msg })];
  });

  await guard('C2 quota: a one-word probe that answers does not clear a quota mark; a real session that ends without a limit does', () => {
    const f = path.join(tmpRoot, `c2quota-${process.pid}.mjs`);
    fs.writeFileSync(f, `import fs from 'node:fs';
const b = await import(${JSON.stringify(pathToFileURL(path.join(dir, 'harness', 'budget.mjs')).href)});
fs.mkdirSync(${JSON.stringify(path.join(dir, '.studio'))}, { recursive: true });
fs.writeFileSync(b.QUOTA_FILE, JSON.stringify({ claude: { until: new Date(Date.now() + 3600000).toISOString(), at: new Date().toISOString(), why: 'limit' } }));
const p = b.probeTool('claude');
const after = Boolean(b.quotaMark('claude'));
const dirty = b.sessionEndedClean('claude', { limited: true, turns: 4 }); const idle = b.sessionEndedClean('claude', { limited: false, turns: 0 });
const kept = Boolean(b.quotaMark('claude'));
const clean = b.sessionEndedClean('claude', { limited: false, turns: 4 });
console.log(JSON.stringify({ ok: p.ok, after, dirty, idle, kept, clean, left: Boolean(b.quotaMark('claude')) })); process.exit(0);
`);
    const r = run([f], { STUDIO_CLAUDE_PROBE_CMD: `"${process.execPath}" -e "process.exit(0)"` });
    fs.rmSync(f, { force: true }); fs.rmSync(path.join(dir, '.studio', 'tool-quota.json'), { force: true });
    let o = {}; try { o = JSON.parse(String(r.stdout || '').trim().split('\n').pop()); } catch { /* shown below */ }
    return [o.ok === true && o.after === true && o.dirty === false && o.idle === false && o.kept === true && o.clean === true && o.left === false, `${JSON.stringify(o)} ${String(r.stderr || '').slice(-300)}`];
  });
}
