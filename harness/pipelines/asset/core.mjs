#!/usr/bin/env node
/**
 * harness/pipelines/asset/core.mjs — the asset pipeline: the one order in which a task's changed asset files are judged.
 *   select -> style-lock -> intake -> class-budgets (budgets.mjs: what its class may weigh) -> style (style.mjs)
 *   -> gate (asset-gate.mjs: sanitize, duplicates, licence, budgets, preview, round trip)
 *   -> evidence (evidence.mjs) -> catalog (catalog.mjs: the engine project's art, stamped, in its lane and bound to tests).
 * Every stage runs and every problem is told. The look review follows in task.mjs.
 *   node harness/pipelines/asset/core.mjs [--task T-012] [--files a.glb,b.png] [--base <commit>] [--no-round-trip] [--json]
 *        exit 0 pass or skipped, 1 a check failed, 3 the heavy lock stayed busy (try again later)
 * task done starts it as a child process (its round trip takes the machine:heavy lock); --json prints asset-gate.mjs's
 * result shape plus `pipeline` (the stages). With a task and the round trip it writes .studio/records/asset/<task>.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, readRecentEvents } from '../../event.mjs';
import { assetConfig, assetGateText, changedAssetFiles, isPreview, manifestRows, runAssetGate } from '../../asset-gate.mjs';
import { intakeVerdict, loadAssetWaivers, validateAssetIntake } from '../../asset-intake.mjs';
import { readStyleLock } from '../../storyboard.mjs';
import { readJson, writeJson } from '../../fsafe.mjs';
import { flagOf } from '../../helpers.mjs';
import { definePipeline, runPipeline, waivePipelineSync } from '../run.mjs';
import { withOutputs } from '../outputs.mjs';
import { classBudgets } from './budgets.mjs';
import { catalogOfChange } from './catalog.mjs';
import { evidenceOf } from './evidence.mjs';
import { styleRules } from './style.mjs';
import { DNA_REL } from '../../style-dna.mjs';

const STAGING = 'assets/staging/';
const lastFile = (root) => path.join(root, '.studio', 'gates', 'asset-last.json');
const stateRoot = (root) => (root === REPO_ROOT ? null : root);
const say = (list) => list.map((p) => `${p.check} ${p.file}: ${p.why}`).join('; ');
const some = (c) => (c.list?.length ? true : 'no asset file in the change');
/** The files that ship (a preview is the studio's own picture of one, a .bin is part of its .gltf). */
const shipped = (c) => c.list.filter((f) => !isPreview(f) && path.extname(f).toLowerCase() !== '.bin');

/** A stage's answer from the problems it found, which are also kept for the text people read. */
function found(c, problems, more = {}) {
  c.problems.push(...problems);
  return { ok: !problems.length, why: say(problems), ...more };
}

/**
 * The changed asset files. assets/staging/ is work in progress that has no ledger row yet: it is judged for a task on the
 * asset track and in a game that declares its asset paths, and left alone for any other task (as check-assets.mjs does).
 */
function selectFiles(c) {
  const all = changedAssetFiles(c.root, c.cfg, { files: c.files, base: c.base });
  if (!c.task || c.cfg.declared) return all;
  const track = readRecentEvents(20000).filter((e) => e.type === 'task.added' && e.task === c.task).pop()?.meta?.track;
  return track === 'asset' ? all : all.filter((f) => !f.startsWith(STAGING));
}

function checkLock(c) {
  const { lookRubricId, frames, missingFiles } = c.lock;
  const fix = 'put the locked frame back (git checkout), or have the look locked again';
  return found(c, missingFiles.map((file) => ({ check: 'style-lock', file, why: 'a frame of the style lock is gone', fix })), {
    data: { id: lookRubricId, frames: frames.length },
    ...(lookRubricId ? {} : { warn: 'the style lock has frames and no id: no asset can be held to it' }) });
}

