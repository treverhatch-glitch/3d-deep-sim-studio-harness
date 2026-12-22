/**
 * harness/pipelines/run.mjs — the runner of every studio pipeline (studio/pipelines.json lists them). Engine-agnostic.
 *   definePipeline({ domain, stages, collect })   a stage: { id, run(ctx), applies(ctx)?, needs?: [stage ids] }
 *     run -> { ok, why, warn, data, outputs }; applies -> true, or false / a text / { applies: false, why } (a skip)
 *   runPipelineSync(pipeline, ctx, o)   for a caller that cannot await (task done, the start gate); throws on a Promise
 *   runPipeline(pipeline, ctx, o)       the same for async stages
 *   waivePipelineSync / waivePipeline   run it all the same, then waive a red with a recorded approval
 * -> { domain, key, verdict: pass|fail|skipped|bypassed, ok, failures: [{ stage, why }], stages, file, recordError }.
 * The default stops at the first red; collect: true runs every stage whose needs hold and reports every red.
 * One record per run: .studio/records/<domain>/<key>.json. A stage that throws is a red with the error as its reason.
 */
import fs from 'node:fs';
import path from 'node:path';
import { STUDIO_STATE_DIR, emitEvent } from '../event.mjs';
import { writeAtomic } from '../fsafe.mjs';

export const DOMAINS = Object.freeze([
  'asset', 'audio', 'unity-validation', 'visual-qa', 'config-kickoff', 'lane-hardware', 'train-verify',
]);
const isFn = (f) => typeof f === 'function';
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const isRed = (s) => s.status === 'fail' || s.status === 'error';
const safeKey = (k) => String(k || 'run').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120) || 'run';

function checkStage(s, seen, domain) {
  const bad = !s || typeof s.id !== 'string' || !s.id || !isFn(s.run) || (s.applies !== undefined && !isFn(s.applies));
  if (bad) throw new Error(`pipeline ${domain}: a stage needs an id and a run function`);
  if (seen.has(s.id)) throw new Error(`pipeline ${domain}: stage "${s.id}" is listed twice`);
  const needs = s.needs === undefined ? [] : s.needs;
  if (!Array.isArray(needs)) throw new Error(`pipeline ${domain}: stage "${s.id}": needs is a list of stage ids`);
  const missing = needs.find((n) => !seen.has(n));
  if (missing !== undefined) throw new Error(`pipeline ${domain}: stage "${s.id}" needs "${missing}", which is not an earlier stage`);
  seen.add(s.id);
  return Object.freeze({ applies: () => true, ...s, needs: Object.freeze([...needs]) });
}

const defined = new Map();
/** The stage ids of every pipeline this process has defined for a domain, in order: what the code runs, for the registry's check. */
export const definedStages = (domain) => [...new Set(defined.get(domain) || [])];

/** The pipeline object of a domain. Throws on an unknown domain, a bad or repeated stage, or a need no earlier stage meets. */
export function definePipeline({ domain, stages, collect = false } = {}) {
  if (!DOMAINS.includes(domain)) throw new Error(`pipeline: unknown domain "${domain}" (one of ${DOMAINS.join(', ')})`);
  if (!Array.isArray(stages) || !stages.length) throw new Error(`pipeline ${domain}: no stages`);
  const seen = new Set();
  defined.set(domain, [...(defined.get(domain) || []), ...stages.map((s) => s?.id)]);
  return Object.freeze({ domain, collect: collect === true, stages: Object.freeze(stages.map((s) => checkStage(s, seen, domain))) });
}

/** The folder of a domain's records under the studio's state folder (root given: that studio's .studio). */
const recordsDir = (domain, root) => path.join(root ? path.join(root, '.studio') : STUDIO_STATE_DIR, 'records', domain);

/** Writes one record (temp file, then rename). { file, error }: a write that fails is told to the caller, never thrown. */
function writeRecord(domain, key, body, root) {
  const file = path.join(recordsDir(domain, root), `${safeKey(key)}.json`);
  try {
    writeAtomic(file, `${JSON.stringify(body, null, 1)}\n`);
    return { file, error: null };
  } catch (err) {
    return { file: null, error: err.message };
  }
}

/** The last record of a key: null when there is none, { unreadable } when it cannot be read. */
export function readRecord(domain, key, { root = null } = {}) {
  const file = path.join(recordsDir(domain, root), `${safeKey(key)}.json`);
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { return { unreadable: err.message }; }
}

