// W3 visual QA after landing: the budgets of a full capture (W3-1), the auto-bless of golden frames (W3-2) and the
// walkable reachability gate (W3-3). Pure, or stand-in files under tmpRoot; no engine, no network.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BUDGETS = { default: { p95FrameMs: 20, drawCalls: 2000, textureVramMB: 1024 } };

/** A grid nav file: cols x rows of 1 m cells, `blocked(i, j)` walls; one spawn at the west end, a must goal mid-way. */
function gridNav(cols, rows, blocked) {
  const cells = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) cells.push(blocked(i, j) ? 0 : 1);
  const runs = [];
  let want = 0; let n = 0;
  for (const c of cells) { if (c === want) n++; else { runs.push(n); want = c; n = 1; } }
  runs.push(n);
  return { agent: { radius: 0.4 }, grid: { cols, rows, cell: 1, origin: [0, 0, 0], walkable: runs.join(',') },
    points: { spawns: [{ name: 'start', pos: [0.5, 0, 2.5] }], goals: [{ name: 'mid', pos: [5.5, 0, 2.5] }] } };
}

async function w3budgets({ dir, report }) {
  const { checkVisualBudgets, p95 } = await import(pathToFileURL(path.join(dir, 'harness', 'visual-budgets.mjs')).href);
  const rep = (high) => ({ tier: 'full', presets: [{ preset: 'high', frames: [{ ms: 10 }], drawCalls: 100, textureVramMB: 500, ...high }] });
  const spike = checkVisualBudgets({ report: rep({ textureVramMB: 1500 }), budgets: BUDGETS, tier: 'full' });
  const p = spike.problems.join(' | ');
  report('W3-1: a texture-VRAM spike over the preset budget fails closed, naming preset, measured and budget',
    !spike.ok && /high/.test(p) && /1500/.test(p) && /1024/.test(p), p);
  const fine = checkVisualBudgets({ report: rep({}), budgets: BUDGETS, tier: 'full' });
  report('W3-1: the same report within budget passes', fine.ok && fine.checked.length === 3, JSON.stringify(fine));
  const ms = Array.from({ length: 20 }, (_, k) => k + 1);
  const frames = ms.map((x) => ({ ms: x }));
  const exact = p95(ms) === 19 && p95([5, 1, 3]) === 5;
  const over = checkVisualBudgets({ report: rep({ frames }), budgets: { high: { p95FrameMs: 18.5 } }, tier: 'full' });
  report('W3-1: p95 frame ms is exact (nearest rank) and over budget fails',
    exact && !over.ok && over.checked[0]?.measured === 19 && /p95 frame ms 19/.test(over.problems[0] || ''), JSON.stringify(over));
  const dc = checkVisualBudgets({ report: rep({ drawCalls: { max: 2500, p95: 1800 } }), budgets: BUDGETS, tier: 'full' });
  report('W3-1: draw calls over budget fail', !dc.ok && /draw calls 2500/.test(dc.problems.join(' ')), JSON.stringify(dc.problems));
  const none = checkVisualBudgets({ report: null, budgets: BUDGETS, tier: 'full' });
  const noMeasure = checkVisualBudgets({ report: rep({ textureVramMB: undefined }), budgets: BUDGETS, tier: 'full' });
  const notNum = checkVisualBudgets({ report: rep({ textureVramMB: 'lots' }), budgets: BUDGETS, tier: 'full' });
  const lowMissing = checkVisualBudgets({ report: rep({}), budgets: { low: { textureVramMB: 256 } }, tier: 'full' });
  report('W3-1: a missing report, an unmeasured budgeted metric, a non-number and an unmeasured budgeted preset fail closed',
    !none.ok && !noMeasure.ok && !notNum.ok && !lowMissing.ok && /low has a budget/.test(lowMissing.problems.join(' ')),
    JSON.stringify([none.problems, noMeasure.problems, notNum.problems, lowMissing.problems]));
  const unb = checkVisualBudgets({ report: rep({}), budgets: { low: { textureVramMB: 256 } }, tier: 'full' });
  report('W3-1: a preset with no budget and no default is reported unbudgeted', /high is unbudgeted/.test(unb.warnings.join(' ')),
    JSON.stringify(unb));
  const dev = checkVisualBudgets({ report: rep({ textureVramMB: 9999 }), budgets: BUDGETS, tier: 'dev' });
  const head = checkVisualBudgets({ report: null, budgets: BUDGETS, tier: 'headless' });
  report('W3-1: a dev or headless tier enforces nothing and says skipped',
    dev.ok && head.ok && dev.skipped === 'not a full capture' && head.skipped === 'not a full capture', JSON.stringify([dev, head]));
}

