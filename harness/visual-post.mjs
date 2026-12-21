/**
 * harness/visual-post.mjs — visual QA after a landing (docs/TWO-PHASE-LANDING.md, "Visual QA after landing"), never
 * before: the budgets of a full capture (harness/visual-budgets.mjs), then the auto-bless of golden frames.
 * A graphics lane (one with a lookRubricId) whose look passed land-judge's judge (the results file it wrote: at least
 * one view scored, every assert passed) blesses the frames of the presets it captured, but only once no other
 * unverified landing touches that preset and its own post-land verdict is green; until then the bless waits in a queue
 * and is tried again at each verdict. A red verdict drops what waits. Each bless is an event (visual.golden.blessed)
 * and an annotation row on the lane. Settings: studio/game.json visual { postLand, autoBless, budgets, goldenDir, report }.
 *   node harness/visual-post.mjs unbless <preset>     restore the goldens the last bless of <preset> replaced
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './fsafe.mjs';
import { unverifiedLanes } from './two-phase-state.mjs';
import { readResults } from './land-results.mjs';
import { checkVisualBudgets, presetsOf } from './visual-budgets.mjs';
import { blessFrames, readQueue, saveQueue, stageFrames, unstage, unbless as unblessPreset } from './visual-golden.mjs';
import { readStyleLock } from './storyboard.mjs';

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
export const REPORT_DEFAULT = path.join('.studio', 'gates', '{engine}-visual-capture.json');

/** studio/game.json visual, with its defaults: every switch on unless it is false. */
export function visualConfig(root) {
  const v = readJson(path.join(root, 'studio', 'game.json'), null)?.visual;
  const o = isObj(v) ? v : {};
  const sl = root ? readStyleLock(root) : { lookRubricId: null, frames: [], valid: false };
  return {
    postLand: o.postLand !== false,
    autoBless: o.autoBless !== false,
    budgets: isObj(o.budgets) ? o.budgets : {},
    goldenDir: typeof o.goldenDir === 'string' ? o.goldenDir : '',
    report: typeof o.report === 'string' && o.report.trim() ? o.report.trim() : REPORT_DEFAULT,
    lookRubricId: sl.lookRubricId,
    styleLockFrames: sl.frames.map((f) => f.file).filter(Boolean),
  };
}

/** land-judge's verdict on a lane's look: { passed, why }. lane.judge (its results data) or lane.judgeResults (the file). */
export function judgeVerdict(lane) {
  let data = isObj(lane?.judge) ? lane.judge : null;
  if (!data && typeof lane?.judgeResults === 'string') {
    const r = readResults(lane.judgeResults);
    if (!r.ok) return { passed: false, why: r.bad ? `its judge results are unreadable: ${r.bad}` : 'its look was not judged' };
    data = r.data;
  }
  if (!data) return { passed: false, why: 'its look was not judged' };
  const scored = Object.keys(isObj(data.scores) ? data.scores : {}).length;
  const failed = (Array.isArray(data.asserts) ? data.asserts : []).filter((a) => a?.pass !== true);
  if (!scored) return { passed: false, why: 'its judge scored no view' };
  if (failed.length) return { passed: false, why: `its judge failed: ${failed.slice(0, 3).map((a) => a.name).join('; ')}` };
  return { passed: true, why: '' };
}

/** Does a landing touch a preset? Its `presets` list when it has one; a landing that names none touches every preset. */
const touches = (lane, preset) => !Array.isArray(lane?.presets) || lane.presets.includes(preset);

