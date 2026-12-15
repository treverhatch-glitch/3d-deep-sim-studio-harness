// Self-test for W6.f: diff-routed play tiers, cost-shaped batches with the starvation cap, play.focus.auto and stage
// auto-tuning (unit w6-batching). Pure: stand-in manifests, logbook rows and board under tmpRoot; `now` is injected.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const H = 3600000;
const DAY = 24 * H;
const load = async (dir, name) => { try { return await import(pathToFileURL(path.join(dir, 'harness', name)).href); } catch (e) { return { missing: e.message }; } };

function tiers(report, T) {
  const cfg = { play: { tiers: { headless: ['^Game/Sim/', '^Game/Economy/', '^Game/AI/', '^Game/Save/'] } } };
  const tier = (changed, c = cfg, x = {}) => T.playTier?.({ changed, cfg: c, ...x })?.tier;
  report('W6-6: a sim-only diff is headless', tier(['Game/Sim/Tick.cs', 'Game/Economy/Price.cs']) === 'headless');
  report('W6-6: a UI or gameplay diff is dev', tier(['Game/UI/Hud.cs', 'Game/Sim/Tick.cs']) === 'dev' && tier(['Game/Play/Jump.cs']) === 'dev');
  report('W6-6: a shader or material diff is full', tier(['Game/Art/Water.shader']) === 'full' && tier(['Game/Art/Rock.mat', 'Game/Sim/A.cs']) === 'full');
  const both = { play: { tiers: { headless: ['^Game/Sim/'], full: ['^Game/Sim/Render'] } } };
  report('W6-6: a path in both lists is full', tier(['Game/Sim/RenderHooks.cs'], both) === 'full');
  report('W6-6: an unconfigured studio gets dev', tier(['Game/Sim/Tick.cs'], {}) === 'dev' && tier(['Game/Art/Water.shader'], {}) === 'full');
  report('W6-6: a visual QA flag gives full', tier(['Game/Sim/Tick.cs'], cfg, { visual: true }) === 'full');
  const sel = T.withTier?.({ mode: 'focus', filter: 'A' }, { changed: ['Game/Sim/Tick.cs'], cfg });
  report('W6-6: withTier adds the tier to a selection', sel?.tier === 'headless' && sel.mode === 'focus' && sel.filter === 'A', JSON.stringify(sel));
  const off = { play: { tiers: false }, playTiers: { dev: { flags: '-low' } } };
  const offSel = T.withTier?.({ mode: 'full' }, { changed: ['Game/Art/Water.shader'], cfg: off });
  const hint = T.tierRunHint?.({ tier: 'dev', tierWhy: 'x' }, { playTiers: { dev: { flags: '-low' } } });
  report('W6-6: play.tiers false sends no tier and no hint', T.playTier?.({ changed: ['a'], cfg: off }) === null && offSel && !('tier' in offSel)
    && JSON.stringify(T.tierRunHint?.({ tier: 'dev' }, off)) === '{}' && hint?.playTier?.flags === '-low' && hint.playTier.tier === 'dev', JSON.stringify(hint));
}

