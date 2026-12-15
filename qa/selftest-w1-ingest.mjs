/**
 * qa/selftest-w1-ingest.mjs — W1 (the zero-AI telemetry logbook), ingest and hooks: a builder session's end gives a job
 * record (narrative <= 280 chars, verified_outcome NULL until the train stamps it), train stages give train_stages rows
 * with seconds and running totals, a red gives a reds row with fail_category NULL, queue_health rows give the builder
 * idle minutes waiting on a train, gate_usage rows record pass/block/skip with ms, `"stats": false` silences every hook,
 * and harness/stats/*.mjs import no network, child-process or agent/launcher module (llmCalls is 0).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const NOW = Date.parse('2026-12-15T00:00:00.000Z');
const at = (min) => new Date(T0 + min * 60000).toISOString();

const load = (dir, rel) => import(pathToFileURL(path.join(dir, 'harness', ...rel.split('/'))).href);

function makeRoot(tmpRoot, name, game = {}) {
  const root = path.join(tmpRoot, name);
  fs.mkdirSync(path.join(root, '.studio'), { recursive: true });
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify(game));
  fs.writeFileSync(path.join(root, 'package.json'), '{"version":"0.0.1"}');
  return root;
}

/** Runs fn with Date.now giving the listed times in turn (the last one repeats), then restores the clock. */
function withClock(times, fn) {
  const real = Date.now;
  let i = 0;
  Date.now = () => times[Math.min(i++, times.length - 1)];
  try { return fn(); } finally { Date.now = real; }
}

/** Drives the real train hooks (train-extra.mjs): finished stages, a land run's stages, and a landing's job stamp. */
async function trainHooks(dir, root, { stamp = true } = {}) {
  const tx = await load(dir, 'train-extra.mjs');
  const px = { root, engine: 'unity', id: 'tr-1', by: 'unity-train', log: () => {}, ev: () => {}, dryRun: false, s: { cfg: {} } };
  const s = (sec) => T0 + sec * 1000;
  const update = tx.stageUpdate(() => {}, { root, id: 'tr-1', engine: 'unity', dryRun: false });
  const plan = [[0, 'compile'], [40, 'land'], [640, 'deciding'], [650, 'overseer window'], [700, 'waiting']];
  for (const [sec, name] of plan) withClock([s(sec)], () => update({ stage: name }));
  const r = { status: 'pass', stages: [{ name: 'edit', status: 'pass', seconds: 30 }, { name: 'play', status: 'fail', seconds: 90 }] };
  withClock([s(800)], () => tx.hangRound(px, { r, hungRetried: false, gkey: 'TASK-1', group: [{ task: 'TASK-1' }] }));
  if (stamp) withClock([s(900)], () => tx.recordTwoPhase(px, { r: {}, group: [{ task: 'TASK-1' }] }));
}

async function writeEvents(dir, root) {
  const hooks = await load(dir, 'stats/hooks.mjs');
  const stable = 'R'.repeat(1234);
  const volatile = 'B'.repeat(321);
  fs.mkdirSync(path.join(root, '.studio', 'briefs'), { recursive: true });
  fs.writeFileSync(path.join(root, '.studio', 'briefs', 'TASK-1.md'), 'T'.repeat(77));
  const promptChars = hooks.promptCharsOf({ stable, volatile, task: 'TASK-1', root });
  const evs = [
    { type: 'agent.session.start', ts: at(0), agent: 'builder-a', task: 'TASK-1', model: 'm1', meta: { role: 'builder', tool: 'claude', promptChars } },
    { type: 'task.paused', ts: at(30), agent: 'builder-a', task: 'TASK-1', msg: `Handed back TASK-1: ${'why '.repeat(120)}` },
    { type: 'agent.session.end', ts: at(45), agent: 'builder-a', task: 'TASK-1', model: 'm1', tokensIn: 1000, tokensOut: 200,
      meta: { role: 'builder', tool: 'claude', code: 0, costUsd: 0.25, firstCall: { input: 10, cacheWrite: 20, cacheRead: 30, total: 60 } } },
    { type: 'task.train.unity.start', ts: at(50), agent: 'unity-train', meta: { train: 'tr-1', engine: 'unity', lanes: ['TASK-1'] } },
    { type: 'task.train.unity.red', ts: at(60), agent: 'unity-train', msg: 'red in play',
      meta: { train: 'tr-1', engine: 'unity', stage: 'play', tests: ['Suite.one', 'Suite.two'], failed: 2 } },
    { type: 'task.train.unity.done', ts: at(70), agent: 'unity-train', meta: { train: 'tr-1', engine: 'unity', landed: [], dropped: [],
      deferred: [], runs: 1, landRuns: 1, minutes: { total: 20 } } },
  ];
  fs.writeFileSync(path.join(root, '.studio', 'events.jsonl'), `${evs.map((e) => JSON.stringify(e)).join('\n')}\n`);
  return { stable, volatile };
}

