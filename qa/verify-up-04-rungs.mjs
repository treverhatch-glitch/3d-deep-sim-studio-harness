#!/usr/bin/env node
/**
 * qa/verify-up-04-rungs.mjs — data-driven routing is off unless a policy that counts turns it on, and what a task costs by
 * the rung (model and effort) it started on. It runs the real functions on real logbooks (SQLite and JSONL), the real event
 * ingest, and in a copy of this harness the real `autonomy routing` command and a real session start.
 * Run: node qa/verify-up-04-rungs.mjs (exit 0 only when every check passes).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as MS from '../harness/model-score.mjs';
import { launchRoute } from '../harness/routing.mjs';
import { breakerVerdict } from '../harness/spend-breaker.mjs';
import { DEFAULT_MODELS } from '../harness/model-pools.mjs';
import { openStats } from '../harness/stats/store.mjs';
import { loadSqlite } from '../harness/stats/sqlite.mjs';
import { ingest } from '../harness/stats/ingest.mjs';
import { ddl } from '../harness/stats/schema.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'up-04-'));
const SONNET = 'claude-sonnet-5-6';
const OPUS = 'claude-opus-5-6';
const NOW = Date.now();
const iso = (hAgo) => new Date(NOW - hAgo * 3600000).toISOString();
const J = JSON.stringify;
let pass = 0;
let total = 0;
let skipped = 0;
async function check(id, what, fn) {
  total += 1;
  let ok = false;
  let detail = '';
  try { [ok, detail] = await fn(); } catch (err) { detail = err.stack; }
  if (ok) pass += 1;
  console.log(ok ? `PASS ${id}: ${what}` : `FAIL ${id}: ${what} -> ${typeof detail === 'string' ? detail : J(detail)}`);
}
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=Owner', '-c', 'user.email=o@x.invalid', ...a],
  { cwd, encoding: 'utf8', windowsHide: true, timeout: 60000 });

/** `n` tasks that started on (model, effort, rung) and landed: rows for the logbook. */
let seq = 0;
function tasks(n, { model = SONNET, effort = 'medium', rung = 'T2', cost = 1, hours = 4, tier = 'normal', engine = 'unity' } = {}) {
  const out = { lanes: [], reds: [], sessions: [] };
  for (let i = 0; i < n; i += 1) {
    const task = `T-${seq += 1}`;
    const at = 30 + i;
    out.sessions.push({ ts: iso(at), started_at: iso(at), ended_at: iso(at - 1), role: 'builder', task, model, effort, rung,
      cost_usd: cost, total_tokens: 1000 });
    out.lanes.push({ ts: iso(at - hours), task, train_id: `tr-${task}`, outcome: 'landed', task_tier: tier, engine });
  }
  return out;
}
const merge = (...f) => ({ lanes: f.flatMap((x) => x.lanes), reds: f.flatMap((x) => x.reds), sessions: f.flatMap((x) => x.sessions) });
const rungs = (rows, o = {}) => MS.byStartRung({ ...rows, now: NOW, ...o });
const rowOf = (r, rung, bucket = 'normal|unity') => r.rows.find((x) => x.rung === rung && x.bucket === bucket);
async function fill(root, rows, backend) {
  const st = await openStats(root, { backend });
  st.putMany('sessions', rows.sessions);
  st.putMany('lane_results', rows.lanes);
  st.putMany('reds', rows.reds);
  st.close();
}

