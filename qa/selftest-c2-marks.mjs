/**
 * qa/selftest-c2-marks.mjs — C2 5.1.4 (the red ranker and commonStep skip listed flaky tests) and 5.1.5 (land-alone marks
 * expire). Run: node /home/claude/run-unit.mjs qa/selftest-c2-marks.mjs selftestC2Marks
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const H = 3600000;
const FLAKY = 'Suite.Flaky.Case';
const REAL = 'Suite.Real.Case';
const iso = (t) => new Date(t).toISOString();

export async function selftestC2Marks({ dir, report }) {
  const load = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const rank = await load('red-rank.mjs');
  const rep = await load('red-repeat.mjs');
  const hold = await load('train-hold.mjs');
  const { flakyMatcher } = await load('engine-flakes.mjs');
  const flaky = flakyMatcher([FLAKY]);
  const cfgOn = { redRank: 'on', flakyTests: [FLAKY] };
  const env = { PATH: process.env.PATH || '', HOME: dir, STUDIO_STORM_GUARD: 'on' };

  // State is written only under the copy (dir), in a fresh folder per check.
  const mkRoot = (n) => {
    const p = path.join(dir, 'c2-state', n);
    fs.rmSync(p, { recursive: true, force: true });
    fs.mkdirSync(p, { recursive: true });
    return p;
  };
  const writeQueue = (root, entries) => {
    const p = path.join(root, '.studio', 'train', 'unity-queue.json');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(entries));
  };
  const readQueue = (root) => JSON.parse(fs.readFileSync(path.join(root, '.studio', 'train', 'unity-queue.json'), 'utf8'));
  const check = async (name, fn) => {
    try { const r = await fn(); report(name, r.ok, r.detail || ''); } catch (e) { report(name, false, `threw: ${e?.message || e}`); }
  };
  const step = (root, train, lanes, tests, cfg) => rep.commonStep({
    root, engine: 'unity', train, repo: dir, tip: 'HEAD', lanes: lanes.map((task) => ({ task, head: 'HEAD' })), tests, cfg,
    log: () => {}, ev: () => {},
  });

  // ---- C2 5.1.4: the ranker ----
  await check('C2 5.1.4 the ranker input drops a flaky test', () => {
    const inp = rank.rankInput({ repo: dir, tip: 'HEAD', lanes: [], tests: [FLAKY, REAL], flaky });
    return { ok: JSON.stringify(inp.tests) === JSON.stringify([REAL]), detail: `tests ranked on: ${JSON.stringify(inp.tests)}` };
  });

  await check('C2 5.1.4 only flaky tests failing: no pick and no model call', async () => {
    let calls = 0;
    const ask = async () => { calls += 1; return { ok: true, text: '{"ranked":[]}', model: 'stub' }; };
    const lanes = [{ task: 'L-1', head: 'HEAD' }, { task: 'L-2', head: 'HEAD' }];
    const r = await rank.rankRed({ engine: 'unity', cfg: cfgOn, repo: dir, tip: 'HEAD', lanes, tests: [FLAKY], root: mkRoot('rank-none'), id: 'C2-R0', ask });
    return { ok: r.sp === null && r.asked === false && calls === 0, detail: `sp=${r.sp} asked=${r.asked} calls=${calls}` };
  });

  await check('C2 5.1.4 mixed failures: the ranker is asked about the real test only', async () => {
    const seen = [];
    const ask = async (messages) => {
      seen.push(messages.map((m) => m.content).join('\n'));
      return { ok: true, text: '{"ranked":[{"task":"L-1","score":0.9,"why":"x"},{"task":"L-2","score":0.1,"why":"y"}]}', model: 'stub' };
    };
    const lanes = [{ task: 'L-1', head: 'HEAD' }, { task: 'L-2', head: 'HEAD' }];
    await rank.rankRed({ engine: 'unity', cfg: cfgOn, repo: dir, tip: 'HEAD', lanes, tests: [FLAKY, REAL], root: mkRoot('rank-mixed'), id: 'C2-R1', ask });
    const text = seen.join('\n');
    return { ok: seen.length === 1 && text.includes(REAL) && !text.includes(FLAKY), detail: `asks=${seen.length}` };
  });

  // ---- C2 5.1.4: commonStep and holdsToRelease ----
  await check('C2 5.1.4 commonStep holds no lane for a flaky test', () => {
    const root = mkRoot('flaky-hold');
    step(root, 'F1', ['A', 'B'], [FLAKY], cfgOn);
    const r = step(root, 'F2', ['A', 'C'], [FLAKY], cfgOn);
    return { ok: r.hold === null && rep.recordedHolds(root, 'unity').length === 0, detail: `hold=${JSON.stringify(r.hold)}` };
  });

  await check('C2 5.1.4 control: a real red test still holds the common lane', () => {
    const root = mkRoot('real-hold');
    step(root, 'R1', ['A', 'B'], [REAL], { redRank: 'on' });
    const r = step(root, 'R2', ['A', 'C'], [REAL], { redRank: 'on' });
    return { ok: JSON.stringify(r.hold) === JSON.stringify(['A']), detail: `hold=${JSON.stringify(r.hold)}` };
  });

  await check('C2 5.1.4 holdsToRelease returns exactly the holds whose test is flaky', () => {
    const holds = [{ task: 'A', test: REAL }, { task: 'B', test: FLAKY }, { task: 'C', test: 'Suite.Other.Case' }];
    const out = rep.holdsToRelease({ holds, flaky });
    return { ok: out.length === 1 && out[0].task === 'B', detail: JSON.stringify(out.map((h) => h.task)) };
  });

  await check('C2 5.1.4 a recorded hold is released once its test becomes flaky', () => {
    const root = mkRoot('recorded-hold');
    step(root, 'R1', ['A', 'B'], [REAL], { redRank: 'on' });
    step(root, 'R2', ['A', 'C'], [REAL], { redRank: 'on' });
    const recorded = rep.recordedHolds(root, 'unity');
    const before = rep.holdsToRelease({ holds: recorded, flaky });
    const after = rep.holdsToRelease({ holds: recorded, flaky: flakyMatcher([REAL]) });
    return {
      ok: recorded.length === 1 && recorded[0].task === 'A' && before.length === 0 && after.length === 1 && after[0].task === 'A',
      detail: `recorded=${recorded.length} before=${before.length} after=${after.length}`,
    };
  });

  // ---- C2 5.1.5: expiry of land-alone marks ----
  await check('C2 5.1.5 aloneStale: aloneUntil, and the 48 h default', () => {
    const now = Date.now();
    const got = [
      hold.aloneStale({ aloneBy: 'alice', aloneUntil: iso(now - H) }, now),
      hold.aloneStale({ aloneBy: 'alice', aloneUntil: iso(now + H) }, now),
      hold.aloneStale({ aloneBy: 'alice', aloneAt: iso(now - 49 * H) }, now),
      hold.aloneStale({ aloneBy: 'alice', at: iso(now - H) }, now),
    ];
    const want = [true, false, true, false];
    const dflt = hold.aloneExpiry(now) === iso(now + hold.ALONE_HOURS * H) && hold.ALONE_HOURS === 48;
    return { ok: got.every((g, i) => g === want[i]) && dflt, detail: `got=${JSON.stringify(got)} default48=${dflt}` };
  });

  await check('C2 5.1.5 aloneLine: empty for a fresh mark, a stale line for an expired one', () => {
    const now = Date.now();
    const fresh = hold.aloneLine({ task: 'T-1', aloneBy: 'alice', aloneUntil: iso(now + H) }, now);
    const stale = hold.aloneLine({ task: 'T-1', aloneBy: 'alice', aloneAt: iso(now - 50 * H) }, now);
    return { ok: fresh === '' && stale.includes('stale') && stale.includes('train unalone'), detail: stale };
  });

  await check('C2 5.1.5 unalone takes back a stale mark of another owner (--by, --why)', async () => {
    const root = mkRoot('unalone-stale');
    const now = Date.now();
    writeQueue(root, [{ task: 'T-1', head: 'HEAD', alone: true, aloneBy: 'alice', aloneAt: iso(now - 50 * H), aloneUntil: iso(now - H) }]);
    const r = await hold.unaloneLane(root, { task: 'T-1', engine: 'unity', by: 'bob', why: 'the mark expired', env });
    return { ok: r.ok === true && !readQueue(root)[0].alone, detail: r.message };
  });

  await check('C2 5.1.5 unalone refuses an unexpired mark of another owner (without and with --why)', async () => {
    const root = mkRoot('unalone-fresh');
    const now = Date.now();
    writeQueue(root, [{ task: 'T-1', head: 'HEAD', alone: true, aloneBy: 'alice', aloneUntil: iso(now + H) }]);
    const noWhy = await hold.unaloneLane(root, { task: 'T-1', engine: 'unity', by: 'bob', why: '', env });
    const withWhy = await hold.unaloneLane(root, { task: 'T-1', engine: 'unity', by: 'bob', why: 'checking', env });
    return { ok: !noWhy.ok && !withWhy.ok && readQueue(root)[0].alone === true, detail: `${noWhy.message} | ${withWhy.message}` };
  });
}
