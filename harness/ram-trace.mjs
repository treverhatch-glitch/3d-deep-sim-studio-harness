/**
 * harness/ram-trace.mjs — the per-stage, per-group RAM trace of an engine: .studio/engine/<engine>-ram-trace.json.
 * Two sources feed it: the `[ram] key=value ...` lines a test runner or an editor prints (a group's memory), and the
 * harness's own sample files (.studio/engine/<engine>-samples/*.csv: the run's process tree, the editor's own memory
 * during a land run). Per stage and per group: sample count, p50, p90, max (GB). `rows` keeps the [ram] lines that name a
 * group as [{ group, rssGb, stage }] in run order (test-recycle.mjs recycleDefaults reads them). A line or file that cannot
 * be read is counted under `malformed` and named in the ram_trace_written signal, never dropped without a word.
 * The file is written whole and atomically (fsafe.mjs writeJson) after each stage.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './fsafe.mjs';
import { signal as realSignal } from './signals.mjs';

export const traceFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-ram-trace.json`);
export const samplesDirOf = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-samples`);
const MAX_ROWS = 5000;
const MAX_FILES = 80;
const GB_KEYS = ['unityGb', 'rssGb', 'unity', 'wsGb', 'ws', 'gb'];
const r2 = (x) => Math.round(x * 100) / 100;

/**
 * One `[ram]` line: { stage, group, gb, totalGb, seconds } or { malformed: why }; null when the line has no `[ram]` tag.
 * Tokens after the tag are key=value; a bare first token names the group. The memory is the first of unityGb, rssGb,
 * unity, wsGb, ws, gb that is a number; the stage is stage=, else defaultStage; the group is group=, else the stage.
 */
export function parseRamLine(line, defaultStage = 'rules') {
  const s = String(line ?? '');
  const i = s.indexOf('[ram]');
  if (i < 0) return null;
  const kv = {};
  let bare = null;
  for (const tok of s.slice(i + 5).trim().split(/\s+/).filter(Boolean)) {
    const eq = tok.indexOf('=');
    if (eq > 0) kv[tok.slice(0, eq)] = tok.slice(eq + 1);
    else if (bare === null && !Object.keys(kv).length) bare = tok;
  }
  const key = GB_KEYS.find((k) => kv[k] !== undefined && kv[k] !== '' && Number.isFinite(Number(kv[k])));
  if (!key) return { malformed: 'no memory figure (unityGb=, rssGb= ...)' };
  const gb = Number(kv[key]);
  if (gb < 0) return { malformed: `negative memory figure ${kv[key]}` };
  const stage = String(kv.stage || defaultStage);
  const num = (x) => (x !== undefined && Number.isFinite(Number(x)) ? Number(x) : null);
  return { stage, group: String(kv.group || bare || stage), gb, totalGb: num(kv.totalGb), seconds: num(kv.seconds) };
}

/** The `[ram]` lines of a run's output as { ramLines } for its result (none: {}). At most 5000 lines, newest kept. */
export function ramLinesOf(text) {
  const out = String(text ?? '').replace(/\r\n/g, '\n').split('\n').filter((l) => l.includes('[ram]'));
  return out.length ? { ramLines: out.slice(-MAX_ROWS) } : {};
}

/**
 * The trace stage of a sample file's kind (run-cost.mjs runSample): compile, build, rules (a rules run, whole or by
 * name), a land run with a Play Mode part is play, other land runs are edit; anything else is other.
 */
export function stageOfKind(kind) {
  const k = String(kind || '').toLowerCase();
  if (/^compile\b/.test(k)) return 'compile';
  if (/\bbuild\b/.test(k)) return 'build';
  if (/^rules\b/.test(k)) return 'rules';
  if (/^land\b/.test(k)) return /\bplay-(?!none\b)\w/.test(k) ? 'play' : 'edit';
  return 'other';
}

/**
 * One sample file: { meta, rows: [{ t, treeGb, availGb, commitHeadroomGb }], malformed, why }. A data line needs a
 * numeric time and tree size and 8 fields; a repeated header or a `#` line is not data. No meta line: why says so.
 */
export function readSampleText(text) {
  let meta = null;
  let malformed = 0;
  const rows = [];
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  for (const l of lines) {
    if (!l.trim() || l.startsWith('# end ') || l.startsWith('t,')) continue;
    if (l.startsWith('# ')) {
      try { meta = meta || JSON.parse(l.slice(2)); } catch { malformed += 1; }
      continue;
    }
    const f = l.split(',');
    const v = f.map((x) => (x === '' ? NaN : Number(x)));
    if (f.length < 8 || !/^\d+$/.test(f[0]) || !Number.isFinite(v[5]) || v[5] < 0) { malformed += 1; continue; }
    const head = Number.isFinite(v[3]) && Number.isFinite(v[2]) ? r2(v[3] - v[2]) : null;
    rows.push({ t: v[0], treeGb: v[5], availGb: Number.isFinite(v[1]) ? v[1] : null, commitHeadroomGb: head });
  }
  return { meta, rows, malformed, why: meta ? '' : 'no meta line' };
}

/** { samples, p50, p90, max } of a list of GB figures (nearest-rank percentiles); samples 0 gives nulls. */
export function statsOf(values) {
  const xs = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!xs.length) return { samples: 0, p50: null, p90: null, max: null };
  const at = (p) => xs[Math.max(0, Math.ceil(p * xs.length) - 1)];
  return { samples: xs.length, p50: r2(at(0.5)), p90: r2(at(0.9)), max: r2(xs[xs.length - 1]) };
}