// ---- D5: off unless a policy that counts says true ----
await check('d5-on', 'data-driven routing is on only for an explicit true in a policy that counts', () => {
  const p = (dataDriven, counts = true) => ({ counts, doc: { routing: { dataDriven } } });
  const off = [undefined, null, {}, { counts: false, doc: null }, { counts: true, doc: {} }, { counts: true, doc: { routing: {} } },
    p(false), p('true'), p(1), p(null), p(true, false)].map(MS.dataDrivenOn);
  return [off.every((x) => x === false) && MS.dataDrivenOn(p(true)) === true, off];
});
const CHEAPER = 'claude-sonnet-5-5';
const events = [{ type: 'task.added', task: 'T-new', ts: iso(1), meta: { size: 3 } }];
const deps = { game: {}, pools: DEFAULT_MODELS.pools, routeRoles: ['builder'], lineStatus: null, signal: () => null };
/** A studio with its own logbook (CHEAPER proven, at a tenth of the cost) and, when given, a policy. */
async function studio(name, { policy = null, commit = true } = {}) {
  const root = path.join(TMP, name);
  put(path.join(root, 'package.json'), '{"version":"0.0.0"}');
  put(path.join(root, '.gitignore'), '.studio/\n');
  if (policy) put(path.join(root, 'studio', 'policy.json'), J(policy));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '.gitignore', 'package.json', ...(policy && commit ? ['studio/policy.json'] : []));
  git(root, 'commit', '-q', '-m', 'studio');
  await fill(root, merge(tasks(10, { model: CHEAPER, cost: 0.1 }), tasks(10, { model: DEFAULT_MODELS.pools['claude-sonnet'].model, cost: 1 })));
  return root;
}
const launch = (root, type = 'change') => launchRoute({ id: 'T-new', type, track: 'engine:unity', role: 'builder', tool: 'claude' }, { events, root, deps });
const LISTED = { models: [CHEAPER], cheapFirst: ['docs'], tiers: { cheap: SONNET } };
await check('d5-route', 'with no policy file, or one without the key, or one nobody committed, the route is the tier\'s and names no data', async () => {
  const want = DEFAULT_MODELS.pools['claude-sonnet'].model;
  const got = [launch(await studio('none')), launch(await studio('no-key', { policy: { routing: LISTED } })),
    launch(await studio('uncommitted', { policy: { routing: { ...LISTED, dataDriven: true } }, commit: false }))];
  const cheap = launch(path.join(TMP, 'no-key'), 'docs');
  return [got.every((r) => r?.arm === 'tier' && r.model === want && !r.dataDriven) && cheap?.arm === 'cheap-first' && cheap.model === SONNET
    && !cheap.dataDriven, [...got, cheap]];
});
await check('d5-explicit', 'an owner\'s committed true still moves the same route to the proven cheaper model', async () => {
  const r = launch(await studio('on', { policy: { routing: { ...LISTED, dataDriven: true } } }));
  return [r?.model === CHEAPER && r.dataDriven?.model === CHEAPER, r];
});

/** The spend breaker at 85% of its hourly cap, on the studio's own policy and logbook scores; only the spend is a stand-in. */
const softCap = (root) => breakerVerdict({ root, now: NOW, task: { id: 'T-r', priority: 'P1', role: 'builder', task_tier: 'normal', engine: 'unity' },
  deps: { game: { budget: { hourlyUsdCap: 10 } }, usage: [], events: [], emit: () => {}, notice: () => {}, readState: () => ({}), writeState: () => {},
    store: { rows: () => [{ ts: iso(0.1), ended_at: iso(0.05), cost_usd: 8.5, total_tokens: 100 }] } } });
await check('d5-soft-cap', 'under the soft cap a routine start takes the policy\'s cheapest tier and says data-driven is off; only a committed true uses the scores', () => {
  const [none, noKey, uncommitted, on] = ['none', 'no-key', 'uncommitted', 'on'].map((n) => softCap(path.join(TMP, n)));
  return [[none, noKey, uncommitted, on].every((r) => r.action === 'downgrade_cheapest' && !r.deny) && noKey.model === SONNET
    && [none, noKey, uncommitted].every((r) => /data-driven routing is off/.test(r.modelWhy)) && none.model === null && uncommitted.model === null
    && on.model === CHEAPER && /cheapest proven/.test(on.modelWhy), { none, noKey, uncommitted, on }];
});

// ---- the effort and rung columns ----
const START = { type: 'agent.session.start', agent: 'b-1', task: 'T-a', model: SONNET, ts: iso(9), meta: { role: 'builder', tool: 'claude' } };
const sqlite = await loadSqlite();
/** A logbook as it was before the two columns: its sessions table lacks them and holds one row. */
function oldBook(root, backend) {
  const dir = path.join(root, '.studio');
  const row = { ts: iso(50), agent: 'old', task: 'T-old', model: SONNET, started_at: iso(50), cost_usd: 1 };
  if (backend === 'jsonl') return put(path.join(dir, 'stats', 'sessions.jsonl'), `${J({ id: 1, ...row })}\n`);
  fs.mkdirSync(dir, { recursive: true });
  const db = new sqlite.DatabaseSync(path.join(dir, 'stats.db'));
  for (const s of ddl()) db.exec(s.replace(', "effort" TEXT, "rung" TEXT', ''));
  const cols = db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name);
  if (cols.includes('rung')) throw new Error('the old file already has the column');
  db.prepare(`INSERT INTO sessions (${Object.keys(row).join(', ')}) VALUES (?, ?, ?, ?, ?, ?)`).run(...Object.values(row));
  return db.close();
}
for (const backend of ['sqlite', 'jsonl']) {
  if (backend === 'sqlite' && !sqlite) { skipped += 1; console.log('SKIP columns-sqlite: this Node has no node:sqlite'); continue; }
  await check(`columns-${backend}`, `an old ${backend} logbook opens, keeps its row and stores the effort and rung of a new start`, async () => {
    const root = path.join(TMP, `old-${backend}`);
    oldBook(root, backend);
    const log = [{ ...START, meta: { ...START.meta, effort: 'medium', tier: 'T2' } },
      { type: 'agent.session.end', agent: 'b-1', task: 'T-a', model: SONNET, ts: iso(8), tokensIn: 5, tokensOut: 5, meta: { code: 0, costUsd: 0.5 } },
      { ...START, agent: 'b-2', task: 'T-b', meta: { ...START.meta, effort: 'high', tier: 'T9' } }, { ...START, agent: 'b-3', task: 'T-c' }];
    put(path.join(root, '.studio', 'events.jsonl'), log.map((e) => `${J(e)}\n`).join(''));
    await ingest(root, { now: NOW, backend, env: {} });
    const st = await openStats(root, { backend });
    const got = st.rows('sessions', { order: 'id' }).map((r) => [r.task, r.effort ?? null, r.rung ?? null, r.cost_usd]);
    st.close();
    return [J(got) === J([['T-old', null, null, 1], ['T-a', 'medium', 'T2', 0.5], ['T-b', 'high', null, null], ['T-c', null, null, null]]), got];
  });
}