/** A studio root with a capture of preset high (frame a.png = `frame`) and an old golden a.png = "old". */
function blessRoot(tmpRoot, name, { frame = 'new', visual = {} } = {}) {
  const root = path.join(tmpRoot, name);
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({ visual: { budgets: BUDGETS, ...visual } }));
  fs.mkdirSync(path.join(root, 'cap', 'high'), { recursive: true });
  fs.writeFileSync(path.join(root, 'cap', 'high', 'a.png'), frame);
  const g = path.join(root, '.studio', 'visual', 'golden', 'high');
  fs.mkdirSync(g, { recursive: true });
  fs.writeFileSync(path.join(g, 'a.png'), 'old');
  return { root, golden: path.join(g, 'a.png') };
}

const capture = (commit) => ({ commit, tier: 'full', presets: [{ preset: 'high', frames: [{ ms: 10 }], drawCalls: 100,
  textureVramMB: 500, frameFiles: ['cap/high/a.png'] }] });
const graphicsLane = (task, pass = true) => ({ task, lookRubricId: 'look-v1', presets: ['high'],
  judge: { scores: { hall: { score: pass ? 9 : 3 } }, asserts: [{ name: 'hall scores at least 6', pass }] } });
const unverified = (...tasks) => ({ entries: [{ train: 't1', lanes: tasks.map((task) => ({ task, presets: ['high'] })) }] });
const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

async function w3bless({ dir, report, tmpRoot }) {
  const { postLandVisual, unbless } = await import(pathToFileURL(path.join(dir, 'harness', 'visual-post.mjs')).href);
  const events = []; const rows = [];
  const deps = { emit: (e) => events.push(e), spool: (root, kind, row) => rows.push({ kind, ...row }) };
  const call = (root, a) => postLandVisual({ root, engine: 'x', reportDir: root, deps, ...a });

  const A = blessRoot(tmpRoot, 'bless-a');
  const a = await call(A.root, { commit: 'c1', lanes: [graphicsLane('L-1')], st: { entries: [] }, report: capture('c1'), tier: 'full',
    verdict: 'green' });
  const prev = `${A.golden}.prev`;
  const ev = events.find((e) => e.type === 'visual.golden.blessed');
  report('W3-2: a graphics lane that passed its judge with no unverified landing blesses its preset (atomic, .prev kept, lane id logged)',
    a.blessed.length === 1 && read(A.golden) === 'new' && fs.existsSync(prev) && read(prev) === 'old' && ev?.meta?.lane === 'L-1'
      && rows.some((r) => r.kind === 'annotations' && r.target_id === 'L-1' && r.tag === 'auto_bless')
      && !fs.readdirSync(path.dirname(A.golden)).some((n) => n.endsWith('.tmp')), JSON.stringify({ a, ev, rows }));
  const u = unbless({ root: A.root, preset: 'high' });
  report('W3-2: unbless restores the previous goldens', u.ok && read(A.golden) === 'old' && !fs.existsSync(prev), JSON.stringify(u));

  const B = blessRoot(tmpRoot, 'bless-b');
  const b1 = await call(B.root, { commit: 'c2', lanes: [graphicsLane('L-1')], st: unverified('L-2'), report: capture('c2'),
    tier: 'full', verdict: 'green' });
  report('W3-2: with one unverified landing on the preset the bless is blocked and queued',
    !b1.blessed.length && b1.blockedBless[0]?.queued === true && /L-2/.test(b1.blockedBless[0]?.why) && read(B.golden) === 'old',
    JSON.stringify(b1));
  const b2 = await call(B.root, { commit: 'c3', lanes: [{ task: 'L-2', presets: ['high'] }], st: { entries: [] }, report: null,
    verdict: 'green' });
  report('W3-2: once that landing verifies green the queued bless happens',
    b2.blessed.length === 1 && b2.blessed[0].lane === 'L-1' && read(B.golden) === 'new', JSON.stringify(b2));

  const C = blessRoot(tmpRoot, 'bless-c');
  await call(C.root, { commit: 'c4', lanes: [graphicsLane('L-1')], st: unverified('L-2'), report: capture('c4'), tier: 'full',
    verdict: 'green' });
  const c2 = await call(C.root, { commit: 'c5', lanes: [{ task: 'L-2' }], st: unverified('L-2'), report: null, verdict: 'red' });
  const c3 = await call(C.root, { commit: 'c6', lanes: [{ task: 'L-3' }], st: { entries: [] }, report: null, verdict: 'green' });
  report('W3-2: a red verdict in between drops the queued bless',
    c2.dropped.length === 1 && !c3.blessed.length && read(C.golden) === 'old', JSON.stringify({ c2, c3 }));

  const D = blessRoot(tmpRoot, 'bless-d', { visual: { autoBless: false } });
  const d = await call(D.root, { commit: 'c7', lanes: [graphicsLane('L-1')], st: { entries: [] }, report: capture('c7'), tier: 'full',
    verdict: 'green' });
  const E = blessRoot(tmpRoot, 'bless-e');
  const e = await call(E.root, { commit: 'c8', lanes: [graphicsLane('L-1', false)], st: { entries: [] }, report: capture('c8'),
    tier: 'full', verdict: 'green' });
  report('W3-2: visual.autoBless false never blesses, nor does a lane whose judge failed',
    !d.blessed.length && read(D.golden) === 'old' && !e.blessed.length && read(E.golden) === 'old' && /judge failed/.test(e.notBlessed[0]?.why),
    JSON.stringify({ d, e }));
  const pre = await call(E.root, { commit: '', lanes: [graphicsLane('L-1')], st: { entries: [] }, report: capture('c8'), tier: 'full',
    verdict: 'green' });
  report('W3-2: a call with no landed commit (pre-land) is refused', pre.refused === true && !pre.ok && !pre.blessed.length
    && /pre-land/.test(pre.problems[0]), JSON.stringify(pre));
}

