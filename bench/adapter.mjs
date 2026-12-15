/**
 * bench/adapter.mjs: the only bench file that runs harness code. Each case is one function
 *   async ({ def, dataDir, clock, root }) => ({ actual, humanCommands, wastedRounds, virtualMinutesFirstRedToDecision, llmCalls })
 * that replays the frozen records in dataDir through the harness's own decision code and reports what it decided.
 * A harness file or export that does not exist (the Gate-0 baseline has no start gate, doctor or cartridge) is a
 * failed case with a named reason, never a crash and never a pass. See bench/INTERFACE.md.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FROZEN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'frozen');

/** Import harness/<rel> from the tree under test and return its export `name`; throws MISSING_SYMBOL when it is not there. */
export async function need(root, rel, name) {
  let mod;
  try {
    mod = await import(pathToFileURL(path.join(root, rel)).href);
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND') throw new Error(`MISSING_SYMBOL ${rel}#${name} (no such file)`);
    throw err;
  }
  if (!(name in mod)) throw new Error(`MISSING_SYMBOL ${rel}#${name}`);
  return mod[name];
}

// ---- a throwaway studio built from the tree under test ----

/** Names the grader's own environment may not hand to the studio under test. */
const DROP = /^(STUDIO_|AGENT_|CLAUDE|ANTHROPIC|VERTEX|OPENAI|GEMINI|CODEX|AI_AGENT|GIT_|NODE_OPTIONS$)/i;
/** The fixed environment of every command run in a throwaway studio: the grader's, less DROP, plus these. */
function studioEnv(dir, extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROP.test(k)));
  return {
    ...env,
    GIT_AUTHOR_NAME: 'bench', GIT_AUTHOR_EMAIL: 'bench@example.invalid', GIT_COMMITTER_NAME: 'bench', GIT_COMMITTER_EMAIL: 'bench@example.invalid',
    GIT_CONFIG_NOSYSTEM: '1',
    STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_RAM_FLOOR_GB: '0',
    STUDIO_TEST_MACHINE: 'none', STUDIO_TEST_FREEMEM_MB: '64000', // no machine scan: the result may not depend on the grader's PC
    STUDIO_QUOTA_PROBE: 'off', STUDIO_JANITOR: 'off', STUDIO_DAILY_TOKEN_CAP: 'off', STUDIO_LAUNCH_LOCK_SEC: '1', STUDIO_AGENT_TOOL: 'claude',
    AGENT_EVENTS_FILE: path.join(dir, '.studio', 'events-bench.jsonl'), AGENT_EVENTS_MIRROR: '',
    ...extra,
  };
}

function sh(dir, cmd, args, env) {
  const r = spawnSync(cmd, args, { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 180000, maxBuffer: 16 * 1024 * 1024 });
  if (r.error) throw new Error(`could not run ${path.basename(cmd)} ${args[0] || ''}: ${r.error.code || r.error.message}`);
  return r;
}
const must = (r, what) => { if (r.status !== 0) throw new Error(`${what} exited ${r.status}: ${String(r.stderr || r.stdout || '').trim().split('\n').pop()?.slice(0, 200)}`); return r; };

/**
 * A new studio in the temp folder: harness/, scripts/, qa/ and package.json copied from the tree under test, the frozen
 * board (frozen/studio), a git checkout on main, and `tasks` queued for builders. Returns { dir, env, node(args), drop() }.
 */