function checkIntake(c) {
  const waivers = loadAssetWaivers(c.root);
  const problems = [];
  const warn = [];
  for (const file of shipped(c)) {
    const abs = path.join(c.root, file);
    const o = { root: c.root, relPath: file, waivers };
    const row = c.rows.get(file);
    const v = row ? intakeVerdict(row, abs, o)
      : { problems: validateAssetIntake(abs, o).violations.map((x) => `failed intake (${x.rule}): ${x.detail}`), unchecked: '' };
    const fix = `export the file again so that it meets the rule; npm run asset -- intake ${file} checks it alone`;
    problems.push(...v.problems.map((why) => ({ check: 'intake', file, why, fix })));
    if (v.unchecked) warn.push(`${file}: not intake-checked (${v.unchecked})`);
  }
  c.notes.push(...warn);
  return found(c, problems, { warn, data: { files: shipped(c) } });
}

/** What each file may weigh as the class of asset it is (budgets.mjs). */
function checkBudgets(c) {
  const { problems, warn, data } = classBudgets(shipped(c), c);
  c.notes.push(...warn);
  return found(c, problems, { warn, data });
}

/** The colours against the game's style DNA; it refuses only when visual.styleDna is "enforce". */
function checkStyle(c) {
  const { problems, warn, data } = styleRules(shipped(c), c);
  c.notes.push(...warn);
  return found(c, problems, { warn, data });
}

async function checkGate(c) {
  const { root, task, base, roundTrip, env, log } = c;
  const g = await runAssetGate({ root, files: c.list, task, base, roundTrip, env, log });
  c.gate = g;
  const data = { status: g.status, notes: g.notes, failures: g.failures.map(({ check, file, why }) => ({ check, file, why })) };
  const r = found(c, g.failures, { data });
  return g.status === 'busy' ? { ...r, ok: false, why: [`busy: ${g.why}`, r.why].filter(Boolean).join('; ') } : r;
}

function checkEvidence(c) {
  const assets = shipped(c).filter((f) => c.rows.has(f))
    .map((f) => evidenceOf(f, { root: c.root, row: c.rows.get(f), lock: c.lock, gate: c.gate, cfg: c.cfg }));
  const names = (a) => a.missing.map((m) => m.field).join(', ');
  const warn = assets.filter((a) => a.legacy && a.missing.length).map((a) => `${a.file}: no evidence recorded (${names(a)})`);
  c.notes.push(...warn);
  const problems = assets.filter((a) => !a.legacy).flatMap((a) => a.missing
    .map((m) => ({ check: 'evidence', file: a.file, why: `no ${m.field}: ${m.why}`, fix: m.fix })));
  const kept = assets.map(({ missing, ...a }) => ({ ...a, missing: missing.map((m) => m.field) }));
  return found(c, problems, { warn, data: { assets: kept } });
}

/** The engine project's art files in the change against the asset catalog. They are found apart from the select stage's. */
function checkCatalog(c) {
  const { problems, warn, data } = c.catalog;
  c.notes.push(...warn);
  return found(c, problems, { warn, data });
}

const pipeline = definePipeline({ domain: 'asset', collect: true, stages: withOutputs('asset', [
  { id: 'select', applies: (c) => { c.list = selectFiles(c); return some(c); }, run: (c) => ({ ok: true, data: { files: c.list } }) },
  { id: 'style-lock', run: checkLock,
    applies: (c) => {
      c.lock = readStyleLock(c.root);
      return c.lock.frames.length ? some(c) : 'no style lock is set';
    } },
  { id: 'intake', applies: some, run: checkIntake },
  { id: 'class-budgets', applies: some, run: checkBudgets },
  { id: 'style', run: checkStyle, applies: (c) => (fs.existsSync(path.join(c.root, DNA_REL)) ? some(c) : 'no style DNA is set') },
  { id: 'gate', applies: some, run: checkGate },
  { id: 'evidence', applies: some, run: checkEvidence },
  { id: 'catalog', run: checkCatalog,
    applies: (c) => {
      c.catalog = catalogOfChange(c);
      return c.catalog.skip || true;
    } },
], (c) => (some(c) === true ? shipped(c) : [])) });