function spoolSamples(hooks, root) {
  const q = (min, busy, slots, queued, running) => hooks.queueHealth(root, { builders_busy: busy, slots, queued_lanes: queued,
    train_running: running }, { now: T0 + min * 60000 });
  const wrote = [q(0, 1, 3, 2, false), q(0, 0, 3, 2, false), q(1, 3, 3, 2, true), q(2, 0, 2, 0, false), q(3, 1, 2, 0, true)];
  hooks.resourcesSample(root, { availGb: 20, commitUsedGb: 30, commitLimitGb: 64, diskFreeGb: 120 }, { now: T0 });
  hooks.resourcesSample(root, { availGb: 18, commitUsedGb: 41, commitLimitGb: 64, diskFreeGb: 110 }, { now: T0 + 60000 });
  const rows = [{ id: 'lint', ok: true, ms: 120, required: true }, { id: 'golden', ok: false, ms: 900, required: true },
    { id: 'cached-one', ok: true, cached: true, ms: 7 }, { id: 'engine', ok: false, notRun: 'ram floor', ms: 3, required: true }];
  hooks.gateUsage(root, rows, ['playtest (deep)'], { caller: 'tester', now: T0 });
  return wrote;
}

async function scenario({ dir, report, tmpRoot }, backend) {
  const root = makeRoot(tmpRoot, `w1-ingest-${backend}`);
  const hooks = await load(dir, 'stats/hooks.mjs');
  const { ingest } = await load(dir, 'stats/ingest.mjs');
  const { openStats } = await load(dir, 'stats/store.mjs');
  const { stable, volatile } = await writeEvents(dir, root);
  await trainHooks(dir, root, { stamp: false });
  const wrote = spoolSamples(hooks, root);
  await ingest(root, { now: NOW, backend, env: {} });
  let s = await openStats(root, { backend });
  const job = s.rows('job_records', { where: { agent: 'builder-a' } });
  report(`W1-3: ${backend}: a builder session's end writes one job_records row, narrative <= 280, verified_outcome NULL`,
    job.length === 1 && job[0].task === 'TASK-1' && job[0].role === 'builder' && typeof job[0].narrative === 'string'
    && job[0].narrative.length > 0 && job[0].narrative.length <= 280 && job[0].verified_outcome === null && job[0].fail_category === null,
    JSON.stringify(job));
  const ses = s.rows('sessions');
  report(`W1-3: ${backend}: the session row keeps measured tokens and exact prompt sizes`, ses.length === 1 && ses[0].minutes === 45
    && ses[0].first_call_tokens === 60 && ses[0].total_tokens === 1200 && ses[0].role_chars === stable.length
    && ses[0].brief_chars === volatile.length && ses[0].task_chars === 77 && ses[0].tok_role === null && ses[0].cost_usd === 0.25,
    JSON.stringify(ses));
  const st = s.rows('train_stages', { order: 'id' }).map((r) => `${r.source}:${r.stage}:${r.seconds}:${r.total_seconds}`);
  const want = ['finished_stages:compile:40:40', 'finished_stages:land round 1:600:640', 'deciding:deciding:10:650',
    'overseer_window:overseer window:50:700', 'land_stages:edit:30:30', 'land_stages:play:90:120'];
  report(`W1-3: ${backend}: stage records become train_stages rows with seconds and totals`, JSON.stringify(st) === JSON.stringify(want),
    JSON.stringify(st));
  const reds = s.rows('reds');
  report(`W1-3: ${backend}: a red becomes a reds row with fail_category NULL`, reds.length === 1 && reds[0].fail_category === null
    && reds[0].tests_n === 2 && reds[0].first_test === 'Suite.one' && reds[0].stage === 'play' && reds[0].train_id === 'tr-1', JSON.stringify(reds));
  const idle = s.rows('rollups', { where: { period: 'day', metric: 'builder_idle_min', day: '2026-12-14' } })[0];
  report(`W1-3: ${backend}: queue_health rows (one a minute) give builder_idle_waiting_on_train_min`, s.count('queue_health') === 4
    && wrote.join() === 'true,false,true,true,true' && idle?.value === 2, JSON.stringify({ wrote, idle, q: s.rows('queue_health') }));
  const peak = s.rows('rollups', { where: { period: 'day', metric: 'peak_commit_gb' } })[0];
  report(`W1-3: ${backend}: resources samples give the peak commit GB`, s.count('resources') === 2 && peak?.value === 41, JSON.stringify(peak));
  const g = s.rows('gate_usage', { order: 'id' }).map((r) => `${r.gate}:${r.result}:${r.ms}:${r.caller}`).join(' ');
  report(`W1-3: ${backend}: gate_usage rows record pass, block and skip with ms`,
    g === 'lint:pass:120:tester golden:block:900:tester cached-one:skip:0:tester engine:skip:3:tester playtest:skip:0:tester', g);
  s.close();
  await trainHooks(dir, root, { stamp: true });
  await ingest(root, { now: NOW, backend, env: {} });
  s = await openStats(root, { backend });
  const job2 = s.rows('job_records', { where: { task: 'TASK-1' } });
  report(`W1-3: ${backend}: the train's stampJob sets verified_outcome on that job record`, job2.length === 1
    && job2[0].verified_outcome === 'landed' && job2[0].train_id === 'tr-1' && job2[0].fail_category === null, JSON.stringify(job2));
  s.close();
}

