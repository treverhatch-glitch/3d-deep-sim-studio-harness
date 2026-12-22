#!/usr/bin/env node
/**
 * qa/verify-pipe-visual.mjs — the visual pipeline after a landing (harness/pipelines/visual-qa): when it applies, that the
 * budgets and golden frames are judged on the pictures of the landed build and not at the verdict before them, and what
 * each red does. The player is a stand-in; the whole way from a real train is qa/pipeline-probes/visual-qa.mjs.
 *   node qa/verify-pipe-visual.mjs [--root <checkout>]      exit 0 only when every check passes
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { landStudio, putPlayer, until } from './pipeline-probes/visual-qa.mjs';

const at = process.argv.indexOf('--root');
const ROOT = at > 0 ? path.resolve(process.argv[at + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-visual-'));
process.env.AGENT_EVENTS_FILE = path.join(TMP, 'events.jsonl');
process.env.STUDIO_TEST_LIVE_MEM = JSON.stringify({ freeGb: 64, commitUsedGb: 10, commitLimitGb: 128 });
const imp = (rel) => import(pathToFileURL(path.join(ROOT, 'harness', rel)).href);
const J = (x) => JSON.stringify(x);
let n = 0;
let passed = 0;
async function check(id, what, fn) {
  n += 1;
  let ok = false;
  let detail = '';
  try { [ok, detail] = await fn(); } catch (err) { detail = err.stack; }
  if (ok) passed += 1;
  console.log(ok ? `PASS ${id}: ${what}` : `FAIL ${id}: ${what} -> ${String(typeof detail === 'string' ? detail : J(detail)).slice(0, 1800)}`);
}

const l = landStudio(ROOT);
const BUDGET = { default: { drawCalls: 500 } };
let made = 0;
/** A studio root of its own with one build; the engine repo is the shared one, its landed commit is l.head. */
function studio({ game = {}, how = {}, info = null, build = true } = {}) {
  const root = path.join(TMP, `s${made += 1}`);
  const builds = path.join(root, 'builds');
  const put = (rel, v) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), typeof v === 'string' ? v : J(v));
  };
  put('studio/game.json', { ...game, engines: { unity: { builds: { dir: builds } } } });
  put('studio/world/visual-presets.json', fs.readFileSync(path.join(ROOT, 'studio', 'world', 'visual-presets.json'), 'utf8'));
  if (build) putPlayer(ROOT, path.join(builds, 'gate-1'), how, info);
  const starts = () => {
    const f = path.join(builds, 'gate-1', 'starts.jsonl');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((x) => JSON.parse(x)) : [];
  };
  return { root, put, starts, has: (rel) => fs.existsSync(path.join(root, rel)) };
}
const request = (more = {}) => ({ adapter: 'unity', project: '', repo: l.repo, to: l.head, verdict: 'green', lanes: [{ task: 'T-1' }],
  graphics: ['Assets/Art/hull.mat'], sound: [], ...more });
async function visual(s, req = {}, more = {}) {
  const { runVisual } = await imp('pipelines/visual-qa/core.mjs');
  const [alerts, filed] = [[], []];
  const addTask = (t) => { filed.push(t); return { id: `T-${100 + filed.length}` }; };
  const deps = { alert: (...a) => alerts.push(a[4]), tasks: { addTask }, ...more.deps };
  const r = await runVisual(request(req), { root: s.root, engine: 'unity', train: 'tr-1', out: path.join(s.root, 'out'), ...more, deps });
  const by = (k) => Object.fromEntries(r.stages.map((x) => [x.id, x[k]]));
  return { ...r, alerts, filed, at: by('status'), why: by('why'), data: by('data'), warn: by('warn') };
}
const judged = (s, pass) => {
  s.put('judge.json', { scores: { hall: { score: pass ? 9 : 2 } }, asserts: [{ name: 'hall scores at least 6', pass }] });
  return path.join(s.root, 'judge.json');
};
const golden = (s, preset) => path.join(s.root, '.studio', 'visual', 'golden', preset, `${preset}.png`);
const PENDING = '.studio/engine/unity-after-land/pending.json';