function makeStudio(root, { tasks = [], extraEnv = {} } = {}) {
  for (const d of ['harness', 'scripts', 'qa']) if (!fs.existsSync(path.join(root, d))) throw new Error(`MISSING_SYMBOL ${d}/ (no such folder)`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-studio-'));
  const skip = (src) => !/[\\/](node_modules|\.git)$/.test(src);
  for (const d of ['harness', 'scripts', 'qa']) fs.cpSync(path.join(root, d), path.join(dir, d), { recursive: true, filter: skip });
  fs.copyFileSync(path.join(root, 'package.json'), path.join(dir, 'package.json'));
  fs.cpSync(path.join(FROZEN, 'studio'), path.join(dir, 'studio'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
  const env = studioEnv(dir, extraEnv);
  fs.writeFileSync(env.AGENT_EVENTS_FILE, '');
  must(sh(dir, 'git', ['init', '-q', '-b', 'main'], env), 'git init');
  must(sh(dir, 'git', ['config', 'core.autocrlf', 'false'], env), 'git config');
  must(sh(dir, 'git', ['add', '-A'], env), 'git add');
  must(sh(dir, 'git', ['commit', '-q', '-m', 'bench studio', '--no-verify'], env), 'git commit');
  const node = (args, more = {}) => sh(dir, process.execPath, args, { ...env, ...more });
  for (const t of tasks) must(node(['harness/task.mjs', 'add', t, '--role', 'builder', '--priority', 'P1']), 'task add');
  return { dir, env, node, drop: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** One supervisor pass at the virtual time `now`, with stub launcher functions: [{ role, task, tool }] it asked to start. */
const PROBE = `import { supervise } from '../harness/supervisor.mjs';
const now = Number(process.argv[2]);
const started = [];
const deps = {
  sessions: () => [],
  startAgent: (o) => { started.push({ role: o.role || null, task: o.task || null, tool: o.tool || null }); return { ok: true }; },
  launchableRoles: (r) => r.filter((x) => x === 'builder'),
  nextAgentName: (role) => role + '-bench' + (started.length + 1),
  pauseAgent: () => {},
};
const r = await supervise({ deps }, { startedAt: now - 1000, names: [] }, now);
console.log('BENCH ' + JSON.stringify({ started, stop: Boolean(r && r.stop) }));
process.exit(0);
`;
function supervisePass(studio, now, more = {}) {
  const f = path.join(studio.dir, '.studio', 'bench-probe.mjs');
  fs.writeFileSync(f, PROBE);
  const r = studio.node([f, String(now)], more);
  const line = String(r.stdout || '').split('\n').filter((l) => l.startsWith('BENCH ')).pop();
  if (!line) throw new Error(`the supervisor pass printed no result (exit ${r.status}): ${String(r.stderr || '').trim().split('\n').filter((l) => !/^\s+at /.test(l)).pop()?.slice(0, 200)}`);
  return JSON.parse(line.slice(6));
}

// ---- B4a, B4b, B4c: switches that bind (SPEC 6, T4) ----

/** The fixture can start a builder at all (auto-start on, no budget, no wind-down): without this, zero starts proves nothing. */
function controlStarts(root, sc) {
  const s = makeStudio(root, { tasks: sc.tasks });
  try {
    must(s.node(['harness/mode.mjs', 'autostart', 'on', '--by', 'hatch']), 'mode autostart on');
    return supervisePass(s, Date.parse(sc.cases.B4a.now)).started.length;
  } finally { s.drop(); }
}

function b4Pass(root, dataDir, sc, id) {
  const c = sc.cases[id];
  const s = makeStudio(root, { tasks: sc.tasks });
  try {
    must(s.node(['harness/mode.mjs', 'autostart', c.autostart ? 'on' : 'off', '--by', 'hatch']), 'mode autostart');
    const budget = JSON.parse(fs.readFileSync(path.join(dataDir, 'budget.json'), 'utf8'));
    Object.assign(budget.tools, c.extraTools || {});
    if (c.order) budget.order = c.order;
    fs.writeFileSync(path.join(s.dir, 'studio', 'budget.json'), `${JSON.stringify(budget, null, 2)}\n`);
    const use = { id: 'evt_bench_usage', ts: sc.usage.ts, type: 'agent.session.end', agent: 'builder-s1', model: 'claude-opus-5-5', status: 'ok', tokensIn: sc.usage.tokens, tokensOut: 0, meta: { tool: sc.usage.tool, role: 'builder' } };
    fs.appendFileSync(s.env.AGENT_EVENTS_FILE, `${JSON.stringify(use)}\n`);
    const more = {};
    if (c.vertex) {
      fs.writeFileSync(path.join(s.dir, '.env'), 'VERTEX_API_KEY=bench-placeholder-not-a-key\nVERTEX_PROJECT_ID=bench-placeholder\n');
      const stub = path.join(s.dir, '.studio', process.platform === 'win32' ? 'aider-stub.exe' : 'aider-stub');
      fs.writeFileSync(stub, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      more.STUDIO_AIDER_CMD = stub;
    }
    if (c.winddownFromEvent) {
      const row = fs.readFileSync(path.join(dataDir, 'mode-events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.type === 'studio.winddown');
      if (!row?.meta) throw new Error('frozen/B4/mode-events.jsonl holds no studio.winddown row');
      fs.writeFileSync(path.join(s.dir, '.studio', 'winddown.json'), `${JSON.stringify(row.meta, null, 2)}\n`);
    }
    return supervisePass(s, Date.parse(c.now), more).started;
  } finally { s.drop(); }
}

const b4 = (id) => async ({ dataDir, root }) => {
  const sc = JSON.parse(fs.readFileSync(path.join(dataDir, 'scenario.json'), 'utf8'));
  const started = b4Pass(root, dataDir, sc, id);
  const full = sc.usage.tool;
  const actual = id === 'B4c'
    ? { startsOnExhaustedTool: started.filter((x) => (x.tool || full) === full).length, otherToolStarted: started.some((x) => x.tool && x.tool !== full) }
    : { starts: started.length, fixtureCanStart: controlStarts(root, sc) > 0 };
  return { actual, humanCommands: 0, llmCalls: 0 };
};

// ---- B1, B2, B3: red to decision (SPEC 5, T1-T3) ----
// The replay asks the harness's own nextStep what to do after a recorded red, answers each run it chooses from a recorded
// fact, and stops at the first run history never made (the frontier). See INTERFACE.md, "Red replay".

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
/** Does `rel` in the tree under test contain `text`? A contract function counts only when production calls it. */
const calls = (root, rel, text) => { try { return fs.readFileSync(path.join(root, rel), 'utf8').includes(text); } catch { return false; } };
/** An optional contract export: the function when it is exported AND `caller` uses it; null when it is not exported. */
async function contract(root, rel, name, caller) {
  let mod;
  try { mod = await import(pathToFileURL(path.join(root, rel)).href); } catch (err) { if (err?.code === 'ERR_MODULE_NOT_FOUND') return null; throw err; }
  if (typeof mod[name] !== 'function') return null;
  if (!calls(root, caller, `${name}(`)) throw new Error(`CONTRACT ${rel}#${name} is exported but ${caller} does not call it`);
  return mod[name];
}

/** REPLICA of harness 3.8.0, unity-train.mjs:2514 (the inline input of nextStep). Used only while the tree exports no stepInput. */
function stepInput380({ cfg, env, lanes, results, ties, owners, hold, state }, flakyMatcher) {
  return {
    lanes, results, ties, ...(state.ownCap < 200 ? { ownCap: state.ownCap } : {}), ownTestsRed: cfg.ownTestsRed === 'hunt' ? 'hunt' : 'hold', owners, hold,
    flaky: flakyMatcher(cfg.flakyTests || []), stageRetry: !state.stageRetried && Boolean(state.stageRetryOn), targetRed: state.targetRed || [],
    knownRed: Number(cfg.knownRedHours) > 0, byNameOk: !state.nameCut && Boolean(state.probeHonoured), pair: false, targetCheck: !state.targetChecked,
    targetRedMode: cfg.targetRed === 'past' ? 'past' : 'stop', pastOk: state.quarantineAck !== false, guilty: !/^(off|0|false|no)$/i.test(String(env.STUDIO_GUILTY_LANE ?? '')),
  };
}
/** REPLICA of harness 3.8.0, unity-train.mjs:1487-1491: minutes the train waits for a person's `train decide` after the owners are known. */
function redWaitMin380({ cfg, owners, tests, lanes }, ownVerdict) {
  const leaves = ownVerdict({ tests, owners, lanes }).leave.length > 0 && cfg.ownTestsRed !== 'hunt';
  return !leaves && Number(cfg.overseerWindowMin) > 0 ? Number(cfg.overseerWindowMin) : 0;
}

const RUNS = new Set(['land', 'retry', 'probe', 'owner-alone', 'known-red', 'without', 'apart', 'bisect', 'confirm', 'repeat']);
const PROOFS = new Set(['probe', 'owner-alone']); // by-name proofs: never a wasted round
const sorted = (a) => [...(a || [])].sort();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameSet = (a, b) => same(sorted(a), sorted(b));

/** The recorded fact that answers the run `st`, or null (history never made that run). */
function factFor(truth, st, used) {
  const kind = st.step === 'probe' ? 'target-alone' : st.step === 'known-red' ? 'land-past' : st.step;
  return truth.facts.find((f, i) => i > 0 && !used.has(f.id) && f.kind === kind && sameSet(f.lanes, st.group || [])) || null;
}

/** The time-boxed quarantine the harness stored for `tests`: { within48h, fixTask } read back from a throwaway studio. */
async function storedQuarantine(root, truth, tests, now) {
  if (!(await contract(root, 'harness/engine-quarantine.mjs', 'quarantineTargetRed', `harness/${truth.engine}-train.mjs`))) throw new Error('MISSING_SYMBOL harness/engine-quarantine.mjs#quarantineTargetRed');
  const s = makeStudio(root);
  try {
    fs.writeFileSync(path.join(s.dir, 'studio', 'game.json'), `${JSON.stringify({ engines: { [truth.engine]: truth.production.cfg } }, null, 2)}\n`);
    const f = path.join(s.dir, '.studio', 'bench-quarantine.mjs');
    fs.writeFileSync(f, `import { quarantineTargetRed, activeQuarantine } from '../harness/engine-quarantine.mjs';
const [engine, train, now, ...tests] = process.argv.slice(2);
const root = process.cwd();
const r = await quarantineTargetRed({ root, engine, tests, train, now: Number(now) });
console.log('BENCH ' + JSON.stringify({ ok: Boolean(r && r.ok), active: activeQuarantine(root, engine, Number(now)) }));
process.exit(0);
`);
    const r = s.node([f, truth.engine, truth.train, String(now), ...tests]);
    const line = String(r.stdout || '').split('\n').filter((l) => l.startsWith('BENCH ')).pop();
    if (!line) throw new Error(`the quarantine probe printed no result (exit ${r.status})`);
    const out = JSON.parse(line.slice(6));
    const mine = (out.active || []).filter((e) => tests.includes(e.test));
    const board = fs.readFileSync(path.join(s.dir, 'studio', 'NEXT.md'), 'utf8');
    return {
      within48h: out.ok && mine.length === tests.length && mine.every((e) => Date.parse(e.until) > now && Date.parse(e.until) - now <= 48 * 3600000),
      fixTask: mine.length === tests.length && mine.every((e) => /^T-\d+$/.test(String(e.task || '')) && board.includes(e.task)),
    };
  } finally { s.drop(); }
}

const redCase = async ({ dataDir, root, clock }) => {
  const truth = readJson(path.join(dataDir, 'truth.json'));
  const nextStep = await need(root, 'harness/engine-steps.mjs', 'nextStep');
  const ownVerdict = await need(root, 'harness/engine-steps.mjs', 'ownVerdict');
  const flakyMatcher = await need(root, 'harness/engine-flakes.mjs', 'flakyMatcher');
  const train = `harness/${truth.engine}-train.mjs`;
  const inputOf = (await contract(root, 'harness/engine-steps.mjs', 'stepInput', train)) || ((ctx) => stepInput380(ctx, flakyMatcher));
  const waitOf = (await contract(root, 'harness/engine-steps.mjs', 'redWaitMin', train)) || ((ctx) => redWaitMin380(ctx, ownVerdict));
  const name = (k) => truth.tests[k];
  const key = (n) => Object.keys(truth.tests).find((k) => truth.tests[k] === n) || n;
  const { cfg, env } = truth.production;
  const state = { stageRetried: false, targetChecked: false, nameCut: 0, targetRed: [], ...truth.production.state };
  const asResult = (kind, group, f, more = {}) => ({ kind, status: f.status, failures: f.failures.map(name), group: group.slice(), ...(f.byName ? { byName: true } : {}), ...more });
  const lanes = truth.lanes.slice();
  const results = [asResult('land', lanes, truth.facts[0])];
  const used = new Set();
  const pathTaken = [];
  let owners; let ties; let wasted = 0; let human = 0; let llm = 0; let decision = null; let decidedAt = null; let frontier = null; let stop = null; let ejected = [];
  for (let n = 0; n < 40 && !decision && !stop; n += 1) {
    const st = nextStep(inputOf({ cfg, env, lanes: lanes.slice(), results, ties, owners, hold: null, state }));
    if (st.step === 'owners') {
      owners = Object.fromEntries(Object.entries(truth.owners).map(([k, v]) => [name(k), v.slice()]));
      const wait = Number(waitOf({ cfg, env, owners, tests: st.tests || [], lanes: lanes.slice() })) || 0;
      if (wait > 0) { clock.advance(wait, 'waiting for a person to decide'); pathTaken.push('wait-for-person'); }
      continue;
    }
    if (st.step === 'ties') {
      if (!truth.ties) { stop = 'UNKNOWN_TIES'; break; }
      ties = { tied: truth.ties.tied.slice(), untied: truth.ties.untied.slice(), ...(truth.ties.suspect ? { suspect: truth.ties.suspect } : {}), ...(truth.ties.rule ? { sp: { rule: truth.ties.rule } } : {}) };
      llm += Number(truth.ties.llmCalls) || 0;
      continue;
    }
    if (!RUNS.has(st.step)) {
      decision = st.step === 'own' || st.step === 'handback' ? 'eject' : st.step === 'wait-target' ? 'wait-for-person' : st.step;
      if (decision === 'eject') ejected = sorted(st.lanes);
      if (decision === 'wait-for-person') human += 1;
      break;
    }
    const f = factFor(truth, st, used);
    if (!f) {
      const owner = st.step === 'owner-alone' && Object.values(owners || {}).some((v) => v.includes((st.group || [])[0]));
      frontier = st.step === 'owner-alone' ? { kind: 'owner-alone', isOwner: owner, byName: st.run === 'name' }
        : st.step === 'known-red' ? { kind: 'land-past', lanes: sorted(st.group), quarantine: Boolean(st.quarantine), tests: sorted((st.known || []).map(key)) }
          : { kind: st.step, lanes: sorted(st.group) };
      if (frontier.kind === 'owner-alone') { clock.advance(truth.durations.laneAloneByNameMin.min, 'the first owner proof by name (per-kind recorded duration)'); decision = owner ? 'owner-proof' : 'unknown-run'; }
      else decision = frontier.kind === 'land-past' && frontier.quarantine ? 'quarantine' : 'unknown-run';
      break;
    }
    used.add(f.id);
    if (!PROOFS.has(st.step)) wasted += 1;
    clock.advance(st.step === 'probe' ? truth.durations.targetAloneByNameMin.min : st.step === 'owner-alone' ? truth.durations.laneAloneByNameMin.min : f.minutes, `${st.step} (${f.id})`);
    pathTaken.push(st.step === 'probe' ? 'target-alone' : st.step);
    if (f.status === 'error') { stop = 'RECORD_ENDS'; break; } // history cut this run short: nothing after it is known
    results.push(asResult(st.step, st.group || [], f, { ...(st.check ? { check: true } : {}), ...(st.suspect ? { suspect: st.suspect } : {}), ...(st.tied ? { tied: st.tied } : {}) }));
    if (st.step === 'retry') state.stageRetried = true;
    if (st.step === 'probe' && st.check) state.targetChecked = true;
  }
  if (!decision && !stop) stop = 'NO_DECISION';
  decidedAt = clock.minutes();
  const actual = { owners: Object.fromEntries(Object.entries(owners || {}).map(([n, v]) => [key(n), sorted(v)])), path: pathTaken, decision, frontier, ejected, bisect: pathTaken.includes('bisect') || frontier?.kind === 'bisect', stop };
  if (decision === 'quarantine') actual.quarantine = await storedQuarantine(root, truth, frontier.tests.map(name), Date.now());
  return { actual, humanCommands: human, wastedRounds: wasted, virtualMinutesFirstRedToDecision: Math.round(decidedAt * 100) / 100, llmCalls: llm };
};

// ---- B5: Play selection per landing merge (SPEC 7.3, T8) ----

const b5Case = async ({ dataDir, root }) => {
  const r = readJson(path.join(dataDir, 'replay.json'));
  const playSelection = await need(root, 'harness/engine-rules.mjs', 'playSelection');
  const all = r.testClasses;
  const cfg = { play: { focus: r.focus } };
  const round = (x) => Math.round(x * 1000) / 1000;
  let sum = 0; let fullRuns = 0; const ownLeftOut = [];
  for (const m of r.merges) {
    const sel = playSelection({ changed: m.files.slice(), cfg }) || {};
    const tokens = String(sel.filter || '').split(/[;|]/).map((t) => t.trim().split('.').pop()).filter(Boolean);
    const picked = sel.mode === 'full' ? all.slice() : sel.mode === 'focus' ? all.filter((c) => tokens.some((t) => c === t || c.includes(t))) : [];
    if (sel.mode === 'full') fullRuns += 1;
    sum += picked.length / all.length;
    // A merge that changes a Play test class must run it: the recorded stand-in for "no missed red of a lane's own diff".
    const own = m.files.map((f) => (/\/PlayMode\/([^/]+)\.cs$/.exec(f) || [])[1]).filter((c) => c && all.includes(c));
    for (const c of own) if (!picked.includes(c)) ownLeftOut.push(`${m.merge.slice(0, 8)}:${c}`);
    for (const o of r.ownedReds.filter((x) => x.merge === m.merge)) if (!picked.includes(o.class)) ownLeftOut.push(`${m.merge.slice(0, 8)}:${o.class}`);
  }
  const mean = round(sum / r.merges.length);
  return { actual: { merges: r.merges.length, meanShareAtMost70: mean <= r.limit.meanSelectedShare, ownTestsLeftOut: sorted([...new Set(ownLeftOut)]) }, humanCommands: 0, llmCalls: 0, meanSelectedShare: mean, fullRuns };
};

// ---- B6: features doctor and land-contract parity (SPEC 7A X6, T10) ----

const b6Case = async ({ dataDir, root }) => {
  const ev = readJson(path.join(dataDir, 'evidence.json'));
  const doctorScan = await need(root, 'harness/features-doctor.mjs', 'doctorScan');
  const hints = await need(root, 'harness/land-contract.mjs', 'contractHints');
  const table = sorted([...new Set((hints({ engine: ev.engine }) || []).map((h) => (typeof h === 'string' ? h : h?.name)).filter(Boolean))]);
  const out = doctorScan({ engine: ev.engine, features: ev.features, scriptReads: Object.keys(ev.landScript.studioEnvRead), contractEcho: ev.contractEcho }) || {};
  const rows = Array.isArray(out.rows) ? out.rows : [];
  const OK = new Set(['IN_EFFECT', 'PARTIAL', 'NOT_IN_EFFECT']);
  const status = (n) => rows.find((x) => x.n === n)?.status || null;
  const reads = new Set(Object.keys(ev.landScript.studioEnvRead));
  const unread = ['STUDIO_DEV_SPEED', 'STUDIO_EDITOR_SERVICE', 'STUDIO_LAND_KNOWN_RED', 'STUDIO_LAND_VERIFIED'].filter((h) => !reads.has(h));
  return {
    actual: {
      rows14: rows.length === 14 && rows.every((x, i) => x.n === i + 1 && OK.has(x.status) && String(x.evidence || '').length > 0),
      decided: Object.fromEntries([1, 5, 7, 9, 10, 11].map((n) => [n, status(n)])),
      tableHoldsUnreadHints: table.length > 0 && unread.every((h) => table.includes(h)),
      everyHintIgnoredWithoutEcho: table.length > 0 && same(sorted(out.ignored || []), table),
    },
    humanCommands: 0, llmCalls: 0,
  };
};

// ---- B7: the pre-land critical path (SPEC 7A X2, X7, T11) ----

const b7Case = async ({ dataDir, root, clock }) => {
  const d = readJson(path.join(dataDir, 'trains.json'));
  const step = await contract(root, 'harness/two-phase.mjs', 'preLandStep', `harness/${d.engine}-train.mjs`);
  if (!step) throw new Error('MISSING_SYMBOL harness/two-phase.mjs#preLandStep');
  const walk = (minutes) => {
    const done = []; const stages = []; let pre = minutes.wait;
    for (let n = 0; n < 12; n += 1) {
      const r = step({ cfg: d.cfg, done: done.slice() }) || {};
      if (!r.stage) return { stages, pre, end: r.step || null };
      const m = r.stage === 'playthrough' ? d.perKind.playthroughMin.min : r.stage === 'own-tests' ? d.perKind.ownTestsMin.min : r.stage === 'rules' ? minutes.rules : r.stage === 'compile' ? minutes.compile : minutes.land;
      pre += m; stages.push(r.stage); done.push({ stage: r.stage, status: 'pass' });
    }
    return { stages, pre, end: 'NO_END' };
  };
  const rows = d.trains.map((t) => { const w = walk(t.minutes); const rec = t.minutes.rules + t.minutes.compile + t.minutes.wait + t.minutes.land; return { full: t.minutes.land > 50, cut: rec - w.pre, first: w.stages[0] || null, end: w.end }; });
  const full = rows.filter((x) => x.full);
  const first = step({ cfg: d.cfg, done: [] }) || {};
  const red = step({ cfg: d.cfg, lanes: d.brokenLane.lanes.slice(), done: [{ stage: 'playthrough', status: 'red', redLanes: d.brokenLane.red.slice() }] }) || {};
  if (first.stage === 'playthrough') clock.advance(d.perKind.playthroughMin.min, 'the pre-land playthrough (configured budget)');
  return {
    actual: {
      fullPlayTrains: full.length, cutAtLeast30OnFullPlay: full.length > 0 && full.every((x) => x.cut >= 30), shortTrainNotSlower: rows.filter((x) => !x.full).every((x) => x.cut >= 0),
      everyGateEndsInLand: rows.every((x) => x.end === 'land'), firstStage: first.stage || null,
      brokenLane: { step: red.step || null, lanes: sorted(red.lanes), byName: Boolean(red.byName) },
    },
    humanCommands: 0, llmCalls: 0, virtualMinutesFirstRedToDecision: clock.minutes(), minCutOnFullPlay: full.length ? Math.round(Math.min(...full.map((x) => x.cut)) * 10) / 10 : null,
  };
};

// ---- B8: cartridge soundness (SPEC 7A X3, T12) ----

const b8Case = async ({ dataDir, root }) => {
  const f = readJson(path.join(dataDir, 'fixture.json'));
  const sampleOf = await need(root, 'harness/play-cartridge.mjs', 'sampleOf');
  const trainVerdict = await need(root, 'harness/play-cartridge.mjs', 'trainVerdict');
  const pick = () => sorted(sampleOf({ certified: f.certified.slice(), seed: f.seed, rate: f.rate }) || []);
  const sample = pick();
  const stable = same(sample, pick()) && sample.every((n) => f.certified.includes(n));
  const rerun = (bad) => Object.fromEntries(sample.map((n) => [n, n === bad ? 'fail' : 'pass']));
  const unsound = sample.length ? trainVerdict({ certified: f.certified.slice(), sample, rerun: rerun(sample[0]) }) || {} : {};
  const sound = trainVerdict({ certified: f.certified.slice(), sample, rerun: rerun(null) }) || {};
  return {
    actual: {
      sampleSize: sample.length, sampleStable: stable,
      unsound: { verdict: unsound.verdict || null, invalidate: Boolean(unsound.invalidate), skipped: (unsound.skip || []).length },
      sound: { verdict: sound.verdict || null, invalidate: Boolean(sound.invalidate), skipped: (sound.skip || []).length },
    },
    humanCommands: 0, llmCalls: 0,
  };
};

/** Case id -> replay function. A case with no function here fails closed (NO_ADAPTER). */
export const cases = { B1: redCase, B2: redCase, B3: redCase, B4a: b4('B4a'), B4b: b4('B4b'), B4c: b4('B4c'), B5: b5Case, B6: b6Case, B7: b7Case, B8: b8Case };
