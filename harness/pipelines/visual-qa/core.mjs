/**
 * harness/pipelines/visual-qa/core.mjs — the visual pipeline: what is looked at after a landing, in one order, once the
 * landed build exists (harness/after-land.mjs runPending calls it in its detached child; the train never waits for it).
 *   plan     which landed files can change the picture (request.mjs), and is there a build
 *   tour     the engine adapter's rendered tour, or the report a studio's own capture step wrote for this commit
 *   pixels   what the tour's validation found, golden frames included, and error-shader, black or frozen frames
 *   shots    those pictures kept, or why there are none (auto-shots.mjs)        budgets  harness/visual-budgets.mjs
 *   bless    harness/visual-post.mjs postLandVisual        capture  the captured mix        smoke    the player runs; perf: its cost
 *   rubric   six fields, 0 to 5 (harness/visual-rubric.mjs), in .studio/visual-report.json
 * Every stage whose needs hold runs, so one run names every red. A red is an alert and fix tasks; it holds no train.
 * The record is .studio/records/visual-qa/<train>.json. Engine-agnostic: an adapter runs the player.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../../fsafe.mjs';
import { short8 as short } from '../../helpers.mjs';
import { readStyleLock } from '../../storyboard.mjs';
import { alert, readState } from '../../two-phase-state.mjs';
import { checkVisualBudgets, presetsOf } from '../../visual-budgets.mjs';
import { judgeVerdict, postLandVisual, visualConfig } from '../../visual-post.mjs';
import { fileFixTasks, fixesOf, frameProblems, gradeTour, measureFrame, measureStyle, writeReport } from '../../visual-rubric.mjs';
import { captureAtLanding } from '../audio/core.mjs';
import { definePipeline, runPipeline } from '../run.mjs';
import { pipelineAdapters } from '../../engines/pipelines.mjs';
import { keepShots } from './auto-shots.mjs';
import { perfApplies, perfStage } from './perf-budgets.mjs';
import { isOf, reportFile, verdictAtRun } from './request.mjs';

/** Each engine's side of this pipeline, by name. */
export const visualAdapters = () => pipelineAdapters('visual');
const NO_TOUR = 'there are no pictures of this landing';
const toured = (c) => (c.report ? true : NO_TOUR);
const result = (problems, more = {}) => ({ ok: !problems.length, why: problems.slice(0, 12).join('; '), ...more });

/** A report this pipeline's own tour left behind (its pictures are beside this run's folder): a new run takes new ones. */
const madeHere = (c, report) => Boolean(report.outDir) && path.dirname(path.resolve(c.root, report.outDir)) === path.dirname(c.out);

/** The studio's own capture of this commit wins: the player is not started twice for one landing. */
function plan(c) {
  const file = reportFile(c.root, c.engine, c.cfg);
  const own = readJson(file, null);
  if (isOf(own, c.to) && !madeHere(c, own)) c.own = { report: own, reportDir: path.dirname(file) };
  const looks = c.graphics.length > 0 || !c.adapter;
  c.build = c.adapter ? c.adapter.buildOf(c) : {};
  const older = c.build.commit && !c.build.commit.startsWith(c.to) && !c.to.startsWith(c.build.commit);
  return { ok: true, data: { looks, graphics: c.graphics.length, sound: c.sound.length, verdict: c.verdict, build: c.build.dir || null },
    ...(older ? { warn: `the build is of ${short(c.build.commit)}, not of ${short(c.to)}` } : {}) };
}

function tour(c) {
  if (!c.own && !c.adapter) return { ok: false, why: 'no capture report of this commit was written (visual.report)' };
  if (!c.own && !c.build.player) return { ok: false, why: c.build.why };
  const r = c.own || c.adapter.tour(c);
  c.tour = r;
  Object.assign(c, { report: r.report || null, reportDir: r.reportDir || '' });
  return { ok: Boolean(r.report), why: r.why || '', data: { from: c.own ? 'visual.report' : 'tour', presets: presetsOf(r.report).length } };
}