// ---- the arithmetic ----
await check('chain', 'a task that fails at T2 and lands at T3 puts both sessions\' cost, tokens and hours under T2 (from the event log)', async () => {
  const root = path.join(TMP, 'chain');
  const ev = (type, h, o = {}) => ({ ts: iso(h), type, ...o });
  const run = (agent, model, effort, tier, h, costUsd, role = 'builder') => [
    ev('agent.session.start', h, { agent, task: 'T-7', model, meta: { role, effort, tier } }),
    ev('agent.session.end', h - 1, { agent, task: 'T-7', model, tokensIn: 900, tokensOut: 100, meta: { role, code: 0, costUsd } })];
  const log = [ev('task.added', 40, { task: 'T-7', meta: { size: 3 } }), ...run('b-1', SONNET, 'medium', 'T2', 20, 1),
    ev('task.train.unity.dropped', 18, { task: 'T-7', meta: { train: 'tr-1', cause: 'lane_own', failCategory: 'lane_own' } }),
    ...run('b-2', OPUS, 'low', 'T3', 16, 2), ev('task.train.unity.landed', 10, { meta: { train: 'tr-2', lanes: ['T-7'] } }),
    ...run('b-3', OPUS, 'high', 'T4', 8, 50)];
  put(path.join(root, '.studio', 'events.jsonl'), log.map((e) => `${J(e)}\n`).join(''));
  await ingest(root, { now: NOW, env: {} });
  const r = MS.readRungs(root, { now: NOW });
  const t2 = rowOf(r, 'T2');
  return [r.rows.length === 1 && t2.n === 1 && t2.landed === 1 && t2.firstTry === 0 && t2.cost === 3 && t2.tokens === 2000 && t2.sessions === 2
    && t2.redRounds === 1 && t2.hoursPerLanded === 10 && t2.models.join() === SONNET, r];
});
const oneDrop = (cat, land = true) => {
  const f = tasks(1);
  const [task, at] = [f.lanes[0].task, 27.5];
  f.lanes.push({ ...f.lanes[0], ts: iso(at), train_id: 'tr-x', outcome: 'dropped' });
  f.reds.push({ ts: iso(at), task, train_id: 'tr-x', fail_category: cat });
  if (!land) f.lanes.shift();
  return f;
};
await check('own-reds', 'an infra red is neutral (still a first try; a task it alone dropped is not counted), the lane\'s own is not', () => {
  const [infra, own] = [rowOf(rungs(oneDrop('infra_testhost')), 'T2'), rowOf(rungs(oneDrop('lane_own')), 'T2')];
  const [infraOnly, ownOnly] = [rungs(oneDrop('infra_testhost', false)), rungs(oneDrop('lane_own', false))];
  return [infra.firstTry === 1 && infra.redRounds === 0 && own.firstTry === 0 && own.redRounds === 1 && !infraOnly.rows.length
    && infraOnly.leftOut.neutral === 1 && rowOf(ownOnly, 'T2').n === 1 && rowOf(ownOnly, 'T2').landed === 0
    && rowOf(ownOnly, 'T2').costPerLanded === null, { infra, own, infraOnly, ownOnly }];
});
await check('hand-back', 'a failed hand-back before the landing is not a first try; one made before the task\'s last landing is not this chain\'s', () => {
  const f = tasks(1);
  const at = (h) => rowOf(rungs(f, { attempts: [{ task: f.lanes[0].task, endLabel: 'hand-back', at: iso(h) }] }), 'T2').firstTry;
  const g = merge(f, { lanes: [{ ...f.lanes[0], ts: iso(32) }], reds: [], sessions: [{ ...f.sessions[0], started_at: iso(35), cost_usd: 9 }] });
  const two = rowOf(rungs(g, { attempts: [{ task: f.lanes[0].task, endLabel: 'hand-back', at: iso(33) }] }), 'T2');
  return [at(28) === 0 && at(20) === 1 && two.n === 2 && two.firstTry === 1 && two.cost === 10, two];
});
await check('missing', 'no cost row is missing, never 0: alone, in half a chain, and in the share the figure stands on', () => {
  const none = rungs(tasks(1, { cost: null }));
  const half = tasks(1);
  half.sessions.push({ ...half.sessions[0], started_at: iso(28), cost_usd: null });
  const mixed = rowOf(rungs(merge(tasks(1, { cost: null }), tasks(1, { cost: 3 }))), 'T2');
  const review = tasks(1);
  review.sessions.push({ ...review.sessions[0], role: 'reviewer', started_at: iso(28), cost_usd: null });
  const seen = rowOf(rungs(review), 'T2');
  const text = MS.rungLines(none).join('\n');
  return [rowOf(none, 'T2').cost === null && rowOf(none, 'T2').costPerLanded === null && /cost missing/.test(text) && !/\$/.test(text)
    && rowOf(rungs(half), 'T2').cost === null && mixed.costPerLanded === 3 && mixed.costed === 1 && mixed.n === 2
    && seen.cost === 1 && seen.uncosted === 1 && /1 other session\(s\) gave no cost/.test(MS.rungLines(rungs(review)).join('\n')), { text, mixed, seen }];
});
await check('start-rung', 'a review or plan session does not set the rung; no rung on the first build session leaves the task out, and says so', () => {
  const f = tasks(1);
  f.sessions.unshift({ ...f.sessions[0], role: 'planner', started_at: iso(40), rung: 'T4', cost_usd: 2 });
  const g = tasks(1, { rung: null });
  g.sessions.push({ ...g.sessions[0], started_at: iso(28), rung: 'T3' });
  const r = rungs(merge(f, g));
  return [r.rows.length === 1 && rowOf(r, 'T2').cost === 3 && r.leftOut.noRung === 1 && /1 with no rung/.test(MS.rungLines(r).join('\n')), r];
});
const T3 = { model: OPUS, effort: 'low', rung: 'T3', cost: 0.5, hours: 2 };
const proposals = (...f) => MS.rungProposals(rungs(merge(...f)));
await check('nineteen', '19 tasks are "not enough" and give no proposal; 20 and 20 in one bucket give one with the figures', () => {
  const few = merge(tasks(20), tasks(19, T3));
  const some = proposals(tasks(20), tasks(20, T3));
  const text = MS.rungLines(rungs(few)).join('\n');
  return [!MS.rungProposals(rungs(few)).length && /T3 \(claude-opus-5-6\): n 19,.*: not enough \(under 20\)/.test(text) && !/T2 .*not enough/.test(text)
    && !/Proposal/.test(text) && some.length === 1 && some[0].from === 'T2' && some[0].to === 'T3'
    && some[0].why === 'T3 $0.5 and 2 h per landed task over 20; T2 $1 and 4 h per landed task over 20', { text, some }];
});
await check('fair', 'no proposal on one measure alone, across sizes or engines, in a bucket of unknown size, or on costs known for under 20', () => {
  const [a, b] = [tasks(20), tasks(20, T3)];
  const cases = { dollars: proposals(a, tasks(20, { ...T3, hours: 6 })), hours: proposals(a, tasks(20, { ...T3, cost: 3 })),
    size: proposals(a, tasks(20, { ...T3, tier: 'small' })), engine: proposals(a, tasks(20, { ...T3, engine: 'godot' })),
    unknown: proposals(tasks(20, { tier: null }), tasks(20, { ...T3, tier: null })),
    uncosted: proposals(a, tasks(19, T3), tasks(1, { ...T3, cost: null })) };
  return [Object.values(cases).every((c) => c.length === 0) && proposals(a, b).length === 1, cases];
});