async function killSwitch({ dir, report, tmpRoot }) {
  const root = makeRoot(tmpRoot, 'w1-off', { stats: false });
  const hooks = await load(dir, 'stats/hooks.mjs');
  const { spool } = await load(dir, 'stats/spool.mjs');
  const { ingest } = await load(dir, 'stats/ingest.mjs');
  await writeEvents(dir, root);
  await trainHooks(dir, root, { stamp: true });
  spoolSamples(hooks, root);
  const said = [spool(root, 'reds', { why: 'x' }), hooks.stampJob(root, { task: 'TASK-1', verified_outcome: 'landed' }),
    hooks.trainStageDone(root, { train_id: 't', stage: 'compile', seconds: 1, total_seconds: 1 }),
    hooks.promptCharsOf({ stable: 'a', volatile: 'b', root })];
  const r = await ingest(root, { now: NOW, env: {} });
  const left = fs.existsSync(path.join(root, '.studio', 'stats')) ? fs.readdirSync(path.join(root, '.studio', 'stats')) : [];
  const db = fs.existsSync(path.join(root, '.studio', 'stats.db'));
  report('W1-3: "stats": false makes every hook and ingest write nothing', left.length === 0 && !db && Boolean(r.skipped)
    && said[0] === false && said[1] === false && said[2] === false && said[3] === undefined, JSON.stringify({ left, db, r, said }));
}

/** Every import specifier of a module's text (static and dynamic). */
const importsOf = (text) => [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm)].map((m) => m[1]);

async function staticScan({ dir, report }) {
  const sd = path.join(dir, 'harness', 'stats');
  const files = fs.readdirSync(sd).filter((f) => f.endsWith('.mjs'));
  const bad = [];
  const banned = /^(node:)?(http|https|http2|net|tls|dgram|child_process|cluster|worker_threads)$/;
  const agentish = /(^|\/)(agent|agent-[\w-]+|launch[\w-]*|launcher[\w-]*|supervisor[\w-]*|kickoff[\w-]*|run-agent|line-producer|api-pool)\.mjs$/;
  for (const f of files) {
    const text = fs.readFileSync(path.join(sd, f), 'utf8');
    for (const spec of importsOf(text)) if (banned.test(spec) || agentish.test(spec)) bad.push(`${f}: ${spec}`);
    if (/\bfetch\s*\(/.test(text)) bad.push(`${f}: fetch(`);
  }
  const { llmCalls } = await load(dir, 'stats/store.mjs');
  report('W1-3: harness/stats/*.mjs import no network, child-process or agent/launcher module (llmCalls === 0)',
    files.length >= 8 && bad.length === 0 && llmCalls === 0, JSON.stringify({ files, bad, llmCalls }));
  const rg = fs.readFileSync(path.join(dir, 'scripts', 'run-gates.mjs'), 'utf8');
  report('W1-3: the gate runner spools its gate rows (gate_usage hook)', /stats\/hooks\.mjs'\)\)\.gateUsage\(root, rows, skipped\)/.test(rg), '');
}

export async function selftest(ctx) {
  for (const backend of ['sqlite', 'jsonl']) await scenario(ctx, backend);
  await killSwitch(ctx);
  await staticScan(ctx);
}