/** Why a stage does not apply, from what applies() returned; null when it does. */
function skipReason(v) {
  if (v === true) return null;
  if (typeof v === 'string') return v || 'does not apply';
  if (isObj(v)) return v.applies === true ? null : text(v.why) || 'does not apply';
  return v ? null : 'does not apply';
}

const badOutputs = (list) => !Array.isArray(list)
  || list.some((x) => !text(x?.id) || !text(x?.contentHash) || (x.inputsHash !== undefined && !text(x.inputsHash)));

/** One stage's row from what run() returned. */
function rowOf(id, r, ms) {
  if (!isObj(r)) return { id, status: 'error', why: `${id} returned no result`, ms };
  const row = { id, status: r.ok === true ? 'pass' : 'fail', why: String(r.why || ''), ms };
  if (row.status === 'fail' && !row.why) row.why = `${id} failed and gave no reason`;
  if (r.warn) row.warn = [].concat(r.warn).map(String);
  if (r.data !== undefined) row.data = r.data;
  if (r.outputs !== undefined && badOutputs(r.outputs)) {
    return { ...row, status: 'error', why: `${id}: outputs is a list of { id, contentHash, inputsHash }` };
  }
  if (r.outputs?.length) row.outputs = r.outputs;
  return row;
}

/** Why a stage is not run at all: an earlier red (no collect), or a need that is red or was itself not run. */
function heldBack(stage, rows, collect) {
  const red = rows.find(isRed);
  if (red && !collect) return `not run: stopped at ${red.id}`;
  const need = stage.needs.find((n) => rows.some((r) => r.id === n && (isRed(r) || r.status === 'not-run')));
  return need ? `not run: it needs ${need}` : '';
}

/**
 * The chain as a generator, so the sync and the async runner share it: it yields a call to make and is given back
 * { value } or { error }. Returns the rows, one per stage.
 */
function* walk(pipeline, ctx) {
  const rows = [];
  ctx.results = ctx.results || {};
  for (const stage of pipeline.stages) {
    const t0 = Date.now();
    const held = heldBack(stage, rows, pipeline.collect);
    if (held) { rows.push({ id: stage.id, status: 'not-run', why: held, ms: 0 }); continue; }
    const a = yield { stage: stage.id, call: () => stage.applies(ctx) };
    const skip = a.error ? null : skipReason(a.value);
    if (skip !== null) { rows.push({ id: stage.id, status: 'skip', why: skip, ms: Date.now() - t0 }); continue; }
    const r = a.error ? a : yield { stage: stage.id, call: () => stage.run(ctx) };
    const at = a.error ? 'applies() threw' : 'threw';
    const row = r.error ? { id: stage.id, status: 'error', why: `${stage.id} ${at}: ${r.error?.message || r.error}`, ms: Date.now() - t0 }
      : rowOf(stage.id, r.value, Date.now() - t0);
    rows.push(row);
    if (row.data !== undefined) ctx.results[stage.id] = row.data;
  }
  return rows;
}

function driveSync(pipeline, ctx) {
  const it = walk(pipeline, ctx);
  let step = it.next();
  while (!step.done) {
    let back;
    try { back = { value: step.value.call() }; } catch (error) { back = { error }; }
    if (isFn(back.value?.then)) {
      back.value.then(undefined, () => undefined); // the throw below is the report: no second one for its rejection
      throw new TypeError(`pipeline ${pipeline.domain}: stage "${step.value.stage}" returned a Promise in runPipelineSync`);
    }
    step = it.next(back);
  }
  return step.value;
}

async function driveAsync(pipeline, ctx) {
  const it = walk(pipeline, ctx);
  let step = it.next();
  while (!step.done) {
    let back;
    try { back = { value: await step.value.call() }; } catch (error) { back = { error }; }
    step = it.next(back);
  }
  return step.value;
}

function bodyOf(pipeline, stages, o) {
  const failures = stages.filter(isRed).map((s) => ({ stage: s.id, why: s.why }));
  const ran = stages.some((s) => s.status === 'pass' || isRed(s));
  const verdict = failures.length ? 'fail' : ran ? 'pass' : 'skipped';
  const outputs = stages.flatMap((s) => s.outputs || []);
  return { schema: 1, domain: pipeline.domain, key: String(o.key ?? 'run'), verdict, failures, stages, by: o.by || 'harness',
    at: new Date((o.now || Date.now)()).toISOString(), ...(outputs.length ? { outputs } : {}) };
}