/** The first frame file of each preset, measured. A file that cannot be read is a problem, not a throw. */
function framesOf(c, problems) {
  return presetsOf(c.report).flatMap((e) => {
    const file = path.resolve(c.reportDir, String(e.frameFiles?.[0] || ''));
    if (!e.frameFiles?.length) return [];
    try { return [{ preset: e.preset, file, framesAdvanced: e.framesAdvanced, facts: measureFrame(fs.readFileSync(file)) }]; } catch (err) {
      problems.push(`preset ${e.preset}: its frame could not be measured: ${err.message}`);
      return [];
    }
  });
}

/** A golden frame that differs is the new look when the final judge passed it, and then the bless replaces it. */
function pixels(c) {
  const golden = presetsOf(c.report).filter((e) => e.goldenDiff && !e.goldenDiff.ok).map((e) => `preset ${e.preset}: ${e.goldenDiff.why}`);
  const problems = (c.report.problems || []).filter((p) => !golden.includes(p));
  c.frames = framesOf(c, problems);
  problems.push(...frameProblems(c.frames, c).map((x) => x.why));
  const { passed, why } = judgeVerdict({ judgeResults: c.judgeResults });
  if (golden.length && !passed) problems.push(...golden.map((g) => `${g} (${why})`));
  return result(problems, golden.length && passed ? { warn: golden.map((g) => `${g}: the judge passed the new look`) } : {});
}

function budgets(c) {
  const b = checkVisualBudgets({ report: c.report, budgets: c.cfg.budgets, tier: c.report.tier });
  return result(b.problems, { warn: [...b.warnings, ...(b.skipped ? [b.skipped] : [])], data: { checked: b.checked.length } });
}

async function bless(c) {
  const lanes = c.lanes.map((l) => ({ ...(c.judgeResults ? { judgeResults: c.judgeResults } : {}), ...l }));
  const r = await postLandVisual({ root: c.root, engine: c.engine, commit: c.to, lanes, st: readState(c.root, c.engine), report: c.report,
    reportDir: c.reportDir, tier: c.report.tier, verdict: c.verdict, deps: c.deps.bless || {} });
  const broke = r.blockedBless.filter((x) => /^the bless failed/.test(x.why)).map((x) => `preset ${x.preset}: ${x.why}`);
  const waits = r.blockedBless.map((x) => `the bless of preset ${x.preset} from ${x.lane} waits: ${x.why}`);
  return result(broke, { warn: waits, data: { blessed: r.blessed.map((x) => x.preset), notBlessed: r.notBlessed } });
}

function capture(c) {
  const r = captureAtLanding({ root: c.root, files: c.sound });
  return { ok: r.ok, why: r.problems.join('; ') || r.why, data: { status: r.status, changed: r.changed.length } };
}

function smokeApplies(c) {
  if (!c.adapter) return 'no player of this engine can be started here';
  if (!c.build.player) return c.build.why;
  return c.tour?.kind === 'refused' ? `the player could not be started: ${c.tour.why}` : true;
}

function smoke(c) {
  c.smoke = c.adapter.smoke(c);
  if (c.smoke.skipped) return { ok: true, warn: `not tested: ${c.smoke.skipped}` };
  return result(c.smoke.checks.filter((x) => x.ok === false).map((x) => `${x.id}: ${x.why}`),
    { warn: c.smoke.warnings, data: { contract: c.smoke.contract, log: c.smoke.logPath, ...c.smoke.metrics } });
}