async function applies() {
  const al = await imp('after-land.mjs');
  const start = (s, paths, more = {}) => {
    let spawned = 0;
    const spawn = () => { spawned += 1; return { pid: 1, unref() {} }; };
    const r = al.afterLandStart({ root: s.root, engine: 'unity', train: 'tr-1', tasks: ['T-1'], to: l.head, repo: l.repo,
      deps: { paths, spawn }, ...more });
    return { r, spawned, pending: s.has(PENDING) ? JSON.parse(fs.readFileSync(path.join(s.root, PENDING), 'utf8')) : null };
  };
  await check('APPLIES-1', 'no setting: a changed material of a Unity project starts it; code, a test picture, another repo and postLand false do not', () => {
    const pic = start(studio(), ['Assets/Art/hull.mat']);
    const code = start(studio(), ['Assets/Game/Rules.cs', 'Assets/Tests/shot.png', 'Assets/Editor/icon.png']);
    const other = start(studio(), ['art/a.png'], { repo: TMP });
    const s = studio({ game: { visual: { postLand: false } } });
    const off = start(s, ['Assets/Art/hull.mat']);
    return [pic.r.started && pic.pending.visual?.graphics.join() === 'Assets/Art/hull.mat' && pic.pending.visual.verdict === 'green'
      && [code, other, off].every((x) => x.r.why === 'none configured' && !x.pending && !x.spawned) && !s.has('.studio'), { pic, code, other, off }];
  });
  await check('APPLIES-2', 'a landing that waits keeps its lanes, files and steps when a newer one replaces it; a red one gives no lane', () => {
    const s = studio();
    s.put('.studio/engine/unity-after-land/running.json', { pid: process.pid, step: 'x' });
    const wait = (visualReq, steps) => s.put(PENDING, { train: 'tr-0', tasks: ['T-0'], steps, visual: request({ lanes: [{ task: 'T-0' }], ...visualReq }) });
    wait({ sound: ['Assets/Audio/a.wav'] }, ['day']);
    const none = start(s, ['Assets/Game/Rules.cs']);
    const two = start(s, ['Assets/Art/b.mat']).pending;
    wait({ verdict: 'red' }, []);
    const red = start(s, ['Assets/Art/b.mat']).pending;
    return [none.pending.train === 'tr-0' && two.visual.lanes.map((x) => x.task).join() === 'T-0,T-1' && two.steps.join() === 'day'
      && two.visual.graphics.length === 2 && two.visual.sound.length === 1 && red.visual.lanes.map((x) => x.task).join() === 'T-1', { two, none, red }];
  });
  await check('APPLIES-3', 'a landing still waiting for its check is "none"; at run time it is green once verified and red once reverted', async () => {
    const s = studio();
    const { verdictAtRun } = await imp('pipelines/visual-qa/request.mjs');
    const state = (v) => s.put('.studio/engine/unity-post-land.json', v);
    const now = () => verdictAtRun({ root: s.root, engine: 'unity', verdict: 'none', lanes: [{ task: 'T-1' }] });
    state({ entries: [{ train: 'tr-1', lanes: [{ task: 'T-1' }] }] });
    const seen = [start(s, ['Assets/Art/hull.mat']).pending.visual.verdict, now()];
    state({ entries: [], history: [{ kind: 'verified', lanes: ['T-1'] }] });
    seen.push(now());
    state({ entries: [], history: [{ kind: 'reverted', task: 'T-1' }] });
    seen.push(now());
    return [seen.join() === 'none,none,green,red', seen];
  });
}

async function verdictStep() {
  await check('VERDICT-1', 'the post-land verdict judges no budget (its pictures do not exist yet); green blesses what waited, red drops it', async () => {
    const { afterPostVerdict } = await imp('visual-post.mjs');
    const { stageFrames, saveQueue, readQueue } = await imp('visual-golden.mjs');
    const s = studio({ game: { visual: { budgets: BUDGET } } });
    s.put('.studio/gates/unity-visual-capture.json', { commit: l.head, tier: 'full', presets: [{ preset: 'a', drawCalls: 9000 }] });
    s.put('a.png', 'new');
    const call = (verdict) => {
      const files = stageFrames(s.root, 'T-1', 'a', [path.join(s.root, 'a.png')]);
      saveQueue(s.root, { items: [{ lane: 'T-1', preset: 'a', files, rubric: 'look' }] });
      return afterPostVerdict({ root: s.root, engine: 'unity', commit: l.head, lanes: [{ task: 'T-1' }], st: { entries: [] }, verdict,
        deps: { emit: () => {}, spool: () => {} } });
    };
    const green = await call('green');
    const red = await call('red');
    return [!green.problems.length && green.blessed.length === 1 && fs.existsSync(golden(s, 'a')) && !red.problems.length
      && red.dropped.length === 1 && !readQueue(s.root).items.length, { green, red }];
  });
  await check('VERDICT-2', 'the tour gets the landing\'s lane records and the verdict: green from a green check, red after a red one', async () => {
    const m = await imp('post-land-schedule.mjs');
    const got = [];
    const st = { entries: [{ train: 't', from: 'a', lanes: [{ task: 'T-1', lookRubricId: 'look' }] }] };
    const a = { root: TMP, engine: 'unity', repo: l.repo, st, tip: l.head, id: 'x', env: {}, log: () => {},
      deps: { afterLandStart: (x) => { got.push(x); return { started: true }; } } };
    await m.startTour(a);
    await m.redBuildAndTour({ ...a, cfg: {}, first: { build: 'pass' }, runs: [] });
    return [got.map((x) => x.verdict).join() === 'green,red' && got[0].lanes[0].lookRubricId === 'look' && got[0].tasks.join() === 'T-1', got];
  });
}

