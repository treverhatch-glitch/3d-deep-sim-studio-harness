/**
 * qa/selftest-351e.mjs — 3.51 (e): sessions, models and the board.
 * e1 the current Claude models have a 1M window and hand off at a fixed point (300k), a studio override moves it, an
 *    older model is unchanged, engine porters left the early-refresh roles; e2 a session that ends at the turn ceiling
 *    ends with status warn and meta.capped; e3 a task's effort and model reach the claude launch, no effort flag
 *    without one, a model of another family is not passed; e4 studio/mcp-roles.json filters a clean session's servers,
 *    no file changes nothing; e5 the track from the files a task names, the no-lane ask and the builder's refusal, the
 *    preflight failure, the whole-game alert; e6 an unanswered ask is posted once after 30 min and counted in the line.
 * A stand-in claude records its argv, so no real tool or key is used.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf, fileUrlOf, gEnvOf, gitEolLfUserOf, guardCap3000Of, npmShim, out, writeIn as write } from './kit.mjs';

const MIN = 60000;

export async function selftest351E({ dir, report, tmpRoot }) {
  const WIN = process.platform === 'win32';
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitEolLfUserOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const S = dir;
  const T = path.join(tmpRoot, `351e-${process.pid}`);
  const bin = path.join(T, 'bin');
  const rec = path.join(T, 'rec');
  fs.mkdirSync(rec, { recursive: true });
  for (const x of ['.studio', '.env', 'studio/beta.json', 'studio/task-holds.json', 'studio/budget.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  write(S, '.gitignore', '/.studio/\n/.lanes/\n.env\nnode_modules\n');
  write(S, '.mcp.json', `${JSON.stringify({ mcpServers: { docs: { command: 'd' }, art: { command: 'a' }, mail: { command: 'm' } } }, null, 2)}\n`);
  write(S, 'studio/overseer.json', `${JSON.stringify({ stage: 0, agent: 'watcher-o', setBy: null, setAt: null }, null, 2)}\n`);
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-351e.jsonl');
  write(S, '.studio/events-351e.jsonl', '');
  const events = eventsOf(evFile);
  const u = fileUrlOf(S);
  const imp = async (rel) => import(`${JSON.parse(u(rel))}?t=${Date.now()}`);

  // ---- the stand-in claude: records its argv and the MCP file it was given, then ends as AGENT_E_END says ----
  const fake = `// The stand-in claude (qa/selftest-351e.mjs).
const fs = require('fs');
const path = require('path');
const who = process.env.STUDIO_LOCK_OWNER || 'nobody';
const a = process.argv.slice(2);
const i = a.indexOf('--mcp-config');
let mcp = null;
try { mcp = i >= 0 ? JSON.parse(fs.readFileSync(a[i + 1], 'utf8')) : null; } catch { mcp = 'unreadable'; }
fs.appendFileSync(path.join(${JSON.stringify(rec)}, 'claude-' + who + '.jsonl'), JSON.stringify({ argv: a, mcp }) + '\\n');
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
say({ type: 'system', subtype: 'init', session_id: 'e', model: 'm', tools: ['Bash'], mcp_servers: [] });
say({ type: 'assistant', message: { id: 'x', content: [{ type: 'text', text: 'ok' }] } });
say({ type: 'result', subtype: 'success', is_error: false, num_turns: 2, result: 'ok', usage: { input_tokens: 1, output_tokens: 1 } });
process.stdin.on('data', () => {}); process.stdin.on('error', () => {}); process.stdin.resume();
setTimeout(() => process.exit(0), 50);
`;
  if (WIN) {
    fs.mkdirSync(path.join(bin, 'node_modules', 'fake-claude'), { recursive: true });
    fs.writeFileSync(path.join(bin, 'node_modules', 'fake-claude', 'cli.js'), fake);
    fs.writeFileSync(path.join(bin, 'claude.cmd'), npmShim('fake-claude'));
  } else {
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'claude'), `#!/usr/bin/env node\n${fake}`);
    fs.chmodSync(path.join(bin, 'claude'), 0o755);
  }
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI|ENABLE_CLAUDEAI)/i.test(k)) clean[k] = '';
  const home = path.join(T, 'home');
  fs.mkdirSync(home, { recursive: true });
  const base = {
    ...clean, ...ident, HOME: home, USERPROFILE: home, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: '', STUDIO_WORKTREES: 'off', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off',
    STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_POST_BROWSER_PLAY: 'off', STUDIO_QUOTA_PROBE: 'off',
    STUDIO_REACHABILITY: 'off', STUDIO_IDLE_EXIT_MIN: '0', STUDIO_HEARTBEAT_SEC: '1', STUDIO_UPGRADE_WATCH_MIN: 'off', STUDIO_DRIFT: 'off', STUDIO_LANE_INFER: 'off', STUDIO_VISUAL_GATE: 'off',
    STUDIO_REFRESH_RELAUNCH: '0', STUDIO_OWNER_KEY: path.join(T, 'no-owner-key.pem'), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '', STUDIO_TEST_MACHINE: 'none',
    STUDIO_TEST_FREEMEM_MB: '64000',
  };
  const envOf = (extra = {}) => {
    const e = { ...process.env, ...base, ...extra };
    const keys = Object.keys(e).filter((k) => k.toUpperCase() === 'PATH');
    const was = keys.map((k) => e[k]).find(Boolean) || '';
    for (const k of keys) delete e[k];
    e.PATH = `${bin}${path.delimiter}${was}`;
    for (const [k, v] of Object.entries(e)) if (v === undefined) delete e[k];
    return e;
  };
  const node = (args, extra = {}) => spawnSync(process.execPath, args, { windowsHide: true, cwd: S, encoding: 'utf8', env: envOf(extra), timeout: 180000 });
  const task = (args, extra = {}) => node(['harness/task.mjs', ...args], extra);
  const idOf = (r) => (/"id":\s*"(T-\d+)"/.exec(out(r)) || [])[1] || '';
  const addTask = (title, ...flags) => idOf(task(['add', title, '--role', 'builder', ...flags]));
  /** One attached claude session on `id`; returns what the stand-in saw and the session's end event. */
  const launch = (agent, id, { model = 'claude-sonnet-4-5', extra = {} } = {}) => {
    const evFrom = events().length;
    const r = node(['harness/agent.mjs', 'start', '--role', 'builder', '--agent', agent, '--tool', 'claude', '--model', model, '--task', id, '--attach'], extra);
    const seen = (() => { try { return fs.readFileSync(path.join(rec, `claude-${agent}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).pop(); } catch { return null; } })();
    const evs = events().slice(evFrom);
    return { r, seen, evs, end: evs.filter((e) => e.type === 'agent.session.end').pop() || null };
  };
  const flagOf = (argv, f) => { const i = (argv || []).indexOf(f); return i >= 0 ? argv[i + 1] : null; };

  // ===== (e1) windows and the hand-off point =====
  await guard('3.51 (e1) the current Claude models have a 1M window and hand off at 300k (a studio override moves it); an older model keeps 200k and its percent rule; engine porters refresh at the builders\' point, reviewers early (fails before: 200k for every Claude model, no hand-off figure)', async () => {
    const ml = await imp('harness/model-limits.mjs');
    const sc = await imp('harness/session-cap.mjs');
    const ctx = (m) => ml.limitsFor(m, {}).context;
    const windows = { o55: ctx('claude-opus-5-5'), o46: ctx('claude-opus-4-6'), s5: ctx('claude-sonnet-5'), s48: ctx('claude-sonnet-4-8'), f5: ctx('claude-fable-5-2'), m5: ctx('claude-mythos-5'), opus: ctx('opus'), sonnet: ctx('sonnet'), o41: ctx('claude-opus-4-1'), s45: ctx('claude-sonnet-4-5'), haiku: ctx('claude-haiku-4-5') };
    const big = ['o55', 'o46', 's5', 's48', 'f5', 'm5', 'opus', 'sonnet'].every((k) => windows[k] === 1000000) && ['o41', 's45', 'haiku'].every((k) => windows[k] === 200000);
    const d = (model, context, start = 20000) => sc.refreshRuleDecision({ model, context, worked: true, start, idleTurns: 0, env: {} });
    const at = { under: d('claude-opus-5-5', 290000), over: d('claude-opus-5-5', 305000), oldUnder: d('claude-opus-4-1', 125000), oldOver: d('claude-opus-4-1', 130000) };
    write(S, 'studio/model-limits.json', `${JSON.stringify({ models: { 'claude-opus-5-5': { handoff: 200000 } } })}\n`);
    const moved = { dec: d('claude-opus-5-5', 210000), ctx: ml.limitsFor('claude-opus-5-5').context };
    fs.rmSync(path.join(S, 'studio', 'model-limits.json'), { force: true });
    const pts = { porter: sc.contextPoint({}, { role: 'engine-porter' }).context, reviewer: sc.contextPoint({}, { role: 'reviewer' }).context, builder: sc.contextPoint({}, { role: 'builder' }).context };
    const ok = big && ml.limitsFor('claude-opus-5-5', {}).handoff === 300000 && !ml.limitsFor('claude-opus-4-1', {}).handoff
      && at.under.decision === 'continue' && at.over.decision === 'handoff' && at.over.threshold === 300000 && /300k/.test(at.over.why)
      && at.oldUnder.decision === 'continue' && at.oldOver.decision === 'handoff' && at.oldOver.threshold === 128000
      && moved.dec.decision === 'handoff' && moved.dec.threshold === 200000 && moved.ctx === 1000000
      && pts.porter === 120000 && pts.builder === 120000 && pts.reviewer === 70000;
    return [ok, JSON.stringify({ windows, at: Object.fromEntries(Object.entries(at).map(([k, v]) => [k, [v.decision, v.threshold]])), moved: [moved.dec.decision, moved.dec.threshold, moved.ctx], pts })];
  });

  // ===== (e2) a capped session says so =====
  await guard('3.51 (e2) a session that ends at the turn ceiling, or whose stream says error_max_turns, ends with status warn and meta.capped; a short session stays ok (fails before: status ok, no meta.capped)', async () => {
    const fakeOf = (name, line) => { const f = path.join(T, `${name}.mjs`); fs.writeFileSync(f, `console.log(${JSON.stringify(JSON.stringify(line))});\n`); return f; };
    const run = (agent, line) => {
      const id = addTask(`Capped check ${agent}`, '--lane', 'lib');
      const f = fakeOf(agent, line);
      const evFrom = events().length;
      const r = node(['harness/agent.mjs', 'start', '--attach', '--role', 'builder', '--agent', agent, '--task', id, '--one-task'], { STUDIO_BUILDER_CMD: `node "${f}"` });
      return { r: out(r).slice(-300), end: events().slice(evFrom).filter((e) => e.type === 'agent.session.end' && e.agent === agent).shift() || null };
    };
    const maxed = run('cap-a', { type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 80, usage: { input_tokens: 10, output_tokens: 5 } });
    const short = run('cap-c', { type: 'result', subtype: 'success', num_turns: 3, usage: { input_tokens: 1, output_tokens: 1 } });
    const rows = { maxed: [maxed.end?.status, maxed.end?.meta?.capped], short: [short.end?.status, short.end?.meta?.capped] };
    const ok = rows.maxed[0] === 'warn' && rows.maxed[1] === true && rows.short[0] === 'ok' && rows.short[1] === undefined;
    return [ok, JSON.stringify({ rows, maxed: maxed.r, short: short.r })];
  });
  await guard('3.51 (e2b) a session at the ceiling by its turn count alone (STUDIO_SESSION_CEILING_TURNS) is capped too; one under it is not (fails before: no turn count check)', async () => {
    const sc = await imp('harness/session-cap.mjs');
    const r = { at: sc.sessionCapped('', 80, {}), over: sc.sessionCapped('', 95, {}), under: sc.sessionCapped('', 79, {}), stream: sc.sessionCapped('{"type":"result","subtype":"error_max_turns"}', 2, {}), set: sc.sessionCapped('', 30, { STUDIO_SESSION_CEILING_TURNS: '30' }), none: sc.sessionCapped('', 500, { STUDIO_SESSION_CEILING_TURNS: '0' }) };
    return [r.at && r.over && !r.under && r.stream && r.set && !r.none, JSON.stringify(r)];
  });

  // ===== (e3) effort and model belong to the task =====
  await guard('3.51 (e3) task add --effort/--model and task set reach the claude launch (one agent.task_tune event each); no effort flag without one; a model of another family is not passed (fails before: no such flags, effort from the review mode)', async () => {
    const tuned = addTask('Tuned work in lib', '--lane', 'lib', '--effort', 'high', '--model', 'claude-opus-5-5');
    const plain = addTask('Plain work in lib2', '--lane', 'lib2');
    const foreign = addTask('Foreign model work in lib3', '--lane', 'lib3', '--model', 'gpt-5');
    const later = addTask('Set later in lib4', '--lane', 'lib4');
    const set = task(['set', later, '--effort', 'low', '--by', 'producer-1']);
    const bad = task(['add', 'Bad effort', '--role', 'builder', '--lane', 'lib5', '--effort', 'extreme']);
    const a = launch('tune-a', tuned);
    const b = launch('tune-b', plain);
    const c = launch('tune-c', foreign);
    const d = launch('tune-d', later);
    const tuneEvs = (x) => x.evs.filter((e) => e.type === 'agent.task_tune');
    const rows = {
      tuned: [flagOf(a.seen?.argv, '--effort'), flagOf(a.seen?.argv, '--model'), tuneEvs(a).length],
      plain: [flagOf(b.seen?.argv, '--effort'), flagOf(b.seen?.argv, '--model'), tuneEvs(b).length],
      foreign: [flagOf(c.seen?.argv, '--model'), tuneEvs(c).length],
      later: [flagOf(d.seen?.argv, '--effort'), set.status],
      bad: [bad.status, /effort/i.test(out(bad))],
    };
    const ok = rows.tuned[0] === 'high' && rows.tuned[1] === 'claude-opus-5-5' && rows.tuned[2] === 1
      && rows.plain[0] === null && rows.plain[1] === 'claude-sonnet-4-5' && rows.plain[2] === 0
      && rows.foreign[0] === 'claude-sonnet-4-5' && rows.later[0] === 'low' && rows.later[1] === 0 && rows.bad[0] !== 0 && rows.bad[1];
    return [ok, JSON.stringify({ rows, ids: [tuned, plain, foreign, later], set: out(set).slice(-200), a: out(a.r).slice(-300) })];
  });

  // ===== (e4) tool servers by role =====
  await guard('3.51 (e4) studio/mcp-roles.json gives a clean session only its role\'s servers (plus "*" and the role\'s env allow list) in a copy under the state folder; .mcp.json is never written; with no file the project file is used as before (fails before: every server, always)', async () => {
    const ae = await imp('harness/agent-env.mjs');
    const stateDir = path.join(S, '.studio');
    const project = fs.readFileSync(path.join(S, '.mcp.json'), 'utf8');
    const none = ae.cleanMcp({ root: S, stateDir, role: 'builder', env: {} });
    write(S, 'studio/mcp-roles.json', `${JSON.stringify({ builder: ['docs'], artist: ['art'], '*': ['mail'] })}\n`);
    const servers = (f) => { try { return Object.keys(JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers).sort().join(','); } catch { return 'unreadable'; } };
    const b = ae.cleanMcp({ root: S, stateDir, role: 'builder', env: {} });
    const bFile = servers(b.file);
    const allow = ae.cleanMcp({ root: S, stateDir, role: 'builder', env: { STUDIO_BUILDER_MCP_ALLOW: 'art' } });
    const allowFile = servers(allow.file);
    const other = ae.cleanMcp({ root: S, stateDir, role: 'director', env: {} });
    const id = addTask('Servers check in lib6', '--lane', 'lib6');
    const l = launch('mcp-a', id);
    const launched = l.seen?.mcp && typeof l.seen.mcp === 'object' ? Object.keys(l.seen.mcp.mcpServers || {}).sort().join(',') : String(l.seen?.mcp);
    fs.rmSync(path.join(S, 'studio', 'mcp-roles.json'), { force: true });
    const rows = { none: [none.file === path.join(S, '.mcp.json'), none.servers.sort().join(',')], b: [b.file !== path.join(S, '.mcp.json') && b.file.startsWith(stateDir), bFile, b.servers.sort().join(',')], allow: allowFile, other: servers(other.file), launched };
    const ok = rows.none[0] && rows.none[1] === 'art,docs,mail' && rows.b[0] && rows.b[1] === 'docs,mail' && rows.b[2] === 'docs,mail' && rows.allow === 'art,docs,mail'
      && rows.other === 'mail' && launched === 'docs,mail' && fs.readFileSync(path.join(S, '.mcp.json'), 'utf8') === project;
    return [ok, JSON.stringify(rows)];
  });

  // ===== (e5) a task with no track or no lane =====
  write(S, 'studio/game.json', `${JSON.stringify({ game: 'demo', engines: { unity: { folder: 'engine/unity-proj' } } }, null, 2)}\n`);
  write(S, 'engine/unity-proj/Assets/Scripts/Boat.cs', '// boat\n');
  write(S, 'game/demo/src/coach.test.ts', '// test\n');
  await guard('3.51 (e5) task add with no --track takes it from the files it names (an engine\'s folder, the web game\'s), and says which track it guessed and why when they disagree (fails before: no track from the files)', async () => {
    const eng = task(['add', 'Fix the crash in engine/unity-proj/Assets/Scripts/Boat.cs', '--role', 'builder']);
    const web = task(['add', 'Fix the flaky game/demo/src/coach.test.ts', '--role', 'builder']);
    const both = task(['add', 'Make engine/unity-proj/Assets/Scripts/Boat.cs match game/demo/src/coach.test.ts', '--role', 'builder']);
    const ev = events();
    const trackOf = (r) => ev.filter((e) => e.type === 'task.added' && e.task === idOf(r)).pop()?.meta?.track || null;
    const rows = { eng: [trackOf(eng), /engine:unity/.test(out(eng)) && /Boat\.cs/.test(out(eng))], web: [trackOf(web), /coach\.test\.ts/.test(out(web))], both: [trackOf(both), /guess/i.test(out(both))] };
    const ok = rows.eng[0] === 'engine:unity' && rows.eng[1] && (rows.web[0] === 'web' || rows.web[0] === null) && rows.web[1] && rows.both[1];
    return [ok, JSON.stringify({ rows, eng: out(eng).slice(0, 300), both: out(both).slice(0, 400) })];
  });
  await guard('3.51 (e5b) an engine-track builder task with no lane is refused to a builder, with one ask to the Producer ("give <ID> a lane"); with a lane it starts (fails before: the builder claims the whole game)', async () => {
    const id = addTask('Engine work nobody scoped', '--track', 'engine:unity', '--priority', 'P0');
    const asB = { STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-n1' };
    const first = task(['start', id, '--agent', 'builder-n1'], asB);
    const second = task(['start', id, '--agent', 'builder-n1'], asB);
    const asks = events().filter((e) => e.type === 'agent.ask' && e.task === id && e.to === 'producer');
    const scoped = addTask('Engine work with a lane', '--track', 'engine:unity', '--lane', 'Assets/Scripts');
    const ok3 = task(['start', scoped, '--agent', 'builder-n2'], { STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-n2' });
    const rows = { first: [first.status, /lane/i.test(out(first))], second: second.status, asks: asks.map((e) => e.msg), scoped: ok3.status };
    const ok = first.status !== 0 && rows.first[1] && second.status !== 0 && asks.length === 1 && String(asks[0].msg).includes(`give ${id} a lane`) && ok3.status === 0;
    return [ok, JSON.stringify({ rows, first: out(first).slice(-300) })];
  });
  await guard('3.51 (e5c) the preflight\'s long-run/lanes item fails when a ready P0 or P1 engine task has no lane (fails before: WARN)', async () => {
    // In a child with the unit's event file (the board's events are there).
    const r = node(['--input-type=module', '-e', `import { longRunItems } from ${u('harness/upgrade-preflight.mjs')}; console.log(JSON.stringify(await longRunItems(process.cwd())));`]);
    let all = [];
    try { all = JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch { all = [{ raw: out(r).slice(-400) }]; }
    const items = all.filter((x) => JSON.stringify(x).includes('long-run/lanes'));
    const it = items[0] || {};
    const st = it.status || it.level || it.result || JSON.stringify(it);
    return [/FAIL/.test(String(st)) && /T-\d+/.test(JSON.stringify(it)), JSON.stringify(items).slice(0, 600)];
  });
  await guard('3.51 (e5d) one alert when a builder with no lane has kept more than 2 ready tasks waiting for 15 minutes; not sooner, not twice, not for 2 (fails before: no such watch)', async () => {
    const tg = await imp('harness/track-guess.mjs');
    const said = [];
    const file = path.join(T, 'whole.json');
    const deps = { file, emit: (e) => said.push(['event', e]), notice: (n) => said.push(['notice', n]) };
    const t0 = Date.parse('2026-12-09T10:00:00Z');
    const running = [{ task: 'T-90' }];
    const three = ['T-91', 'T-92', 'T-93'];
    const a = tg.wholeGameWatch({ running, waiting: three, now: t0, deps });
    const b = tg.wholeGameWatch({ running, waiting: three, now: t0 + 10 * MIN, deps });
    const c = tg.wholeGameWatch({ running, waiting: three, now: t0 + 16 * MIN, deps });
    const d = tg.wholeGameWatch({ running, waiting: three, now: t0 + 30 * MIN, deps });
    const two = tg.wholeGameWatch({ running: [{ task: 'T-80' }], waiting: ['T-81', 'T-82'], now: t0 + 60 * MIN, deps });
    const twoLater = tg.wholeGameWatch({ running: [{ task: 'T-80' }], waiting: ['T-81', 'T-82'], now: t0 + 90 * MIN, deps });
    const ev = said.filter((x) => x[0] === 'event').map((x) => x[1]);
    const ok = !a.length && !b.length && c.length === 1 && !d.length && !two.length && !twoLater.length && ev.length === 1 && /T-90/.test(ev[0].msg) && said.some((x) => x[0] === 'notice');
    return [ok, JSON.stringify({ a, b, c, d, two, said })];
  });

  // ===== (e6) an agent's question nobody answers =====
  await guard('3.51 (e6) an agent.ask to the Producer with no answer after 30 minutes is posted to the studio status naming the overseer, once; an answered or newer ask is not; asks blocking a P0 or a chain-breaker are counted in the line (fails before: nothing)', async () => {
    const ae = await imp('harness/ask-escalate.mjs');
    const lp = await imp('harness/line-producer.mjs');
    const now = Date.parse('2026-12-09T12:00:00Z');
    const at = (m) => new Date(now - m * MIN).toISOString();
    const evs = [
      { ts: at(45), type: 'agent.ask', agent: 'builder-q1', to: 'producer', task: 'T-11', msg: 'which scene owns the gate?' },
      { ts: at(50), type: 'agent.ask', agent: 'builder-q2', to: 'producer', task: 'T-12', msg: 'may I split this?' },
      { ts: at(40), type: 'agent.note', agent: 'producer-1', to: 'builder-q2', msg: 'yes, split it' },
      { ts: at(10), type: 'agent.ask', agent: 'builder-q3', to: 'producer', task: 'T-13', msg: 'too new to page' },
      { ts: at(60), type: 'agent.ask', agent: 'harness', to: 'producer', task: 'T-14', msg: 'T-14 is parked', meta: { ask: 'T-14:parked' } },
    ];
    const said = [];
    const deps = { file: path.join(T, 'asks-escalated.json'), emit: (e) => said.push(['event', e]), notice: (n) => said.push(['notice', n]), overseer: 'watcher-o' };
    ae.escalateAsks({ events: [], now: now - 3 * 3600000, deps }); // 3.70: the state file exists, so these asks are not "first run" ones
    const first = ae.escalateAsks({ events: evs, now, deps });
    const again = ae.escalateAsks({ events: evs, now: now + 5 * MIN, deps });
    const open = ae.unansweredAsks(evs, now);
    const t = (id, priority) => ({ id, title: id, role: 'builder', state: 'ready', priority, meta: {} });
    const facts = { now, tasks: [t('T-11', 'P0'), t('T-12', 'P1'), t('T-13', 'P2')], holds: {}, done: new Set(), sessions: [], pace: { maxAgents: 4, perRole: { builder: 2 }, label: 'Test' }, rig: { known: true, byRam: 6, cpuBusy: 0.1, cpuHold: false, why: 'room' }, models: {}, asks: open };
    const p = lp.linePlan(facts);
    const line = (p.reasons || []).join(' | ');
    const notices = said.filter((x) => x[0] === 'notice').map((x) => x[1].text || x[1]);
    const ok = first.length === 1 && first[0].task === 'T-11' && !again.length && notices.length === 1 && /watcher-o/.test(notices[0]) && /T-11/.test(notices[0])
      && said.some((x) => x[0] === 'event' && x[1].type === 'ask.escalated') && /1 unanswered ask/.test(line) && /T-11/.test(line);
    return [ok, JSON.stringify({ first, again, open: open.map((a) => a.task), said, line })];
  });
}
