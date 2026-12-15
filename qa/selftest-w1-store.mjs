/**
 * qa/selftest-w1-store.mjs — W1 (the zero-AI telemetry logbook), store side: a 100 MB rotated event stream is ingested by
 * a child process within 50 MB of peak RSS growth, a second ingest adds nothing, a rotation adds only the new rows;
 * loading SQLite prints no ExperimentalWarning while other warnings still reach stderr; and the store API answers the
 * same on both backends (sqlite and jsonl).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const MB = 1024 * 1024;
const NOW = Date.parse('2026-12-15T00:00:00.000Z');
const STAMPS = ['2026-12-01T00-00-00-000Z', '2026-12-05T00-00-00-000Z', '2026-12-09T00-00-00-000Z'];

/** One block of realistic event lines (~64 KB): mostly unmapped events, one janitor row, a train and a session. */
function eventBlock() {
  const ts = '2026-12-14T09:00:00.000Z';
  const ev = (type, extra = {}) => JSON.stringify({ id: `evt_${type}`, ts, startedAt: ts, durationMs: null, type, agent: 'builder-a',
    provider: null, model: 'm', task: 'TASK-1', to: null, target: null, status: 'ok', tokensIn: 0, tokensOut: 0, tokensSaved: 0,
    latencyMs: null, msg: `${type} ${'x'.repeat(180)}`, meta: { note: 'y'.repeat(60) }, ...extra });
  const lines = [];
  lines.push(ev('studio.janitor', { meta: { freeGbBefore: 40, freeGbAfter: 52, bytes: 12 * 1024 ** 3, removed: 3, pressure: true } }));
  lines.push(ev('task.train.unity.start', { agent: 'unity-train', meta: { train: 'tr-load', engine: 'unity', lanes: ['TASK-1'] } }));
  lines.push(ev('task.train.unity.red', { agent: 'unity-train', meta: { train: 'tr-load', engine: 'unity', stage: 'play', tests: ['A.b'], failed: 1 } }));
  lines.push(ev('task.train.unity.done', { agent: 'unity-train', meta: { train: 'tr-load', engine: 'unity', landed: ['TASK-1'], dropped: [],
    deferred: [], runs: 1, landRuns: 1, minutes: { total: 30 } } }));
  lines.push(ev('agent.session.start', { meta: { role: 'builder', tool: 'claude' } }));
  lines.push(ev('agent.session.end', { tokensIn: 10, tokensOut: 5, meta: { role: 'builder', tool: 'claude', code: 0 } }));
  let text = `${lines.join('\n')}\n`;
  const filler = `${ev('agent.heartbeat')}\n${ev('task.start')}\n${ev('lock.claimed')}\n`;
  while (Buffer.byteLength(text) < 64 * 1024) text += filler;
  return Buffer.from(text);
}

/** Writes `file` to about `bytes` from one reused block after a unique first line. Returns the janitor rows written. */
function writeStream(file, bytes, block, first) {
  const fd = fs.openSync(file, 'w');
  try {
    fs.writeSync(fd, `${JSON.stringify({ id: first, ts: '2026-12-14T08:00:00.000Z', type: 'agent.info', msg: first })}\n`);
    let n = 0;
    for (let w = 0; w < bytes; w += block.length) { fs.writeSync(fd, block); n++; }
    return n;
  } finally { fs.closeSync(fd); }
}

const childEnv = () => { const e = { ...process.env }; delete e.AGENT_EVENTS_FILE; delete e.NODE_OPTIONS; return e; };
const runChild = (script, args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true, timeout: 300000,
  env: childEnv(), maxBuffer: 16 * MB });
const lastJson = (out) => { try { return JSON.parse(String(out).trim().split(/\r?\n/).pop()); } catch { return null; } };

/** The child that ingests and reports its memory: before (rss after imports and opening), peak (maxRSS) and row counts. */
function writeIngestChild(tmpRoot, dir) {
  const f = path.join(tmpRoot, 'w1-ingest-child.mjs');
  const u = (m) => pathToFileURL(path.join(dir, 'harness', 'stats', m)).href;
  fs.writeFileSync(f, `import { ingest } from '${u('ingest.mjs')}';
import { openStats } from '${u('store.mjs')}';
import { TABLES } from '${u('schema.mjs')}';
const [root, backend, now] = process.argv.slice(2);
const store = await openStats(root, { backend });
const total = () => Object.keys(TABLES).filter((t) => t !== 'rollups').reduce((n, t) => n + store.count(t), 0);
const before = process.memoryUsage().rss;
const t0 = Date.now();
const r = await ingest(root, { now: Number(now), store, env: {} });
const ms = Date.now() - t0;
const out = { before, maxRss: process.resourceUsage().maxRSS * 1024, ms, r, total: total(), janitor: store.count('disk_janitor') };
store.close();
console.log(JSON.stringify(out));
`);
  return f;
}