/** The run in the shape asset-gate.mjs prints, with the problems of every stage. */
function resultOf(c, r) {
  const threw = r.stages.filter((s) => s.status === 'error').map((s) => ({ check: s.id, file: '(the check itself)', why: s.why,
    fix: 'the check broke, not the asset: run node harness/pipelines/asset/core.mjs with the same files and report what it prints' }));
  const failures = [...c.problems, ...threw];
  const g = c.gate || {};
  const status = failures.length ? 'fail' : r.verdict === 'skipped' ? 'skipped' : g.status === 'busy' ? 'busy' : 'pass';
  const notes = [...(g.notes || []), ...c.notes, ...(r.recordError ? [`the record was not written: ${r.recordError}`] : [])];
  return { status, ok: status === 'pass' || status === 'skipped', ...(g.why ? { why: g.why } : {}), files: c.list || [], failures, notes,
    steamDisclosure: g.steamDisclosure || [], review: g.review || { required: false, items: [], pending: [] },
    ...(c.task ? { task: c.task } : {}), at: new Date().toISOString(), pipeline: { verdict: r.verdict, file: r.file, stages: r.stages } };
}

/**
 * Judges a change's asset files: asset-gate.mjs's result shape, with { pipeline: { verdict, file, stages } }.
 * checkOnly: no record and no event (a quick check never replaces a real verdict); the same without a task.
 */
export async function runAssetPipeline({ root = REPO_ROOT, files = null, task = null, base = null, roundTrip = true, checkOnly = false,
  env = process.env, log = () => {} } = {}) {
  const cfg = assetConfig(root);
  const c = { root, files, task, base, roundTrip, env, log, cfg, rows: manifestRows(root, cfg), problems: [], notes: [], gate: null };
  const r = await runPipeline(pipeline, c, { key: task, root: stateRoot(root), checkOnly: checkOnly || !task,
    by: env.STUDIO_LOCK_OWNER || 'harness' });
  const res = resultOf(c, r);
  if (res.status !== 'skipped') {
    try { writeJson(lastFile(root), res); } catch (err) { log(`[asset-gate] ${lastFile(root)} was not written: ${err.message}`); }
  }
  return res;
}

/** The result of the run this task made at or after `since` (ms), or null. */
export function lastAssetRun(task, since, root = REPO_ROOT) {
  const res = readJson(lastFile(root), null);
  return res?.task === task && Date.parse(res.at) >= since ? res : null;
}

/**
 * A forced done: the finished check run `res` becomes the task's record, and a red in it (a look still due too) is waived
 * only by o.approval (run.mjs waivePipelineSync). The checks are not run again.
 */
export function waiveAssetRun(res, o) {
  const pending = res.review?.pending || [];
  const rows = [...(res.pipeline?.stages || []), ...(res.review?.required ? [{ id: 'look-review', status: pending.length ? 'fail' : 'pass',
    why: pending.length ? `nobody has passed the look of ${pending.join(', ')}` : '' }] : [])];
  const again = (s) => ({ ok: s.status === 'pass', why: s.why, data: s.data,
    warn: [...(s.warn || []), ...(s.id === 'gate' ? ['the round trip does not run on a forced done'] : [])] });
  const replay = definePipeline({ domain: 'asset', collect: true,
    stages: rows.map((s) => ({ id: s.id, applies: () => (['skip', 'not-run'].includes(s.status) ? s.why : true), run: () => again(s) })) });
  return waivePipelineSync(replay, { task: o.key }, o);
}

/** The command. Returns its exit code. */
export async function main(argv = process.argv.slice(2)) {
  const flag = flagOf(argv);
  const files = flag('files') ? flag('files').split(',').filter(Boolean) : null;
  const quick = argv.includes('--no-round-trip');
  const res = await runAssetPipeline({ files, task: flag('task'), base: flag('base'), roundTrip: !quick, checkOnly: quick,
    log: (m) => console.error(m) });
  console.log(argv.includes('--json') ? JSON.stringify(res) : assetGateText(res));
  return res.status === 'busy' ? 3 : res.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (err) => { console.error(err); process.exitCode = 1; });
}