/** The new blesses this verdict's lanes ask for: { items, notBlessed }. Frames are copied into the queue's folder. */
function newBlesses({ root, cfg, lanes, entries, reportDir, budgetsOk, tier, commit, deps }) {
  const items = [];
  const notBlessed = [];
  for (const lane of lanes) {
    const rubric = deps.rubricOf ? deps.rubricOf(lane) : (lane.lookRubricId || cfg?.lookRubricId || null);
    if (!rubric) continue;
    const no = (why) => notBlessed.push({ lane: lane.task, why });
    if (tier !== 'full') { no('not a full capture: no golden frame is taken from it'); continue; }
    if (!budgetsOk) { no('the capture is over its budgets'); continue; }
    const j = deps.judgeOf ? deps.judgeOf(lane) : judgeVerdict(lane);
    if (!j.passed) { no(j.why); continue; }
    for (const e of entries.filter((x) => touches(lane, x.preset))) {
      const files = (Array.isArray(e.frameFiles) ? e.frameFiles : []).map((f) => path.resolve(reportDir, String(f)));
      const missing = files.filter((f) => !fs.existsSync(f));
      if (!files.length || missing.length) {
        no(`preset ${e.preset}: ${files.length ? `frame ${path.basename(missing[0])} is missing` : 'the report lists no frame file'}`);
        continue;
      }
      const staged = stageFrames(root, lane.task, e.preset, files);
      items.push({ lane: lane.task, preset: e.preset, rubric, commit, files: staged, verified: false, at: new Date().toISOString() });
    }
  }
  return { items, notBlessed };
}

/** One bless: the goldens, the event and the annotation row. */
async function doBless({ root, cfg, item, commit, deps }) {
  const b = blessFrames({ root, preset: item.preset, files: item.files, goldenDir: cfg.goldenDir, lane: item.lane, commit });
  const text = `auto-bless: ${b.frames.length} golden frame(s) of preset ${item.preset} from ${item.lane} (look rubric ${item.rubric})`;
  const meta = { lane: item.lane, preset: item.preset, frames: b.frames, rubric: item.rubric, commit };
  const emit = deps.emit || (await import('./event.mjs')).emitEvent;
  const ev = { type: 'visual.golden.blessed', agent: 'visual-post', task: item.lane, status: 'ok', msg: text, meta };
  try { emit(ev); } catch { /* the row stands */ }
  const spool = deps.spool || (await import('./stats/spool.mjs')).spool;
  spool(root, 'annotations', { target_kind: 'lane', target_id: item.lane, tag: 'auto_bless', text: text.slice(0, 300), by: 'visual-post' });
  unstage(root, item);
  return { ...meta, dir: b.dir };
}

/** The auto-bless rule over the queue and this verdict's new blesses: { blessed, blockedBless, dropped, notBlessed }. */
async function autoBless(c) {
  const { root, cfg, lanes, st, verdict, commit, deps } = c;
  const q = readQueue(root);
  const out = { blessed: [], blockedBless: [], dropped: [], notBlessed: [] };
  if (verdict === 'red') {
    for (const it of q.items) { unstage(root, it); out.dropped.push({ lane: it.lane, preset: it.preset, why: 'a red post-land verdict' }); }
    saveQueue(root, { items: [] });
    return out;
  }
  if (!cfg.autoBless) {
    for (const l of lanes.filter((x) => x.lookRubricId)) out.notBlessed.push({ lane: l.task, why: 'visual.autoBless is false' });
    return out;
  }
  const fresh = newBlesses(c);
  out.notBlessed = fresh.notBlessed;
  const key = (x) => `${x.lane}\n${x.preset}`;
  const items = [...q.items.filter((x) => !fresh.items.some((y) => key(y) === key(x))), ...fresh.items];
  const green = new Set(verdict === 'green' ? lanes.map((l) => l.task) : []);
  const keep = [];
  for (const it of items) {
    if (green.has(it.lane)) it.verified = true;
    const others = unverifiedLanes(st).filter((l) => l.task !== it.lane && !green.has(l.task) && touches(l, it.preset));
    const names = others.map((l) => l.task).slice(0, 5).join(', ');
    const why = !it.verified ? `${it.lane} is not verified after landing yet`
      : others.length ? `${others.length} unverified landing(s) touch preset ${it.preset}: ${names}` : '';
    if (why) { keep.push(it); out.blockedBless.push({ lane: it.lane, preset: it.preset, queued: true, why }); continue; }
    try { out.blessed.push(await doBless({ root, cfg, item: it, commit, deps })); } catch (e) {
      keep.push(it);
      const why = `the bless failed: ${String(e?.message || e).slice(0, 160)}`;
      out.blockedBless.push({ lane: it.lane, preset: it.preset, queued: true, why });
    }
  }
  saveQueue(root, { items: keep });
  return out;
}