// ---- the real commands, in a copy of this harness ----
const COPY = path.join(TMP, 'copy');
const child = { ...process.env, AGENT_EVENTS_FILE: path.join(COPY, '.studio', 'events.jsonl'),
  STUDIO_TEST_LIVE_MEM: J({ freeGb: 20, commitUsedGb: 1, commitLimitGb: 40 }) };
delete child.STUDIO_MAIN_ROOT;
const cli = (env, ...a) => spawnSync(process.execPath, a, { cwd: COPY, env: { ...child, ...env }, encoding: 'utf8', windowsHide: true, timeout: 120000 });
for (const d of ['harness', 'scripts', 'qa', 'studio', '.claude', 'package.json', 'AGENTS.md', 'AGENTS.lite.md', 'CLAUDE.md']) {
  fs.cpSync(path.join(REPO, d), path.join(COPY, d), { recursive: true });
}
fs.rmSync(path.join(COPY, 'studio', 'policy.json'), { force: true });
put(path.join(COPY, '.gitignore'), '.studio/\n.lanes/\n.env\n');
put(path.join(COPY, '.env'), '');
put(path.join(COPY, 'studio', 'game.json'), J({ disk: { minFreeGb: 0 } }));
git(COPY, 'init', '-q', '-b', 'main');
git(COPY, 'add', '-A');
git(COPY, 'commit', '-q', '-m', 'studio');
function print(dir) {
  const h = crypto.createHash('sha256');
  for (const f of fs.readdirSync(dir, { recursive: true }).map(String).sort()) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isFile()) h.update(f).update(fs.readFileSync(p));
  }
  return h.digest('hex');
}
await check('command', '`autonomy routing` prints the rungs and the proposal, writes no settings, code or event, and moves no route', async () => {
  await fill(COPY, merge(tasks(20), tasks(20, T3), tasks(3, { tier: 'hard' })));
  const log = path.join(COPY, '.studio', 'events.jsonl');
  put(log, events.map((e) => `${J(e)}\n`).join(''));
  const state = () => J([print(path.join(COPY, 'studio')), print(path.join(COPY, 'harness')), fs.readFileSync(log, 'utf8'), launch(COPY)]);
  const before = state();
  const r = cli({}, 'harness/autonomy.mjs', 'routing');
  const says = ['normal|unity · T2 (claude-sonnet-5-6): n 20, 20 landed, 20 on the first try, $1 and 4 h per landed task.',
    'Proposal for normal|unity, nothing is changed: start on T3, not T2', 'hard|unity · T2 (claude-sonnet-5-6): n 3, '];
  return [r.status === 0 && says.every((s) => r.stdout.includes(s)) && /n 3, .*not enough \(under 20\)/.test(r.stdout) && state() === before,
    { status: r.status, same: state() === before, out: r.stdout.slice(-1800), err: r.stderr.slice(-400) }];
});
await check('launch', 'a real session start says its rung beside its effort, and the logbook keeps both', async () => {
  put(path.join(TMP, 'session.mjs'), 'console.log("ok");');
  const r = cli({ STUDIO_BUILDER_CMD: `"${process.execPath}" "${path.join(TMP, 'session.mjs')}"` }, 'harness/agent.mjs', 'start', '--attach',
    '--by-hand', '--role', 'builder', '--agent', 'b-up04', '--tool', 'claude', '--model', SONNET);
  const lines = fs.readFileSync(child.AGENT_EVENTS_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const start = lines.find((e) => e.type === 'agent.session.start' && e.agent === 'b-up04');
  await ingest(COPY, { env: child });
  const st = await openStats(COPY);
  const row = st.rows('sessions', { where: { agent: 'b-up04' } })[0];
  st.close();
  return [start?.meta?.effort === 'medium' && start.meta.tier === 'T2' && row?.effort === 'medium' && row.rung === 'T2',
    { status: r.status, meta: start?.meta && { effort: start.meta.effort, tier: start.meta.tier }, row: row && { effort: row.effort, rung: row.rung },
      err: start ? '' : `${r.stdout}${r.stderr}`.slice(-900) }];
});
await check('rung-of', 'a Claude model and effort give their rung; a pair off the ladder, or a model with no verified effort, gives none', () => {
  const got = [[SONNET, 'low'], [SONNET, 'medium'], [OPUS, 'low'], [OPUS, 'high'], [OPUS, 'xhigh'], ['claude-opus-5-5', 'high'], [OPUS, 'medium'],
    [SONNET, 'high'], ['claude-opus-4-8', 'high'], ['claude-fable-5-2', 'high'], ['gpt-5', 'high'], [SONNET, null]].map((a) => MS.rungOf(...a));
  return [J(got) === J(['T1', 'T2', 'T3', 'T4', 'T5', 'T4', null, null, null, null, null, null]), got];
});

fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`UP-04 verify summary: ${pass}/${total} PASS${skipped ? ` (${skipped} not run)` : ''}`);
process.exit(pass === total ? 0 : 1);