async function w1Load({ dir, report, tmpRoot }, backend, block) {
  const root = path.join(tmpRoot, `w1-load-${backend}`);
  const st = path.join(root, '.studio');
  fs.mkdirSync(st, { recursive: true });
  const t0 = Date.now();
  let blocks = 0;
  for (const s of STAMPS) blocks += writeStream(path.join(st, `events-${s}.jsonl`), 25 * MB, block, `rolled-${s}`);
  blocks += writeStream(path.join(st, 'events.jsonl'), 25 * MB, block, 'live-1');
  const genMs = Date.now() - t0;
  const child = writeIngestChild(tmpRoot, dir);
  const a = lastJson(runChild(child, [root, backend, String(NOW)]).stdout);
  const growMb = a ? (a.maxRss - a.before) / MB : null;
  report(`W1-1: ${backend}: a 100 MB rotated stream is ingested with peak RSS growth <= 50 MB`, Boolean(a) && growMb <= 50 && a.janitor === blocks,
    JSON.stringify({ growMb, blocks, a, genMs }));
  const b = lastJson(runChild(child, [root, backend, String(NOW)]).stdout);
  report(`W1-1: ${backend}: a second ingest adds 0 rows`, Boolean(a && b) && b.total === a.total && b.r.events === 0, JSON.stringify({ a: a?.total, b }));
  const jan = (i) => `${JSON.stringify({ id: `late-${i}`, ts: '2026-12-14T11:00:00.000Z', type: 'studio.janitor', meta: { freeGbBefore: 9, removed: 1 } })}\n`;
  fs.appendFileSync(path.join(st, 'events.jsonl'), jan(1) + jan(2) + jan(3));
  fs.renameSync(path.join(st, 'events.jsonl'), path.join(st, 'events-2026-12-14T12-00-00-000Z.jsonl'));
  fs.writeFileSync(path.join(st, 'events.jsonl'), `${JSON.stringify({ id: 'live-2', ts: '2026-12-14T12:00:00.000Z', type: 'agent.info' })}\n${jan(4)}${jan(5)}`);
  const c = lastJson(runChild(child, [root, backend, String(NOW)]).stdout);
  report(`W1-1: ${backend}: after a rotation only the new rows are added`, Boolean(b && c) && c.janitor === b.janitor + 5 && c.total === b.total + 5,
    JSON.stringify({ b: b?.janitor, c }));
  fs.rmSync(root, { recursive: true, force: true });
  return { growMb, ms: a?.ms, genMs };
}

function w1Warnings({ dir, report, tmpRoot }) {
  const f = path.join(tmpRoot, 'w1-warn-child.mjs');
  const u = (m) => pathToFileURL(path.join(dir, 'harness', 'stats', m)).href;
  fs.writeFileSync(f, `import { loadSqlite } from '${u('sqlite.mjs')}';
import { openStats } from '${u('store.mjs')}';
const real = process.emitWarning;
const p = loadSqlite();
process.emitWarning('w1 other warning during the load', 'W1Warning');
const mod = await p;
const store = await openStats(process.argv[2]);
const kind = store.kind;
store.close();
process.emitWarning('w1 other warning after the load', 'W1Warning');
console.log(JSON.stringify({ loaded: Boolean(mod), kind, restored: process.emitWarning === real }));
`);
  const root = path.join(tmpRoot, 'w1-warn');
  fs.mkdirSync(root, { recursive: true });
  const r = runChild(f, [root]);
  const out = String(r.stdout || '').replace(/\r\n/g, '\n');
  const j = lastJson(out);
  const stdoutOnly = out.trim().split('\n').length === 1 && Boolean(j);
  report('W1-2: loading SQLite prints only the command JSON on stdout', stdoutOnly && j.loaded && j.kind === 'sqlite' && j.restored, out);
  report('W1-2: no ExperimentalWarning or SQLite text on stderr', !/ExperimentalWarning|SQLite/.test(r.stderr || ''), r.stderr);
  report('W1-2: another warning in the same process still reaches stderr', /w1 other warning during the load/.test(r.stderr || '')
    && /w1 other warning after the load/.test(r.stderr || ''), r.stderr);
}

