// Self-test for the standing trigger in harness/janitor.mjs (run with /home/claude/run-unit.mjs). Fake roots under tmpRoot only.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DAY = 86400000;
const MB = 1024 * 1024;
const GB = 1024 ** 3;

export async function selftestC4Janitor({ dir, report, tmpRoot }) {
  const J = await import(pathToFileURL(path.join(dir, 'harness', 'janitor.mjs')).href);
  const { janitorGameCfg, badCache, diskFloorGb, pressurePlan, janitorPass, janitorPlan } = J;
  const now = Date.now();
  const stamp = (p, days) => { const d = new Date(now - days * DAY); fs.lutimesSync(p, d, d); };
  const put = (root, rel, size = 10, days = 0) => {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, 'x'.repeat(size));
    stamp(p, days);
    stamp(path.dirname(p), days);
    return p;
  };
  const newRoot = (name) => {
    const r = path.join(tmpRoot, name);
    for (const d of ['harness', 'game', 'engine', 'studio', '.studio/tmp', '.studio/logs', '.studio/gates', '.studio/train', '.studio/engine', '.lanes']) {
      fs.mkdirSync(path.join(r, d), { recursive: true });
    }
    return r;
  };
  const game = (r, janitor) => fs.writeFileSync(path.join(r, 'studio', 'game.json'), JSON.stringify({ janitor }));
  const lanesOf = (root, rows) => rows.map((r) => ({ ...r, dir: path.join(root, '.lanes', r.agent) }));
  const row = (agent, { stale = true, days = 10 } = {}) => ({ agent, dir: '', stale, landed: stale, last: now - days * DAY, bytes: 0, why: '' });
  const none = () => false;

  // 1. Config: a bad minFreeGb and bad cache patterns are dropped with a note.
  {
    const r = newRoot('c1');
    game(r, { minFreeGb: 'abc', caches: ['.vitest-cache', '../x', '/abs', '.git', 'game/*/node_modules/.cache', '**'] });
    const c = janitorGameCfg(r);
    const ok = c.minFreeGb === null && c.caches.join('|') === '.vitest-cache|game/*/node_modules/.cache' && c.notes.length >= 5;
    report('C4 janitor config: bad minFreeGb and bad cache patterns dropped with a note', ok, JSON.stringify(c));
    report('C4 janitor config: refused patterns are named by badCache',
      Boolean(badCache('../x') && badCache('/abs') && badCache('.git') && badCache('**') && !badCache('.vitest-cache')), '');
  }

  // 2. Floor: 2 x the largest measured lane (30 GB) + 10 = 70; nothing measured: the configured value or 40, missing.
  {
    const r = newRoot('c2');
    const a = diskFloorGb({ root: r, cfg: { minFreeGb: null, caches: [] }, measure: () => 30 });
    report('C4 janitor floor: a measured 30 GB lane gives 70', a.floorGb === 70 && a.from === 'measured' && a.missing === false, JSON.stringify(a));
    const b = diskFloorGb({ root: r, cfg: { minFreeGb: null, caches: [] }, measure: () => null });
    const c = diskFloorGb({ root: r, cfg: { minFreeGb: 25, caches: [] }, measure: () => null });
    report('C4 janitor floor: nothing measured gives 40, or the configured value, with missing true',
      b.floorGb === 40 && b.missing === true && c.floorGb === 25 && c.missing === true, JSON.stringify([b, c]));
  }

  // 3. Pressure plan, lanes: only stale proposals (a dirty or open lane is not stale); none above the floor.
  {
    const r = newRoot('c3');
    for (const n of ['old-done', 'dirty', 'open']) put(r, `.lanes/${n}/x.txt`, 10, 10);
    const rows = lanesOf(r, [row('old-done'), row('dirty', { stale: false }), row('open', { stale: false })]);
    const p = await pressurePlan({ root: r, now, freeGb: 39, floorGb: 40, deps: { lanes: async () => rows, inUse: none } });
    const names = p.items.map((i) => i.agent);
    report('C4 janitor pressure: only stale lanes are planned (not dirty, not open)', names.join() === 'old-done', JSON.stringify(names));
    const above = await pressurePlan({ root: r, now, freeGb: 100, floorGb: 40, deps: { lanes: async () => rows, inUse: none } });
    report('C4 janitor pressure: nothing is planned above the floor', above.items.length === 0, JSON.stringify(above.items.length));
  }

  // 4. Caches: planned under pressure only; never inside a busy lane; a link is never followed.
  {
    const r = newRoot('c4');
    put(r, '.vitest-cache/a.txt', 10, 5);
    put(r, '.lanes/busy/.vitest-cache/x.txt', 10, 5);
    put(r, '.lanes/free/.vitest-cache/x.txt', 10, 5);
    const busy = path.join(r, '.lanes', 'busy');
    const deps = { lanes: async () => [], inUse: (p) => p === busy || p.startsWith(busy + path.sep) };
    const cfg = { minFreeGb: null, caches: ['.vitest-cache'] };
    const calm = await pressurePlan({ root: r, now, freeGb: 100, floorGb: 40, cfg, deps });
    const hot = await pressurePlan({ root: r, now, freeGb: 39, floorGb: 40, cfg, deps });
    const got = hot.items.map((i) => path.relative(r, i.path).split(path.sep).join('/')).sort();
    report('C4 janitor caches: planned under pressure only', calm.items.length === 0 && got.length >= 1, JSON.stringify(got));
    report('C4 janitor caches: never inside a busy lane', got.join() === '.lanes/free/.vitest-cache,.vitest-cache', JSON.stringify(got));
  }
  {
    const r = newRoot('c4b');
    const outside = path.join(tmpRoot, 'c4b-outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
    fs.symlinkSync(outside, path.join(r, '.vitest-cache'), 'dir');
    const p = await pressurePlan({ root: r, now, freeGb: 39, floorGb: 40, cfg: { minFreeGb: null, caches: ['.vitest-cache'] }, deps: { lanes: async () => [], inUse: none } });
    report('C4 janitor caches: a link is never followed or planned', p.items.length === 0 && fs.existsSync(path.join(outside, 'keep.txt')), JSON.stringify(p.items.length));
  }

  // 5. Builds: all but the newest 2 planned, oldest first; an in-use build never; state files never planned.
  const buildRoot = newRoot('c5');
  const b3 = path.join(buildRoot, '.studio', 'builds', 'b3');
  for (let i = 1; i <= 4; i++) {
    const d = path.join(buildRoot, '.studio', 'builds', `b${i}`);
    put(buildRoot, `.studio/builds/b${i}/game.bin`, 3 * MB, i);
    fs.writeFileSync(path.join(d, 'build.json'), JSON.stringify({ at: new Date(now - i * DAY).toISOString() }));
  }
  put(buildRoot, '.studio/train/queue.json', 10, 90);
  put(buildRoot, '.studio/engine/tasks.json', 10, 90);
  put(buildRoot, '.studio/state.json', 10, 90);
  {
    const p = await pressurePlan({ root: buildRoot, now, freeGb: 39, floorGb: 40, deps: { lanes: async () => [], inUse: none } });
    const got = p.items.map((i) => path.basename(i.path));
    report('C4 janitor builds: all but the newest 2 planned, oldest first', got.join() === 'b4,b3', JSON.stringify(got));
    const q = await pressurePlan({ root: buildRoot, now, freeGb: 39, floorGb: 40, deps: { lanes: async () => [], inUse: (x) => x === b3 } });
    report('C4 janitor builds: an in-use build is never planned', q.items.map((i) => path.basename(i.path)).join() === 'b4', JSON.stringify(q.items.length));
    report('C4 janitor pressure: state files are never planned', !p.items.some((i) => /queue\.json|tasks\.json|state\.json/.test(i.path)), '');
  }

  // 6. Nothing outside .studio, .lanes and the configured caches: harness, game and engine stay.
  {
    const r = newRoot('c6');
    put(r, 'harness/old.mjs', 10, 400);
    put(r, 'game/old.txt', 10, 400);
    put(r, 'engine/old.txt', 10, 400);
    put(r, '.lanes/c/x.txt', 10, 10);
    const p = await pressurePlan({ root: r, now, freeGb: 1, floorGb: 40, deps: { lanes: async () => lanesOf(r, [row('c')]), inUse: none } });
    const ok = p.items.length === 1 && p.items[0].kind === 'lane' && !p.items.some((i) => /\/(harness|game|engine)\//.test(i.path));
    report('C4 janitor pressure: never touches harness, game or engine', ok, JSON.stringify(p.items.map((i) => i.path)));
  }

  // 7. The standing pass under the floor stops once free disk is back over it; a second pass within 30 minutes does nothing.
  {
    const r = newRoot('c7');
    const dirs = [];
    for (let i = 1; i <= 4; i++) {
      put(r, `.studio/builds/b${i}/game.bin`, 3 * MB, i);
      fs.writeFileSync(path.join(r, '.studio', 'builds', `b${i}`, 'build.json'), JSON.stringify({ at: new Date(now - i * DAY).toISOString() }));
      dirs.push(path.join(r, '.studio', 'builds', `b${i}`));
    }
    const size = Object.fromEntries(dirs.map((d) => [d, J.sizeOf(d)]));
    const base = 40 - (2.5 * MB) / GB;
    const freeGb = () => base + dirs.filter((d) => !fs.existsSync(d)).reduce((n, d) => n + size[d], 0) / GB;
    const events = [];
    const rec = await janitorPass({ root: r, now, deps: { measure: () => 15, freeGb, lanes: async () => [], inUse: none, emit: (e) => events.push(e) } });
    const left = dirs.filter((d) => fs.existsSync(d)).map((d) => path.basename(d)).join();
    report('C4 janitor pass under the floor stops once it is met', rec.pressure === true && rec.removed === 1 && left === 'b1,b2,b3' && events.length === 1,
      JSON.stringify({ removed: rec.removed, left, events: events.length }));
    const again = await janitorPass({ root: r, now: now + 5 * 60000, deps: { measure: () => 15, freeGb: () => 100, emit: () => {} } });
    report('C4 janitor pass: a second pass within 30 minutes does nothing', again.skipped === true, JSON.stringify(again));
    const later = await janitorPass({ root: r, now: now + 31 * 60000, deps: { measure: () => 15, freeGb: () => 100, emit: () => {} } });
    report('C4 janitor pass: a pass after 30 minutes runs again', later.skipped !== true && typeof later.at === 'string', JSON.stringify(later).slice(0, 200));
  }

  // 8. A plan removes nothing by itself (dry run); no free-disk reading: routine only, and MISSING TELEMETRY.
  {
    const r = newRoot('c8');
    const old = put(r, '.studio/tmp/old/a.txt', 10, 3);
    const plan = janitorPlan({ root: r, env: {}, now });
    report('C4 janitor dry run: the plan lists it and nothing is removed', plan.items.some((i) => /old/.test(i.path)) && fs.existsSync(old), '');
  }
  {
    const r = newRoot('c8b');
    const old = put(r, '.studio/tmp/old/a.txt', 10, 3);
    put(r, '.lanes/done/x.txt', 10, 10);
    let laneRemoved = false;
    const rec = await janitorPass({ root: r, now, deps: {
      measure: () => null, freeGb: () => null, emit: () => {},
      lanes: async () => lanesOf(r, [row('done')]),
      removeLane: () => { laneRemoved = true; },
    } });
    report('C4 janitor no free-disk reading: routine only, MISSING TELEMETRY',
      rec.telemetry === 'MISSING TELEMETRY' && rec.pressure === false && !laneRemoved && !fs.existsSync(old), JSON.stringify(rec).slice(0, 300));
  }
}