function batching(report, B) {
  const now = 1000 * DAY;
  const f = (x = {}) => ({ changed: ['Game/Sim/A.cs'], ignoreOnly: false, handBacks: 0, queuedAt: now - H, ...x });
  const art = (x = {}) => f({ changed: ['Art/a.png'], ignoreOnly: true, ...x });
  const shape = (o) => B.shapeBatch?.({ now, ...o }) || { batch: [] };
  let r = shape({ queue: ['A1', 'C1', 'A2', 'C2', 'A3'], facts: { A1: art(), C1: f(), A2: art(), C2: f(), A3: art() } });
  const r2 = shape({ queue: ['C1', 'A1', 'C2', 'A2'], facts: { A1: art(), C1: f(), A2: art(), C2: f() } });
  report('W6-7: art-only lanes are batched together', r.kind === 'art' && r.batch.join() === 'A1,A2,A3' && r2.kind === 'code' && r2.batch.join() === 'C1,C2', JSON.stringify([r, r2]));
  const g = shape({ queue: ['C1', 'C2', 'G1', 'C3', 'G2'], cap: 3, facts: { C1: f(), C2: f(), G1: f({ group: 'g', verified: true }), C3: f(), G2: f({ group: 'g', verified: true }) } });
  const g2 = shape({ queue: ['G1', 'C1', 'C2', 'G2'], cap: 2, facts: { G1: f({ group: 'g', verified: true }), C1: f(), C2: f(), G2: f({ group: 'g', verified: true }) } });
  report('W6-7: a verified shared-file group rides together', g2.batch.join() === 'G1,G2' && !(g.batch.includes('G1') && !g.batch.includes('G2')), JSON.stringify([g, g2]));
  r = shape({ queue: ['C1', 'R', 'C2'], facts: { C1: f(), R: f({ handBacks: 2 }), C2: f() } });
  const r3 = shape({ queue: ['R', 'C1', 'C2'], facts: { C1: f(), R: f({ handBacks: 2 }), C2: f() } });
  report('W6-8: a lane with 2 red hand-backs rides alone', r.batch.join() === 'C1,C2' && r3.batch.join() === 'R' && r3.kind === 'isolated', JSON.stringify([r, r3]));
  // Starvation: art lanes at the head would leave code lane S behind; at 49 h it is forced onto the next train with room.
  const facts = { A1: art(), A2: art(), A3: art(), S: f({ queuedAt: now - 49 * H }) };
  r = shape({ queue: ['A1', 'A2', 'S', 'A3'], cap: 2, facts });
  const young = shape({ queue: ['A1', 'A2', 'S', 'A3'], cap: 2, facts: { ...facts, S: f({ queuedAt: now - 47 * H }) } });
  report('W6-9: a lane queued 49 h ago is on the next train with room', r.batch.includes('S') && !young.batch.includes('S'), JSON.stringify([r, young]));
  // Never left behind twice: cap 1, three starved lanes; each train removes what it took.
  let q = ['A1', 'S1', 'S2', 'S3'];
  const fs2 = { A1: art(), S1: f({ queuedAt: now - 60 * H }), S2: f({ queuedAt: now - 55 * H }), S3: f({ queuedAt: now - 50 * H, handBacks: 2 }) };
  const behind = {};
  let twice = false;
  for (let i = 0; i < 4 && q.length; i += 1) {
    const t = shape({ queue: q, cap: 2, facts: fs2 });
    for (const x of t.behind || []) { behind[x] = (behind[x] || 0) + 1; if (behind[x] > 1) twice = true; }
    for (const x of t.batch) delete behind[x];
    q = q.filter((x) => !t.batch.includes(x));
  }
  report('W6-9: a starved lane is never left behind twice', !twice && q.length === 0, JSON.stringify({ behind, q }));
  const queue = ['C1', 'A1', 'R', 'C2', 'A2', 'C3'];
  const fx = { C1: f(), A1: art(), R: f({ handBacks: 3 }), C2: f(), A2: art(), C3: f() };
  const seen = [];
  let left = queue.slice();
  let fifoOk = true;
  for (let i = 0; i < 10 && left.length; i += 1) {
    const t = shape({ queue: left, cap: 2, facts: fx });
    if (!t.batch.length) break;
    if (t.batch.join() !== left.filter((x) => t.batch.includes(x)).join()) fifoOk = false;
    seen.push(...t.batch);
    left = left.filter((x) => !t.batch.includes(x));
  }
  report('W6-9: nothing is dropped and FIFO order holds inside a batch', fifoOk && seen.slice().sort().join() === queue.slice().sort().join() && left.length === 0, JSON.stringify(seen));
  const off = shape({ queue: ['A1', 'C1', 'A2'], cap: 2, facts: { A1: art(), C1: f(), A2: art() }, shape: false });
  const plain = shape({ queue: ['C1', 'C2', 'C3'], cap: 2, facts: { C1: f(), C2: f(), C3: f() } });
  report('W6-9: kill-switch and an unimprovable queue give the FIFO head', off.batch.join() === 'A1,C1' && off.kind === 'fifo' && plain.kind === 'fifo' && plain.batch.join() === 'C1,C2', JSON.stringify([off, plain]));
  // shapePick with the train's selectBatch stand-in: engines.<x>.batchShape false is selectBatch's own pick.
  const sel = (qq, o) => { const cap = [o.max, o.batchMax].filter((n) => n > 0); const l = cap.length ? qq.slice(0, Math.min(...cap)) : qq; return { lanes: l, why: 'fifo', total: qq.length, waiting: qq.length - l.length, held: [] }; };
  const lanes = [{ task: 'A1', at: new Date(now - H).toISOString() }, { task: 'C1', at: new Date(now - H).toISOString() }, { task: 'A2', at: new Date(now - H).toISOString() }];
  const ch = (l) => (l.task.startsWith('A') ? ['Art/x.png'] : [`Game/${l.task}.cs`]);
  const cfg = { rules: { focus: { ignore: ['^Art/'] } } };
  const p1 = B.shapePick?.(sel, lanes, { cfg, opts: { batchMax: 2 }, now, events: [], changedOf: ch });
  const p0 = B.shapePick?.(sel, lanes, { cfg: { ...cfg, batchShape: false }, opts: { batchMax: 2 }, now, events: [], changedOf: ch });
  report('W6-9: shapePick shapes the train pick; batchShape false is FIFO', p1?.lanes?.map((l) => l.task).join() === 'A1,A2' && p1.shaped?.kind === 'art'
    && p0?.lanes?.map((l) => l.task).join() === 'A1,C1' && !p0.shaped, JSON.stringify([p1, p0]));
}