/** The store API on one backend: the answers a caller relies on, as one comparable object. */
async function apiAnswers(dir, root, backend) {
  const { openStats, llmCalls } = await import(pathToFileURL(path.join(dir, 'harness', 'stats', 'store.mjs')).href);
  const s = await openStats(root, { backend });
  s.setMeta('studio_id', 'studio-x');
  s.put('trains', { train_id: 't1', minutes: 10, landed_n: 2, ts: '2026-12-10T01:00:00.000Z', not_a_column: 1 });
  s.putMany('trains', [{ train_id: 't2', minutes: 30, landed_n: 1, ts: '2026-12-11T01:00:00.000Z' },
    { train_id: 'old', minutes: 5, ts: '2026-10-01T01:00:00.000Z' }]);
  s.upsert('trains', ['train_id'], { train_id: 't1', outcome: 'landed', ts: '2026-12-10T01:00:00.000Z' });
  s.put('annotations', { target_kind: 'train', target_id: 'old', tag: 'root_cause', text: 'kept', ts: '2026-10-01T00:00:00.000Z' });
  s.setCursor('abc', { name: 'events.jsonl', offset: 42, size: 100 });
  const strip = (r) => ({ train_id: r.train_id, minutes: r.minutes, outcome: r.outcome, landed_n: r.landed_n, lanes_n: r.lanes_n,
    studio_id: r.studio_id, schema_version: r.schema_version, harness_version: r.harness_version, keys: Object.keys(r).length });
  const out = {
    kind: s.kind, llmCalls,
    rows: s.rows('trains', { desc: true }).map(strip),
    since: s.rows('trains', { since: '2026-12-10T12:00:00.000Z' }).map((r) => r.train_id),
    where: s.count('trains', { where: { outcome: 'landed' } }), nullWhere: s.count('trains', { where: { outcome: null } }),
    limit: s.rows('trains', { order: 'minutes', limit: 1 }).map((r) => r.train_id),
    cursor: s.cursor('abc'), unknownCursor: s.cursor('nope'), meta: s.meta('studio_id'), noMeta: s.meta('nope'),
  };
  out.rollups = s.rollup({ now: NOW });
  out.rollupRows = s.rows('rollups', { where: { period: 'day', day: '2026-12-10' } }).map((r) => `${r.metric}=${r.value}`).sort();
  s.prune({ now: NOW });
  out.afterPrune = s.rows('trains').map((r) => r.train_id);
  out.annotationsKept = s.count('annotations');
  s.close();
  return out;
}

async function w1Api({ dir, report, tmpRoot }) {
  const a = await apiAnswers(dir, path.join(tmpRoot, 'w1-api-sqlite'), 'sqlite');
  const b = await apiAnswers(dir, path.join(tmpRoot, 'w1-api-jsonl'), 'jsonl');
  const { kind: ka, ...ra } = a;
  const { kind: kb, ...rb } = b;
  const want = ka === 'sqlite' && kb === 'jsonl' && ra.llmCalls === 0 && ra.rows[1].outcome === 'landed' && ra.rows[1].minutes === 10
    && ra.rows[0].lanes_n === null && ra.rows[0].studio_id === 'studio-x' && ra.cursor === 42 && ra.unknownCursor === 0
    && ra.since.join() === 't2' && ra.where === 1 && ra.limit.join() === 'old' && ra.rollupRows.includes('trains=1')
    && ra.afterPrune.join() === 't1,t2' && ra.annotationsKept === 1 && ra.noMeta === null;
  report('W1-1: the store API gives the same answers on sqlite and jsonl', want && JSON.stringify(ra) === JSON.stringify(rb),
    JSON.stringify({ a, b }));
}

/** Row ids of the JSONL backend come in blocks: a store that was not closed skips ids, a closed one gives its rest back. */
async function w1Ids({ dir, report, tmpRoot }) {
  const { openStats } = await import(pathToFileURL(path.join(dir, 'harness', 'stats', 'store.mjs')).href);
  const root = path.join(tmpRoot, 'w1-ids-jsonl');
  const idsNow = () => JSON.parse(fs.readFileSync(path.join(root, '.studio', 'stats', 'ids.json'), 'utf8')).trains;
  const row = (n) => ({ train_id: `t${n}`, ts: '2026-12-10T01:00:00.000Z' });
  const lost = await openStats(root, { backend: 'jsonl' });
  lost.putMany('trains', [row(1), row(2)]);
  lost.put('trains', row(3));
  const held = idsNow();
  const b = await openStats(root, { backend: 'jsonl' });
  b.put('trains', row(4));
  b.close();
  const back = idsNow();
  const c = await openStats(root, { backend: 'jsonl' });
  c.put('trains', row(5));
  const ids = c.rows('trains', { order: 'id' }).map((r) => r.id);
  c.close();
  report('W1-1: jsonl: ids are taken in blocks (one ids.json write for three rows); a store never closed skips ids and none is used twice; a close gives the rest back',
    held === 256 && back === 257 && idsNow() === 258 && ids.join() === '1,2,3,257,258', JSON.stringify({ held, back, last: idsNow(), ids }));
}

export async function selftest(ctx) {
  const block = eventBlock();
  const notes = [];
  for (const backend of ['sqlite', 'jsonl']) notes.push({ backend, ...(await w1Load(ctx, backend, block)) });
  console.log(`[selftest] note: W1-1 ingest ${notes.map((n) => `${n.backend} ${n.ms} ms, peak RSS +${Math.round(n.growMb * 10) / 10} MB`).join('; ')}`);
  w1Warnings(ctx);
  await w1Api(ctx);
  await w1Ids(ctx);
}
