/**
 * qa/selftest-qw-wired-m6.mjs: the spend and truthful-telemetry modules are called by their real entry points (unit
 * qw-wired-m6). In a studio copy with its own events file: `task add --tier` keeps the tier (QW-U1217nw); one daemon
 * housekeeping pass drains the stats spool and says a failed tick (QW-U1217aw); a person's `train cancel` writes one
 * train_cancelled and a red the rules runner ends after it is recorded as cancelled (QW-U1217ew); a rules part that ended
 * red before another part timed out stops the batch with rules_red_verdict, and a red only on quarantined tests is flaky
 * (QW-N8w); the Line Producer removes an OFF whose task is done (QW-item18w); Studio Status shows the ladder (QW-N6w).
 * Stand-in programs are node files. Needs git.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

const J = (x) => JSON.stringify(x);

export async function selftest({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const T = path.join(tmpRoot, `qwm6-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const st = studio({ dir, T, g, ident });
  await u1217n({ st, guard });
  await u1217a({ st, guard });
  await u1217e({ st, guard, T });
  await n8({ st, guard, T, g });
  await item18({ st, guard, T, g });
  await n6({ st, guard });
}

/** The studio copy: harness, its own git, an events file, probes run as node files in it. */
function studio({ dir, T, g, ident }) {
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const S = path.join(T, 'studio');
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) {
    fs.rmSync(path.join(S, x), { recursive: true, force: true });
  }
  fs.mkdirSync(path.join(S, '.studio', 'locks'), { recursive: true });
  const setGame = (j) => write(S, 'studio/game.json', `${JSON.stringify(j, null, 2)}\n`);
  setGame({ engines: {} });
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-qwm6.jsonl');
  const env = {
    ...clean, ...ident, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, STUDIO_MACHINE_SCAN: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_WATCHDOG: 'off',
    STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_DISK_MIN_FREE_GB: '0', STUDIO_OWNER_KEY: path.join(T, 'no-key.pem'),
    CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const u = fileUrlOf(S);
  let n = 0;
  const probe = (code, extra = {}, timeout = 180000) => {
    const f = path.join(S, `.probe-qwm6-${++n}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...env, ...extra }, encoding: 'utf8', timeout });
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return { ...JSON.parse(l), _err: String(r.stderr || '').slice(-1500) }; } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const cli = (args, extra = {}) => spawnSync(process.execPath, [path.join(S, 'harness', 'task.mjs'), ...args],
    { windowsHide: true, cwd: S, env: { ...env, ...extra }, encoding: 'utf8', timeout: 120000 });
  const events = () => { try { return fs.readFileSync(evFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const sig = (name) => events().filter((e) => e.type === `signal.${name}`);
  return { S, env, u, probe, cli, events, sig, setGame, evFile };
}

/** U-1217n: the tier on the board, and the pool start's tier signal. */
async function u1217n({ st, guard }) {
  const { cli, events, probe, u } = st;
  const a = cli(['add', 'Docs: a small note for qwm6', '--type', 'docs', '--tier', 'small', '--role', 'builder']);
  const b = cli(['add', 'Change: a sized change for qwm6', '--size', '4', '--role', 'builder']);
  const bad = cli(['add', 'Change: a bad tier for qwm6', '--tier', 'huge', '--role', 'builder']);
  const added = events().filter((e) => e.type === 'task.added');
  const ma = added.find((e) => /small note for qwm6/.test(e.msg || e.meta?.title || ''))?.meta || added[0]?.meta || {};
  const mb = added.find((e) => /sized change for qwm6/.test(e.msg || e.meta?.title || ''))?.meta || added[1]?.meta || {};
  const tiers = probe(`import { taskTierOf } from ${u('harness/task-tier.mjs')};
console.log(JSON.stringify({ a: taskTierOf({ meta: ${J(ma)}, type: 'docs' }), b: taskTierOf({ meta: ${J(mb)}, type: 'change' }) }));`);
  const help = cli(['help']);
  await guard('QW-U1217nw: task add --tier small keeps taskTier small on task.added; a task added without it gets a derived tier (size 4: hard)', () => [
    a.status === 0 && ma.taskTier === 'small' && tiers.a?.tier === 'small' && tiers.a?.source === 'flag'
      && !mb.taskTier && tiers.b?.tier === 'hard' && tiers.b?.source === 'derived',
    J({ a: out(a).slice(-400), ma, mb, tiers })]);
  await guard('QW-U1217nw: task add --tier huge is refused with the three tiers named, and nothing is added', () => [
    bad.status !== 0 && /--tier must be small, normal, hard/.test(out(bad))
      && !events().some((e) => e.type === 'task.added' && /bad tier for qwm6/.test(e.msg || e.meta?.title || '')), out(bad).slice(-400)]);
  await guard('QW-U1217nw: the task usage names --tier small|normal|hard', () => [/--tier small\|normal\|hard/.test(out(help))
    || /--tier small\|normal\|hard/.test(fs.readFileSync(path.join(st.S, 'harness', 'task-extra.mjs'), 'utf8')), out(help).slice(-300)]);
  const pool = probe(`import { notePoolStart } from ${u('harness/truth-qw.mjs')};
import { poolRoute } from ${u('harness/line-producer.mjs')};
const said = [];
const signal = (name, meta) => { said.push({ name, meta }); return { name }; };
const tp = { tier: 'small', attempt: 1, model: 'claude-sonnet-x', reason: 'tier_small', pool: 'claude-sonnet' };
const route = poolRoute({ id: 'T-1', size: 'small' }, { pools: { pickPool: () => ({ size: 'small', model: 'claude-sonnet-x', tool: 'claude', pool: 'claude-sonnet', why: 'w', tierPick: tp }) } });
const evs = [{ type: 'task.added', task: 'T-1', meta: { taskTier: 'small' } }];
await notePoolStart('T-1', { ...route }, { events: evs, signal });
await notePoolStart('T-1', { ...route, model: 'claude-opus-y' }, { events: evs, signal });
console.log(JSON.stringify({ route, said }));`);
  await guard('QW-U1217nw: the Line Producer route carries tierPick, and a pool start on the tier\'s model says tier_model_picked once (flag); a changed model says nothing', () => [
    pool.route?.tierPick?.model === 'claude-sonnet-x' && pool.said?.length === 1 && pool.said[0].name === 'tier_model_picked'
      && pool.said[0].meta.tierSource === 'flag' && pool.said[0].meta.task === 'T-1', J(pool)]);
}

/** U-1217a: one housekeeping pass over spool lines writes rows; a failing tick is on the pass's why. */
async function u1217a({ st, guard }) {
  const { S, probe, u, sig } = st;
  const sd = path.join(S, '.studio', 'stats');
  fs.mkdirSync(sd, { recursive: true });
  const rows = [1, 2, 3].map((i) => J({ ts: `2026-12-17T0${i}:00:00.000Z`, train_id: `20261217-0${i}0000-1`, stage: 'rules x', tests_n: 1,
    first_test: `A.T${i}`, fail_category: 'lane_own', why: 'w' }));
  fs.writeFileSync(path.join(sd, 'spool-reds.jsonl'), `${rows.join('\n')}\n`);
  const PASS = `import { housekeepingPasses } from ${u('harness/supervisor-extra.mjs')};
const why = []; await housekeepingPasses({ deps: { lanesInline: true } }, Date.parse('2026-12-17T10:00:00.000Z'), why);
console.log(JSON.stringify({ why }));`;
  const p1 = probe(PASS);
  const s1 = sig('stats_tick_rows');
  await guard('QW-U1217aw: one daemon housekeeping pass drains the spool lines into rows and writes stats_tick_rows (rows > 0)', () => [
    s1.length >= 1 && Object.values(s1.at(-1).meta?.rows || {}).reduce((a, b) => a + Number(b || 0), 0) >= 3
      && !(p1.why || []).some((w) => /stats tick failed/.test(w)), J({ p1, s1: s1.map((e) => e.meta) })]);
  // A broken stats state: the store's folder is a file. The tick fails, the pass says it and goes on.
  fs.rmSync(sd, { recursive: true, force: true });
  fs.writeFileSync(path.join(S, '.studio', 'stats.db'), 'x');
  fs.mkdirSync(path.join(S, '.studio', 'stats.db-wal'), { recursive: true });
  fs.writeFileSync(sd, 'not a folder');
  const p2 = probe(PASS);
  fs.rmSync(sd, { force: true }); fs.rmSync(path.join(S, '.studio', 'stats.db'), { force: true });
  fs.rmSync(path.join(S, '.studio', 'stats.db-wal'), { recursive: true, force: true });
  await guard('QW-U1217aw: a failing stats tick is said on the pass\'s why ("the stats tick failed") and the pass ends normally', () => [
    Array.isArray(p2.why) && p2.why.some((w) => /the stats tick failed/.test(w)), J(p2)]);
}

/** U-1217e: a real cancel writes train_cancelled once; the rules runner's red after it is recorded as cancelled. */
async function u1217e({ st, guard, T }) {
  const { S, probe, u, sig } = st;
  const lockF = path.join(S, '.studio', 'locks', 'unity-train.lock');
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { windowsHide: true, stdio: 'ignore' });
  let c;
  try {
    c = probe(`import fs from 'node:fs';
import { cancelEngineTrain } from ${u('harness/engine-train-control.mjs')};
import { spawnedIdentity } from ${u('harness/proc-identity.mjs')};
const pid = ${sleeper.pid};
let id = null; for (let i = 0; i < 50 && !(id = spawnedIdentity(pid)); i += 1) await new Promise((r) => setTimeout(r, 100));
fs.writeFileSync(${J(lockF)}, JSON.stringify({ id: '20261217-090000-77', pid, identity: id, at: Date.now(), lanes: [], stage: 'rules' }));
const kill = async () => { try { process.kill(pid); } catch {} return { killed: [pid], survivors: [] }; };
const r1 = await cancelEngineTrain(process.cwd(), { engine: 'unity', by: 'overseer', why: 'qwm6', waitMs: 5000, kill });
const r2 = await cancelEngineTrain(process.cwd(), { engine: 'unity', by: 'overseer', why: 'qwm6', waitMs: 500, kill });
console.log(JSON.stringify({ r1: { ok: r1.ok, m: String(r1.message).slice(0, 300) }, r2: { ok: r2.ok } }));`);
  } finally { try { sleeper.kill(); } catch (e) { report0(e); } }
  const tc = sig('train_cancelled');
  await guard('QW-U1217ew: a person\'s train cancel writes train_cancelled exactly once { engine, train, by, why, stage }; a second cancel finds no train and writes none', () => [
    c.r1?.ok === true && c.r2?.ok === false && tc.length === 1 && tc[0].meta.train === '20261217-090000-77' && tc[0].meta.by === 'overseer'
      && tc[0].meta.stage === 'rules', J({ c, tc: tc.map((e) => e.meta) })]);
  // The rules runner (harness/rules-parts.mjs, a child process of the train): a part whose log is a test-host crash ends
  // after the cancel (the wrapper did not see it). Its reds row is the cancel's, not infra_testhost.
  const stub = path.join(T, 'crash-stub.mjs');
  fs.writeFileSync(stub, "console.log('Starting test execution, please wait...'); console.log('Test host process crashed'); process.exit(1);\n");
  const sd = path.join(S, '.studio', 'stats');
  fs.rmSync(path.join(sd, 'spool-reds.jsonl'), { force: true });
  const job = (train) => ({ parts: [{ filter: 'Category=Fees', command: `"${fwd(process.execPath)}" "${fwd(stub)}"` }], root: S, engine: 'unity', train,
    cwd: T, env: { ...st.env, STUDIO_TRAIN_CANCEL: '' }, timeoutMs: 60000, infra: [], max: 1, gb: 0.01, floorGb: 0, freeGb: 64 });
  const runParts = (train) => spawnSync(process.execPath, [path.join(S, 'harness', 'rules-parts.mjs')], { input: J(job(train)), windowsHide: true,
    cwd: S, env: st.env, encoding: 'utf8', timeout: 120000 });
  const rp1 = runParts('20261217-090000-77-whole');
  const rp2 = runParts('20261217-095959-88-whole');
  const reds = (() => { try { return fs.readFileSync(path.join(sd, 'spool-reds.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } })();
  const mine = reds.find((r) => r.train_id === '20261217-090000-77-whole');
  const other = reds.find((r) => r.train_id === '20261217-095959-88-whole');
  await guard('QW-U1217ew: the rules runner\'s red of the cancelled train reaches the classifier as cancelled: its reds row is no infra_* and says the cancel; another train\'s same crash stays infra_testhost', () => [
    mine && mine.fail_category !== 'infra_testhost' && !/^infra_/.test(String(mine.fail_category)) && /was cancelled by a person/.test(mine.why)
      && other?.fail_category === 'infra_testhost', J({ reds, rp1: out(rp1).slice(-600), rp2: out(rp2).slice(-300) })]);
}
function report0(e) { console.error(`[qwm6] ${e.message}`); }

/** N8: the rules gate in a stand-in engine repo, parts run in parallel by the real part runner. */
async function n8({ st, guard, T, g }) {
  const { S, probe, u, sig, setGame } = st;
  const stub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import path from 'node:path';
const filter = process.argv[2] || 'ALL';
const systems = fs.readdirSync(path.join(process.cwd(), 'Sim'));
const pick = filter === 'ALL' ? systems : systems.filter((s) => filter.split('|').some((f) => f.trim() === 'Category=' + s));
let failed = 0; let slow = false;
for (const s of pick) {
  const src = fs.readFileSync(path.join(process.cwd(), 'Sim', s, s + '.cs'), 'utf8');
  if (src.includes('SLOW')) slow = true;
  if (src.includes('BAD')) { failed += 1; console.log('  Failed ' + s + 'Tests.Charge [3 ms]'); console.log('  Error Message:'); console.log('   expected 3, got 4'); }
  else console.log('  Passed ' + s + 'Tests.Charge [1 ms]');
}
if (slow) setTimeout(() => process.exit(failed ? 1 : 0), 30000); else process.exit(failed ? 1 : 0);
`);
  const R = path.join(T, 'n8repo');
  fs.mkdirSync(R, { recursive: true });
  g(R, 'init', '-q', '-b', 'port/main');
  for (const s of ['Bank', 'Fees', 'Move']) write(R, `Sim/${s}/${s}.cs`, `class ${s} { }\n`);
  g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
  const heads = {};
  for (const [br, f, t] of [['feat/a', 'Sim/Fees/Fees.cs', 'class Fees { BAD }\n'], ['feat/b', 'Sim/Bank/Bank.cs', 'class Bank { SLOW }\n']]) {
    g(R, 'checkout', '-q', '-B', br, 'port/main'); write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', br);
    heads[br] = g(R, 'rev-parse', br).stdout.trim();
  }
  g(R, 'checkout', '-q', 'port/main');
  const node = fwd(process.execPath);
  const rules = (extra = {}) => ({ test: `"${node}" "${fwd(stub)}" ALL`, timeoutMin: 0.08, focus: { test: `"${node}" "${fwd(stub)}" "{filter}"`,
    map: [{ match: '^Sim/(\\w+)/', filter: 'Category=$1' }], split: true, splitMax: 3, splitGb: 0.01, fullEveryHours: 24 }, ...extra });
  const GATE = (lanes, tag) => `import { rulesConfig, rulesGate } from ${u('harness/engine-rules.mjs')};
import { chainOnTarget } from ${u('harness/unity-train.mjs')};
const cfg = rulesConfig('unity', { root: process.cwd() }); const repo = ${J(R)}; const logs = [];
const lanes = ${J(lanes)};
const r = rulesGate({ engine: 'unity', repo, tip: ${J(g(R, 'rev-parse', 'port/main').stdout.trim())}, lanes, cfg, from: [repo], root: process.cwd(), id: '20261217-080051-1-${tag}', owe: true,
  log: (m) => logs.push(String(m)), chain: (t, ls) => chainOnTarget(repo, t, ls, 'qwm6${tag}', 'unity') });
console.log(JSON.stringify({ kept: r.kept.map((l) => l.task), dropped: r.dropped.map((d) => d.lane.task), skipped: Boolean(r.skipped), why: r.why, logs }));`;
  const lane = (b) => ({ task: b.slice(5), branch: b, head: heads[b] });
  setGame({ engines: { unity: { land: 'node -e "process.exit(0)"', target: 'port/main', cwd: fwd(R), timeoutMin: 5, batchMax: 3, rules: rules() } } });
  const before = sig('rules_red_verdict').length;
  const r1 = probe(GATE([lane('feat/a'), lane('feat/b')], 'n8a'), {}, 300000);
  const v1 = sig('rules_red_verdict').slice(before);
  await guard('QW-N8w: a part that ended red with named tests before another part timed out is judged: rules_red_verdict stop with its test names, and the culprit lane is handed back (fails before: "timed out on the batch ... judges no lane", nothing handed back)', () => [
    v1.length >= 1 && v1[0].meta.verdict === 'stop' && (v1[0].meta.failingTests || []).includes('FeesTests.Charge') && /Fees/.test(v1[0].meta.part)
      && (r1.dropped || []).includes('a') && !/judges no lane/.test(String(r1.why || ''))
      && (r1.logs || []).some((l) => /ended red with named failing tests before that/.test(l)) && (r1.logs || []).some((l) => /verdict stop/.test(l)),
    J({ r1: { ...r1, logs: (r1.logs || []).slice(-25), _err: undefined }, raw: r1._raw, v1: v1.map((e) => e.meta) })]);
  // A red only on a quarantined test, with quarantineTrustNames: the check lets it pass, and the verdict says flaky.
  setGame({ engines: { unity: { land: 'node -e "process.exit(0)"', target: 'port/main', cwd: fwd(R), timeoutMin: 5, batchMax: 3, rules: rules(),
    quarantineTrustNames: true, quarantine: [{ test: 'FeesTests.Charge', at: new Date().toISOString(), by: 'overseer', why: 'flaky' }] } } });
  const mid = sig('rules_red_verdict').length;
  const r2 = probe(GATE([lane('feat/a')], 'n8b'), {}, 300000);
  const v2 = sig('rules_red_verdict').slice(mid);
  await guard('QW-N8w: a red whose failing tests are all on the flaky list (the engine\'s quarantine, trusted) is verdict flaky and the lane is kept', () => [
    v2.length >= 1 && v2[0].meta.verdict === 'flaky' && (r2.kept || []).includes('a') && !(r2.dropped || []).length,
    J({ r2: { ...r2, logs: (r2.logs || []).slice(-8), _err: undefined }, raw: r2._raw, v2: v2.map((e) => e.meta) })]);
  setGame({ engines: {} });
}

/** Item 18: an OFF set with --until-task is removed by the Line Producer pass once the task is done. */
async function item18({ st, guard, T, g }) {
  const { S, probe, u, cli, sig, setGame, events } = st;
  const R = path.join(T, 'i18repo');
  fs.mkdirSync(R, { recursive: true });
  g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'b\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
  setGame({ engines: { unity: { land: 'node -e "process.exit(0)"', target: 'port/main', cwd: fwd(R), timeoutMin: 5, rules: false } } });
  const off = cli(['train', 'auto', 'off', '--engine', 'unity', '--by', 'overseer', '--why', 'waiting for a fix', '--until-task', 'T-9061', '--keep']);
  const af = path.join(S, '.studio', 'train', 'unity-auto.json');
  const rec = (() => { try { return JSON.parse(fs.readFileSync(af, 'utf8')); } catch { return null; } })();
  const PASS = `const lp = await import(${u('harness/line-producer.mjs')});
await lp.enginePass({ now: Date.now(), deps: { root: process.cwd(), rigBudget: async () => ({ running: [], freeGb: 64 }), machine: { cpu: { busy: 0.05 } }, webTrain: false, sessions: async () => [], startTrain: async () => ({ pid: 1 }) } });
console.log(JSON.stringify({ ok: true }));`;
  write(S, 'studio/DONE.md', `${fs.existsSync(path.join(S, 'studio', 'DONE.md')) ? fs.readFileSync(path.join(S, 'studio', 'DONE.md'), 'utf8') : ''}\n- [ ] **T-9061** a fix\n`);
  const p1 = probe(PASS);
  const stillOff = fs.existsSync(af);
  write(S, 'studio/DONE.md', fs.readFileSync(path.join(S, 'studio', 'DONE.md'), 'utf8').replace('- [ ] **T-9061**', '- [x] **T-9061**'));
  const p2 = probe(PASS);
  const ex = sig('auto_start_expired');
  const on = events().filter((e) => e.type === 'task.train.unity.auto_on' && e.meta?.expired);
  await guard('QW-item18w: train auto off --until-task T-9061 --keep records untilTask and keep; the Line Producer pass keeps it while T-9061 is open', () => [
    off.status === 0 && rec?.untilTask === 'T-9061' && rec?.keep === true && stillOff && p1.ok, J({ off: out(off).slice(-300), rec, p1 })]);
  await guard('QW-item18w: once T-9061 is done the Line Producer pass removes the OFF and writes auto_start_expired (task_done) and one auto_on', () => [
    !fs.existsSync(af) && ex.length === 1 && ex[0].meta.reason === 'task_done' && on.length === 1 && p2.ok, J({ p2, ex: ex.map((e) => e.meta), on: on.length })]);
  setGame({ engines: {} });
}

/** N6: after a ladder step, Studio Status carries the ladder line. */
async function n6({ st, guard }) {
  const { probe, u, setGame } = st;
  setGame({ engines: { unity: { land: 'node -e "process.exit(0)"', target: 'port/main', twoPhase: { on: true, maxUnverified: 8 } } } });
  const r = probe(`import { ladderStep } from ${u('harness/post-land-ladder.mjs')};
import { commFacts, statusText } from ${u('harness/communicator.mjs')};
const deps = { engines: [{ engine: 'unity', label: 'Unity', running: false, batch: 0, queued: 0, tasks: [] }], events: [], needs: [], machine: null };
const before = statusText(await commFacts({ root: process.cwd(), deps }));
const s = ladderStep({ root: process.cwd(), engine: 'unity', verdict: 'green', check: 'c1', deps: { signal: () => null } });
const after = statusText(await commFacts({ root: process.cwd(), deps }));
console.log(JSON.stringify({ s, before, after }));`);
  await guard('QW-N6w: Studio Status has no ladder line at the start and "Post-land ladder (unity): 10 landing(s) before a check" after one green step', () => [
    r.s?.ok && !/Post-land ladder/.test(r.before || '') && /Post-land ladder \(unity\): 10 landing\(s\) before a check/.test(r.after || ''),
    J({ s: r.s, after: String(r.after || '').slice(-900), raw: r._raw, err: r._err })]);
  setGame({ engines: {} });
}