function rubric(c) {
  if (!c.frames.length) return { ok: false, why: 'the capture report names no frame that can be measured' };
  const lock = readStyleLock(c.root);
  const { style, skipped } = measureStyle(c.root, lock.frames);
  const judge = c.judgeResults ? { file: c.judgeResults, ...judgeVerdict({ judgeResults: c.judgeResults }) } : null;
  c.graded = gradeTour({ frames: c.frames, dimension: c.dimension, style, ui: c.smoke?.ui, rubric: c.rubric,
    meta: { engine: c.engine, commit: c.to, train: c.train, judge } });
  const fields = Object.entries(c.graded.fields);
  const low = fields.filter(([, f]) => f.ok === false).map(([k, f]) => `${k} ${f.score} of 5 on ${f.preset}: ${f.why}`);
  const unmeasured = fields.filter(([, f]) => f.score === null).map(([k, f]) => `${k}: ${f.why}`);
  return result(low, { warn: [...unmeasured, ...skipped.map((s) => `style frame not compared: ${s}`)],
    data: { file: writeReport(c.root, c.graded), scores: Object.fromEntries(fields.map(([k, f]) => [k, f.score])) } });
}

const pipeline = definePipeline({ domain: 'visual-qa', collect: true, stages: [
  { id: 'plan', run: plan },
  { id: 'tour', needs: ['plan'], run: tour, applies: (c) => c.graphics.length > 0 || !c.adapter || 'no landed file changes the picture' },
  { id: 'shots', needs: ['plan'], applies: (c) => c.graphics.length > 0 || 'no landed file changes the picture', run: keepShots },
  { id: 'pixels', needs: ['tour'], applies: toured, run: pixels },
  { id: 'budgets', needs: ['tour'], applies: toured, run: budgets },
  { id: 'bless', needs: ['tour', 'pixels', 'budgets'], run: bless,
    applies: (c) => (c.verdict === 'red' ? 'the post-land check is red: no golden frame is taken from it' : toured(c)) },
  { id: 'capture', run: capture, applies: (c) => c.sound.length > 0 || 'no landed file is a sound' },
  { id: 'smoke', needs: ['plan'], applies: smokeApplies, run: smoke },
  { id: 'perf', applies: perfApplies, run: perfStage },
  { id: 'rubric', needs: ['tour'], applies: toured, run: rubric },
] });

/** The alert and the fix tasks of a red run. A task that is already open is not filed again. */
async function follow(c, r) {
  if (r.ok) return { filed: [], notFiled: [] };
  const reds = r.failures.map((f) => `${f.stage}: ${f.why}`).join(' | ');
  const m = `visual QA after landing on ${short(c.to)}: ${reds}`.slice(0, 500);
  const meta = { tip: c.to, train: c.train, failed: r.failures.map((f) => f.stage) };
  (c.deps.alert || alert)(c.root, c.engine, 'visual', 'warn', m, meta, true);
  const tasks = await fileFixTasks({ root: c.root, engine: c.engine, fixes: fixesOf({ report: c.graded, smoke: c.smoke, train: c.train }),
    deps: c.deps.tasks || {} });
  for (const t of tasks.notFiled) process.stderr.write(`[visual-qa] fix task not filed: ${t}\n`);
  return tasks;
}

/**
 * The visual pipeline of one landing. request: request.mjs visualRequest's; out: this run's folder; judgeResults: the file
 * the final judge (harness/land-judge.mjs) wrote for this train, or null. { ok, verdict, stages, failures, file, tasks }.
 */
export async function runVisual(request, { root, engine, train, out, judgeResults = null, deps = {} }) {
  const adapter = visualAdapters()[request.adapter] || null;
  const c = { ...request, adapter, root, engine, train, out, judgeResults, deps, cfg: visualConfig(root),
    rubric: readJson(path.join(root, 'studio', 'game.json'), null)?.visual?.rubric || {}, dimension: adapter?.dimensionOf(root) || '3d',
    verdict: verdictAtRun({ root, engine, verdict: request.verdict, lanes: request.lanes }), report: null, frames: [] };
  const r = await runPipeline(pipeline, c, { key: train, root, by: `${engine}-after-land`, expected: true });
  return { ...r, tasks: await follow(c, r) };
}