async function stages() {
  await check('STAGE-1', 'the budgets are judged on the tour of this landing, not an older report: red, named, an alert, nothing blessed', async () => {
    const s = studio({ game: { visual: { budgets: { default: { drawCalls: 50 } }, lookRubricId: 'look' } } });
    s.put('.studio/gates/unity-visual-capture.json', { commit: 'f'.repeat(40), tier: 'full', presets: [{ preset: 'old', drawCalls: 1 }] });
    const r = await visual(s, {}, { judgeResults: judged(s, true) });
    return [r.at.tour === 'pass' && r.at.budgets === 'fail' && /draw calls 90 is over its budget 50/.test(r.why.budgets) && r.at.bless === 'not-run'
      && /budgets:/.test(r.alerts[0]) && !fs.existsSync(golden(s, 'hero-closeup-day')) && r.file.endsWith('tr-1.json'), r];
  });
  await check('STAGE-2', 'within budget and passed by the judge the frames become the golden ones; with a red check they do not', async () => {
    const [s, t] = [0, 0].map(() => studio({ game: { visual: { budgets: BUDGET, lookRubricId: 'look' } } }));
    const r = await visual(s, {}, { judgeResults: judged(s, true) });
    const red = await visual(t, { verdict: 'red' }, { judgeResults: judged(t, true) });
    const same = fs.readFileSync(golden(s, 'hero-closeup-day')).equals(fs.readFileSync(path.join(s.root, 'out', 'hero-closeup-day.png')));
    return [r.ok && same && r.data.bless.blessed.length === 6 && red.at.bless === 'skip' && red.ok
      && !fs.existsSync(golden(t, 'hero-closeup-day')) && !r.alerts.length && !r.filed.length, { r, red }];
  });
  await check('STAGE-3', 'a frame that differs from its golden one is red until the judge passed the new look, which then replaces it', async () => {
    const s = studio({ game: { visual: { lookRubricId: 'look' } } });
    const list = 'studio/world/visual-presets.json';
    await visual(s, {}, { judgeResults: judged(s, true) });
    const old = fs.readFileSync(golden(s, 'ui-hud-and-menus'));
    const same = () => fs.readFileSync(golden(s, 'ui-hud-and-menus')).equals(old);
    // The stand-in draws by position in the list, so another order is another look of each preset.
    s.put(list, { presets: JSON.parse(fs.readFileSync(path.join(s.root, list), 'utf8')).presets.reverse() });
    const no = await visual(s);
    const kept = same();
    const yes = await visual(s, {}, { judgeResults: judged(s, true) });
    return [no.at.pixels === 'fail' && /golden diff.*not judged/.test(no.why.pixels) && no.at.bless === 'not-run' && kept
      && yes.at.pixels === 'pass' && yes.at.bless === 'pass' && !same(), { no: no.why, yes: yes.why, kept }];
  });
  await check('STAGE-4', 'an error-shader frame is red in pixels and rubric, is never blessed, and files one task with its figures', async () => {
    const s = studio({ how: { frames: 'magenta' }, game: { visual: { lookRubricId: 'look' } } });
    const r = await visual(s, {}, { judgeResults: judged(s, true) });
    const t = r.filed[0]?.meta.visualFix;
    return [r.at.pixels === 'fail' && r.at.bless === 'not-run' && r.at.rubric === 'fail' && r.filed.length === 1 && t.field === 'artifactAbsence'
      && t.score === 0 && t.preset === 'hero-closeup-night' && fs.existsSync(t.shot) && t.metrics.magentaPct > 0 && !/tr-1/.test(r.filed[0].title), r];
  });
  await check('STAGE-5', 'landed sound with no captured WAV is an alert, not a pass, also when no picture changed', async () => {
    const r = await visual(studio(), { graphics: [], sound: ['Assets/Audio/a.wav'] });
    return [!r.ok && r.at.tour === 'skip' && r.at.capture === 'fail' && /no captured WAV/.test(r.alerts[0]) && r.at.smoke === 'pass', r];
  });
}