function auto(report, A, tmpRoot) {
  const dir = path.join(tmpRoot, 'auto');
  const man = (folder, name, refs = [], test = false) => {
    fs.mkdirSync(path.join(dir, folder), { recursive: true });
    fs.writeFileSync(path.join(dir, folder, `${name}.mod.json`), JSON.stringify({ name, references: refs, ...(test ? { kind: 'tests' } : {}) }));
  };
  man('Game/Core', 'Game.Core');
  man('Game/Sim', 'Game.Sim', ['Game.Core']);
  man('Game/UI', 'Game.UI', ['Game.Core']);
  man('Tests/Sim', 'Game.Sim.Tests', ['Game.Sim'], true);
  man('Tests/UI', 'Game.UI.Tests', ['Game.UI'], true);
  man('Tests/Core', 'Game.Core.Tests', ['Game.Core'], true);
  const autoCfg = { manifests: '**/*.mod.json', nameRe: '"name"\\s*:\\s*"([^"]+)"', refsRe: '"references"\\s*:\\s*\\[([^\\]]*)\\]', testsRe: '"kind"\\s*:\\s*"tests"' };
  const cfg = { play: { focus: { smoke: 'Smoke', auto: autoCfg } } };
  const r1 = A.autoFilter?.({ changed: ['Game/Sim/Step.cs'], cfg, dir });
  const r2 = A.autoFilter?.({ changed: ['Game/Core/Ids.cs'], cfg, dir });
  report('W6-10: a changed file selects the tests that reach its module', r1?.mode === 'focus' && r1.filter === 'Game.Sim.Tests'
    && r2?.tests?.join() === 'Game.Core.Tests,Game.Sim.Tests,Game.UI.Tests', JSON.stringify([r1, r2]));
  const r3 = A.autoFilter?.({ changed: ['Docs/readme.txt', 'Game/Sim/Step.cs'], cfg, dir });
  report('W6-10: an unmatched path is never dropped silently', r3?.unmatched?.includes('Docs/readme.txt') && r3.filter.split(';').includes('Smoke') && r3.filter.includes('Game.Sim.Tests'), JSON.stringify(r3));
  const fixtures = [{ name: 'Game.Sim.Tests.A', minutes: 2 }, { name: 'Game.UI.Tests.B', minutes: 2.5 }, { name: 'Smoke.S', minutes: 1 }];
  const r4 = A.autoFilter?.({ changed: ['Game/Core/Ids.cs'], cfg, dir, fixtures });
  const r5 = A.autoFilter?.({ changed: ['Game/Sim/Step.cs'], cfg, dir, fixtures });
  report('W6-10: the 3-minute cost cap falls back with a reason', r4?.mode === 'full' && /over the smoke's 1 min \+ 3/.test(r4.why) && r5?.mode === 'focus', JSON.stringify([r4, r5]));
  // A stand-in module graph with 400 test modules: their filter is over the limit and is regrouped by namespace.
  const manifests = [{ path: 'Game/Core/core.mod.json', text: JSON.stringify({ name: 'Game.Core', references: [] }) }];
  for (let i = 0; i < 400; i += 1) {
    const name = `Studio.Area${i % 7}.Feature${i}.PlayTests`;
    manifests.push({ path: `Tests/T${i}/t.mod.json`, text: JSON.stringify({ name, references: ['Game.Core'], kind: 'tests' }) });
  }
  const big = A.autoFilter?.({ changed: ['Game/Core/Ids.cs'], cfg: { play: { focus: { auto: { ...autoCfg, maxFilterChars: 7000 } } } }, manifests });
  const terms = big?.filter ? big.filter.split(';') : [];
  const all = (big?.tests || []);
  const covered = all.length === 400 && all.every((t) => terms.some((x) => t === x || t.startsWith(`${x}.`)));
  report('W6-10: an over-long filter is regrouped by namespace, under the limit, covering every test', big?.mode === 'focus' && big.grouped === true
    && big.filter.length <= 7000 && all.map((t) => t).join(';').length > 7000 && covered, JSON.stringify({ len: big?.filter?.length, why: big?.why }));
}

async function tuning(report, S, tmpRoot) {
  const root = path.join(tmpRoot, 'tune');
  fs.mkdirSync(path.join(root, '.studio'), { recursive: true });
  let rows = [];
  const store = { rows: (t, o = {}) => rows.filter((r) => t === 'train_stages' && (!o.since || r.ts >= o.since)) };
  const board = [];
  let n = 0;
  const addTask = ({ title }) => { n += 1; const t = { id: `X-${n}`, title }; board.push(t); return t; };
  const openTitles = () => board.filter((t) => !t.closed).map((t) => t.title);
  const runs = (stage, now, base, last, k = 10) => {
    const out = [];
    for (let i = 0; i < k; i += 1) out.push({ ts: new Date(now - (k - i) * 10 * H).toISOString(), stage, engine: 'e', status: 'pass', seconds: base });
    for (let i = 0; i < 3; i += 1) out.push({ ts: new Date(now - (3 - i) * H + 1).toISOString(), stage, engine: 'e', status: 'pass', seconds: last });
    return out;
  };
  const pass = (now) => S.tuningPass?.({ root, now, store, addTask, cfg: {}, openTitles }) || { filed: [] };
  let now = 100 * DAY;
  rows = runs('play', now, 100, 140);
  const p1 = await pass(now);
  report('W6-11: a stage 40% above its 7-day median files exactly one task', p1.filed?.length === 1 && board.length === 1 && /Speed up stage play/.test(board[0].title) && /140 s/.test(board[0].title) && /100 s/.test(board[0].title), JSON.stringify(p1));
  const p2 = await pass(now + 2 * H);
  report('W6-11: a second pass files none (cap)', p2.filed?.length === 0 && board.length === 1, JSON.stringify(p2));
  if (board[0]) board[0].closed = true;
  const p3 = await pass(now + 3 * DAY);
  now += 8 * DAY;
  rows = runs('play', now, 140, 200);
  const p4 = await pass(now);
  report('W6-11: after 7 days with the task closed a new regression files one', p3.filed?.length === 0 && p4.filed?.length === 1 && board.length === 2, JSON.stringify([p3, p4]));
  rows = [...runs('rules', now, 100, 125)];
  const p5 = await pass(now + DAY);
  rows = runs('build', now, 100, 200, 1);
  const p6 = await pass(now + DAY);
  report('W6-11: 25% above files none; fewer than 5 runs files none', p5.filed?.length === 0 && p5.slow?.length === 0 && p6.filed?.length === 0 && p6.slow?.length === 0 && board.length === 2, JSON.stringify([p5, p6]));
  const off = await S.tuningPass?.({ root, now, store: { rows: () => runs('x', now, 100, 300) }, addTask, cfg: { stats: { tuning: false } }, openTitles });
  report('W6-11: stats.tuning false files nothing', off?.off === true && board.length === 2 && S.tuningDue?.(root, now + DAY + 30 * 60000) === false && S.tuningDue?.(root, now + DAY + 2 * H) === true);
}

export async function selftest({ dir, report, tmpRoot }) {
  const T = await load(dir, 'play-tiers.mjs');
  const B = await load(dir, 'batch-shape.mjs');
  const A = await load(dir, 'play-auto.mjs');
  const S = await load(dir, 'stage-tuning.mjs');
  tiers(report, T);
  batching(report, B);
  auto(report, A, tmpRoot);
  await tuning(report, S, tmpRoot);
}