/** Adds one figure to the stage and group buckets of `acc` ({ [stage]: { all: [], groups: { [g]: [] }, minAvailGb } }). */
function put(acc, stage, group, gb, availGb = null) {
  const s = (acc[stage] ||= { all: [], groups: {}, minAvailGb: null });
  s.all.push(gb);
  (s.groups[group] ||= []).push(gb);
  if (Number.isFinite(availGb)) s.minAvailGb = s.minAvailGb === null ? availGb : Math.min(s.minAvailGb, availGb);
}

/**
 * The trace from [ram] line records (parseRamLine results, with any malformed ones) and sample file reads
 * ({ name, read: readSampleText result }). Returns the file's JSON; rows hold the line records that name a group.
 */
export function buildRamTrace({ engine, train = null, records = [], files = [], now = Date.now() } = {}) {
  const acc = {};
  const malformed = { lines: 0, files: 0, rows: 0, why: [] };
  const rows = [];
  for (const r of records) {
    if (r.malformed) { malformed.lines += 1; if (malformed.why.length < 5) malformed.why.push(`line: ${r.malformed}`); continue; }
    put(acc, r.stage, r.group, r.gb);
    const secs = r.seconds !== null && r.seconds !== undefined ? { seconds: r.seconds } : {};
    rows.push({ group: r.group, rssGb: r.gb, stage: r.stage, ...secs });
  }
  let samples = records.length - malformed.lines;
  for (const f of files) {
    malformed.rows += f.read.malformed;
    if (!f.read.meta) { malformed.files += 1; if (malformed.why.length < 5) malformed.why.push(`${f.name}: ${f.read.why}`); continue; }
    const stage = stageOfKind(f.read.meta.kind);
    for (const x of f.read.rows) put(acc, stage, String(f.read.meta.kind), x.treeGb, x.availGb);
    samples += f.read.rows.length;
  }
  const stages = {};
  for (const [name, s] of Object.entries(acc)) {
    const groups = Object.fromEntries(Object.entries(s.groups).map(([g, xs]) => [g, statsOf(xs)]));
    stages[name] = { ...statsOf(s.all), minAvailGb: s.minAvailGb, groups };
  }
  return { v: 1, engine, train, at: new Date(now).toISOString(), samples, stages, rows: rows.slice(-MAX_ROWS),
    sources: { lines: records.length, files: files.length }, malformed };
}

/** The trace as written, or null. */
export const readRamTrace = (root, engine) => readJson(traceFile(root, engine), null);

/** The newest sample files of the engine (at most 80), as { name, read }; one that cannot be read counts as malformed. */
export function sampleReads(root, engine, { warn = () => {} } = {}) {
  const dir = samplesDirOf(root, engine);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.csv')).sort().slice(-MAX_FILES); } catch (e) {
    if (e.code !== 'ENOENT') warn(`[ram-trace] ${dir} could not be listed: ${e.message}`);
    return [];
  }
  return names.map((name) => {
    try { return { name, read: readSampleText(fs.readFileSync(path.join(dir, name), 'utf8')) }; } catch (e) {
      return { name, read: { meta: null, rows: [], malformed: 0, why: `unreadable: ${e.code || e.message}` } };
    }
  });
}

/**
 * Writes the trace after a stage: this train's [ram] lines (the earlier ones of the same train are kept) and the sample
 * files. Signal ram_trace_written { engine, train, stages, samples, file, malformed }. deps: { signal, warn, files }.
 * Returns { ok, file, trace } or { ok: false, why } when the file could not be written (said on stderr).
 */
export function writeRamTrace(root, engine, { train = null, lines = [], defaultStage = 'rules', now = Date.now(), deps = {} } = {}) {
  const warn = deps.warn || ((m) => process.stderr.write(`${m}\n`));
  const prev = readRamTrace(root, engine);
  const kept = prev && prev.train === train && Array.isArray(prev.lineRecords) ? prev.lineRecords : [];
  const fresh = lines.map((l) => parseRamLine(l, defaultStage)).filter(Boolean);
  const records = [...kept, ...fresh].slice(-MAX_ROWS);
  const files = deps.files || sampleReads(root, engine, { warn });
  const trace = { ...buildRamTrace({ engine, train, records, files, now }), lineRecords: records };
  const file = traceFile(root, engine);
  try { writeJson(file, trace); } catch (e) {
    warn(`[ram-trace] ${file} could not be written: ${e.message}`);
    return { ok: false, why: e.message };
  }
  const m = trace.malformed;
  (deps.signal || realSignal)('ram_trace_written', { engine, train, stages: Object.keys(trace.stages).sort(), samples: trace.samples,
    file: path.relative(root, file).split(path.sep).join('/'), malformed: { lines: m.lines, files: m.files, rows: m.rows } },
  { track: `engine:${engine}`, msg: `${engine} RAM trace: ${trace.samples} samples in ${Object.keys(trace.stages).length} stage(s)` });
  return { ok: true, file, trace };
}

/** A stage's (or, with group, a group's) measured p90 and sample count: { p90, samples } or null with none. */
export function traceP90(trace, stage, group = null) {
  const s = trace?.stages?.[stage];
  const x = group ? s?.groups?.[group] : s;
  return x && x.samples > 0 && Number.isFinite(x.p90) ? { p90: x.p90, samples: x.samples } : null;
}