async function edges() {
  await check('EDGE-1', 'no build: record fail with "no build", one alert, no task filed', async () => {
    const r = await visual(studio({ build: false }));
    return [!r.ok && r.failures.length === 1 && /^no build/.test(r.why.tour) && r.at.smoke === 'skip' && r.alerts.length === 1 && !r.filed.length, r];
  });
  await check('EDGE-2', 'a player whose project does not know the flags is never started, and the smoke says it was not tested', async () => {
    const s = studio();
    const r = await visual(s, { project: 'Packages/' });
    return [/no tour runner/.test(r.why.tour) && !s.starts().length && /not tested/.test(J(r.warn.smoke)), r];
  });
  await check('EDGE-3', 'unknown free RAM: refused by name, nothing started and no task filed', async () => {
    const s = studio();
    const r = await visual(s, {}, { deps: { player: { headroom: () => ({ availRamGb: null, commitHeadroomGb: null }) } } });
    return [/not started/.test(r.why.tour) && r.at.smoke === 'skip' && !s.starts().length && !r.filed.length && r.alerts.length === 1, r];
  });
  await check('EDGE-4', 'a 2D game is toured with its own camera, and a still picture is no frozen render there; in 3D it is', async () => {
    const flat = studio({ game: { dimension: '2d' }, how: { frames: 'frozen' } });
    const two = await visual(flat);
    const three = await visual(studio({ how: { frames: 'frozen' } }));
    const args = flat.starts()[0];
    return [two.ok && /shot-list-2d/.test(args[args.indexOf('-studioShotList') + 1]) && two.data.tour.presets === 3 && !three.ok
      && /frozen render/.test(three.why.pixels), { two, three }];
  });
  await check('EDGE-5', 'a studio\'s own capture report of this commit is used, and the tour is not run a second time', async () => {
    const s = studio({ game: { visual: { budgets: { default: { drawCalls: 50 } } } } });
    const { encodePng } = await imp('png.mjs');
    const rgba = new Uint8Array(64 * 36 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * 37) % 251));
    s.put('.studio/gates/unity-visual-capture.json', { commit: l.head, tier: 'full', presets: [{ preset: 'a', drawCalls: 60, frameFiles: ['a.png'] }] });
    fs.writeFileSync(path.join(s.root, '.studio', 'gates', 'a.png'), encodePng({ width: 64, height: 36, rgba }));
    const r = await visual(s);
    return [r.data.tour.from === 'visual.report' && r.at.budgets === 'fail' && s.starts().every((a) => !a.includes('-sliceShotTour')), r];
  });
}

const TICK = `import { twoPhaseTick } from './harness/two-phase-post.mjs';
const land = async () => ({ status: 'pass', text: '[post-land] green\\n', report: null, ms: 5 });
const schedule = { queue: [], priorityOf: () => null, isHeld: () => false, signal: () => {}, loadLadder: async () => ({}) };
const r = await twoPhaseTick({ root: process.cwd(), engine: 'unity', cfg: { twoPhase: { on: true, maxUnverified: 1 } },
  repo: process.argv[2], target: 'port/main', queued: 0, id: 'post-1', deps: { land, schedule }, refPrefix: 'unity-train/' });
console.log(JSON.stringify(r));
`;

/** The second way a landing ends: a post-land check that ran the deferred build. In the studio copy, with its real child. */
async function postLand() {
  await check('CHAIN-2', 'a green post-land check starts the pipeline in its own child, with the landing verified', async () => {
    putPlayer(ROOT, path.join(l.builds, 'gate-1'));
    const entry = { train: 'tr-0', at: new Date().toISOString(), from: l.base, to: l.head, deferred: ['build'],
      lanes: [{ task: 'T-901', head: l.head }], bisect: false };
    l.s.json('.studio/engine/unity-post-land.json', { entries: [entry], hold: null, verify: null, pending: null, playRestAck: true, history: [] });
    l.git('update-ref', 'refs/heads/port/main', l.head);
    l.s.write('drive-post.mjs', TICK);
    const out = l.s.node(['drive-post.mjs', l.repo], l.env);
    const rec = await until(() => l.record('post-1'), 60000);
    return [rec?.verdict === 'pass' && rec.stages[0].data.verdict === 'green' && rec.stages.find((x) => x.id === 'tour').status === 'pass',
      { out: out.text.slice(-900), rec }];
  });
}

try {
  for (const part of [applies, verdictStep, stages, edges, postLand]) await part();
} finally {
  l.end();
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
console.log(`PIPE-VISUAL verify summary: ${passed}/${n} PASS`);
process.exitCode = passed === n ? 0 : 1;