/** The capture report: an object, or the JSON file a path names (studio root relative), or null. */
function reportOf(root, report) {
  if (isObj(report)) return { report, dir: root };
  if (typeof report !== 'string' || !report) return { report: null, dir: root };
  const f = path.resolve(root, report);
  return { report: readJson(f, null), dir: path.dirname(f) };
}

/**
 * The post-land visual step, after a landing only: a call with no landed commit is refused. verdict: this run's
 * post-land verdict (green, red, or none when the landing is not checked yet). tier: "full" for a FullVisual capture.
 * { ok, problems, warnings, checked, blessed, blockedBless, dropped, notBlessed } (refused: true when pre-land).
 */
export async function postLandVisual({ root, engine = '', commit, lanes = [], st = {}, tp = null, report = null, reportDir = '',
  tier = '', verdict = 'none', deps = {} } = {}) {
  const empty = { problems: [], warnings: [], checked: [], blessed: [], blockedBless: [], dropped: [], notBlessed: [] };
  const cfg = visualConfig(root);
  if (!cfg.postLand) return { ok: true, skipped: 'visual.postLand is false', ...empty };
  if (typeof commit !== 'string' || !commit.trim()) {
    const why = 'the post-land visual step runs only after a landing: no landed commit was given, so this pre-land call is refused';
    return { ok: false, refused: true, ...empty, problems: [why] };
  }
  const got = reportOf(root, report);
  let rep = got.report;
  const warnings = [];
  const rc = String(rep?.commit || '');
  if (rc && !rc.startsWith(commit) && !commit.startsWith(rc)) {
    warnings.push(`the capture report is for ${rc.slice(0, 8)}, not ${commit.slice(0, 8)}: it is not used`);
    rep = null;
  }
  const b = checkVisualBudgets({ report: rep, budgets: cfg.budgets, tier });
  const entries = presetsOf(rep).filter((e) => e.preset);
  const bless = await autoBless({ root, cfg, lanes, st, verdict, commit, entries, reportDir: reportDir || got.dir, budgetsOk: b.ok,
    tier, deps, tp, engine });
  return { ok: b.ok, ...(b.skipped ? { skipped: b.skipped } : {}), problems: b.problems, warnings: [...warnings, ...b.warnings],
    checked: b.checked, ...bless };
}

/**
 * The call the two-phase post-land check makes after each verdict. Reads the capture report visual.report names
 * ({engine} filled in); its tier is the report's own `tier` unless given. Never throws; logs one line per finding.
 */
export async function afterPostVerdict({ root, engine, commit, lanes = [], st, tp, verdict, tier = null, log = () => {}, deps = {} }) {
  try {
    const cfg = visualConfig(root);
    const file = cfg.report.replace(/\{engine\}/g, engine || 'engine');
    const rep = readJson(path.resolve(root, file), null);
    const r = await postLandVisual({ root, engine, commit, lanes, st, tp, report: rep, reportDir: path.dirname(path.resolve(root, file)),
      tier: tier || rep?.tier || '', verdict, deps });
    for (const p of r.problems) log(`visual budgets: ${p}`);
    for (const x of r.blessed) log(`visual: preset ${x.preset} golden frames blessed from ${x.lane}`);
    for (const x of r.blockedBless) log(`visual: the bless of preset ${x.preset} from ${x.lane} waits: ${x.why}`);
    for (const x of r.dropped) log(`visual: the queued bless of preset ${x.preset} from ${x.lane} is dropped (${x.why})`);
    return r;
  } catch (e) {
    log(`visual: the post-land visual step did not run: ${String(e?.message || e).slice(0, 200)}`);
    return { ok: false, error: String(e?.message || e), problems: [`the post-land visual step did not run: ${e?.message || e}`] };
  }
}

/** Undo the last bless of a preset (its .prev goldens back). */
export function unbless({ root, preset }) {
  return unblessPreset({ root, preset, goldenDir: visualConfig(root).goldenDir });
}

function main() {
  const [cmd, preset] = process.argv.slice(2);
  if (cmd !== 'unbless' || !preset) { console.error('usage: node harness/visual-post.mjs unbless <preset>'); process.exit(2); }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const r = unbless({ root, preset });
  console.log(JSON.stringify(r));
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