function worldRoot(tmpRoot, name, nav, gameJson = null) {
  const root = path.join(tmpRoot, name);
  fs.mkdirSync(path.join(root, 'lvl'), { recursive: true });
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(root, 'lvl', 'nav.json'), JSON.stringify(nav));
  fs.writeFileSync(path.join(root, 'studio', 'world.json'), JSON.stringify({ levels: [{ name: 'L', paths: ['lvl'], nav: 'lvl/nav.json' }] }));
  if (gameJson) fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify(gameJson));
  return root;
}

async function w3walk({ dir, report, tmpRoot }) {
  const { checkWalkable, reachOfNav } = await import(pathToFileURL(path.join(dir, 'harness', 'walkable-gate.mjs')).href);
  const { buildModel } = await import(pathToFileURL(path.join(dir, 'harness', 'walkable-graph.mjs')).href);
  const { walkForFiles } = await import(pathToFileURL(path.join(dir, 'harness', 'world-done.mjs')).href);
  const open = gridNav(20, 5, () => false);
  const cut = gridNav(20, 5, (i) => i === 17);
  const ok = reachOfNav(open, 0.4);
  report('W3-3: a connected graph is 100 % reachable and passes', ok.ok && ok.pct === 100 && ok.total === 100, JSON.stringify(ok));
  const bad = reachOfNav(cut, 0.4);
  report('W3-3: a cut-off region fails with the unreachable node ids and the percentage',
    !bad.ok && bad.unreachableN === 10 && bad.unreachable.includes(18) && bad.unreachable.includes(99) && bad.pct === 89.47
      && /89\.47 %/.test(bad.why), JSON.stringify(bad));
  const g = buildModel(open, 0.4, { capClear: 0.4 });
  const empty = checkWalkable({ graph: buildModel(gridNav(4, 4, () => true), 0.4, { capClear: 0.4 }), starts: [0] });
  const noStart = checkWalkable({ graph: g, starts: [] });
  const offStart = checkWalkable({ graph: g, starts: [-1] });
  report('W3-3: an empty graph and a graph with no start node fail closed', !empty.ok && !noStart.ok && !offStart.ok,
    JSON.stringify([empty.why, noStart.why, offStart.why]));
  const cutRun = walkForFiles(['lvl/nav.json'], { root: worldRoot(tmpRoot, 'world-cut', cut) });
  const openRun = walkForFiles(['lvl/nav.json'], { root: worldRoot(tmpRoot, 'world-open', open) });
  report('W3-3: world-done says not done for the cut-off world and done for the connected one',
    cutRun && !cutRun.ok && /cannot be reached from a spawn/.test(cutRun.message) && openRun?.ok === true,
    `${cutRun?.message}\n---\n${openRun?.message}`);
  const off = walkForFiles(['lvl/nav.json'], { root: worldRoot(tmpRoot, 'world-off', cut, { world: { walkableGate: false } }) });
  report('W3-3: world.walkableGate false turns the reach gate off (it runs, and passes, with the switch on)',
    off?.ok === true && Array.isArray(off.reach) && !off.reach.length && openRun?.reach?.length === 1, off?.message);
}

export async function selftest({ dir, report, tmpRoot }) {
  for (const f of [w3budgets, w3bless, w3walk]) {
    try { await f({ dir, report, tmpRoot }); } catch (e) { report(`W3: ${f.name} threw`, false, e?.stack || e); }
  }
}