function eventOf(body, ctx, w) {
  const at = body.failures.map((f) => `${f.stage}: ${f.why}`).join('; ');
  const ran = body.stages.filter((s) => s.status === 'pass').length;
  const tail = { fail: ` at ${at}`, pass: ` (${ran} stage(s))`, skipped: ': its files changed and no stage applied',
    bypassed: ` by ${body.approval?.by || '?'}: ${body.reason || 'no reason given'}; waived ${at}` }[body.verdict];
  const status = { fail: 'blocked', pass: 'ok', skipped: 'warn', bypassed: 'warn' }[body.verdict];
  const meta = { domain: body.domain, key: body.key, verdict: body.verdict, failed: body.failures.map((f) => f.stage),
    stages: body.stages.map((s) => `${s.id}:${s.status}`), recordError: w.error, ...(body.approval ? { approval: body.approval } : {}) };
  return { type: body.verdict === 'bypassed' ? 'pipeline.bypassed' : `pipeline.${body.domain}`, agent: body.by, to: 'overseer', status,
    task: ctx.task || null, msg: `${body.domain} pipeline ${body.verdict} for ${body.key}${tail}`.slice(0, 400), meta };
}

/**
 * The record and the event of a finished run. None of either with checkOnly (a quick check never replaces a real
 * verdict), on an allow with quietAllow (a gate asked many times a minute), or on a skip nobody expected to run.
 */
function settle(body, ctx, o) {
  const quiet = o.checkOnly || (o.quietAllow && body.verdict !== 'fail' && body.verdict !== 'bypassed')
    || (body.verdict === 'skipped' && !o.expected);
  const w = quiet || o.record === false ? { file: null, error: null } : writeRecord(body.domain, body.key, body, o.root || null);
  if (!quiet) (o.emit || emitEvent)(eventOf(body, ctx, w));
  return { ...body, ok: body.verdict !== 'fail', file: w.file, recordError: w.error };
}

/**
 * Runs the chain now. ctx is what the stages read; a stage's data is also put on ctx.results[stage id].
 * o: { key (the record's name: a task or train id), root, by, emit, now, record (false: event only),
 *      checkOnly, quietAllow, expected (the change touched this domain: a run where no stage applied is recorded) }.
 */
export function runPipelineSync(pipeline, ctx = {}, o = {}) {
  return settle(bodyOf(pipeline, driveSync(pipeline, ctx), o), ctx, o);
}

/** runPipelineSync for stages that may return a Promise. */
export async function runPipeline(pipeline, ctx = {}, o = {}) {
  return settle(bodyOf(pipeline, await driveAsync(pipeline, ctx), o), ctx, o);
}

/** What is wrong with an approval to waive a red, or ''. */
function approvalProblem(a, ownerKeyEnforced) {
  if (!isObj(a) || a.ok === false) return 'there is no recorded force approval (npm run approve -- force <task> --reason "...")';
  if (!text(a.by)) return 'the approval names nobody (by)';
  if (a.kind !== 'unenforced') return '';
  if (ownerKeyEnforced) return 'an owner key is enforced here, so an unenforced approval does not count';
  return text(a.reason) ? '' : 'an unenforced approval needs a reason';
}

function waive(body, ctx, o) {
  if (body.verdict !== 'fail') return settle(body, ctx, o);
  const no = approvalProblem(o.approval, o.ownerKeyEnforced !== false);
  if (no) return { ...settle(body, ctx, o), refused: `the red ${body.domain} pipeline is not waived: ${no}` };
  return settle({ ...body, verdict: 'bypassed', approval: o.approval, reason: text(o.reason) || text(o.approval.reason) }, ctx, o);
}

/**
 * A forced close: the chain runs all the same, and a red is waived only with o.approval (forceApproved's { ok, by,
 * reason, file }). Verdict 'bypassed' keeps the waived failures; the event is pipeline.bypassed. Without a valid
 * approval the red stands, with why in `refused`. { kind: 'unenforced', by, reason } counts only with
 * o.ownerKeyEnforced: false, for a studio where no owner key is enforced.
 */
export function waivePipelineSync(pipeline, ctx = {}, o = {}) {
  return waive(bodyOf(pipeline, driveSync(pipeline, ctx), o), ctx, o);
}

/** waivePipelineSync for stages that may return a Promise. */
export async function waivePipeline(pipeline, ctx = {}, o = {}) {
  return waive(bodyOf(pipeline, await driveAsync(pipeline, ctx), o), ctx, o);
}
