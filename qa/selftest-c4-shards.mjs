/**
 * qa/selftest-c4-shards.mjs — C4: duration-based sharding (harness/shard-times.mjs). Longest processing time first onto
 * the lightest shard; pinned classes (a configured map's split ones) stay on their shard; overLimit and splitTaskEntries
 * name the classes over 5 minutes that are not split yet. The pure functions touch no process or file; the "C4 shards cli"
 * checks write a times file and a game.json into the throwaway copy (dir) and run the read-only CLI of rules-times.mjs there.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export async function selftestC4Shards({ dir, report }) {
  const file = path.join(dir, 'harness', 'shard-times.mjs');
  const { lptShards, shardPlan, overLimit, splitTaskEntries } = await import(pathToFileURL(file).href);
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const sizes = (shards) => shards.map((s) => s.length);
  const everything = (shards) => shards.flat().sort();

  // (1) LPT on 9..1 into 3 shards: loads within 1 minute, the same on a second call and for a shuffled input.
  const items = [9, 7, 6, 5, 4, 3, 2, 1].map((m, i) => ({ name: `c${i}`, minutes: m }));
  const a = lptShards(items, 3);
  const b = lptShards(items, 3);
  const c = lptShards([...items].reverse(), 3);
  const spread1 = Math.max(...a.loads) - Math.min(...a.loads);
  report('C4 shards: LPT on 9..1 minutes into 3 shards has loads within 1 minute', spread1 <= 1, JSON.stringify(a));
  report('C4 shards: LPT is identical on a second call and for a shuffled input', same(a, b) && same(a, c),
    `${JSON.stringify(a)} ${JSON.stringify(c)}`);

  // (2) one 30-minute class and ten 1-minute classes into 4 shards: the big class is alone on its shard.
  const big = [{ name: 'big', minutes: 30 }, ...Array.from({ length: 10 }, (_, i) => ({ name: `small${i}`, minutes: 1 }))];
  const r2 = lptShards(big, 4);
  const bigShard = r2.shards.find((s) => s.includes('big'));
  report('C4 shards: the 30-minute class is alone on its shard', bigShard?.length === 1, JSON.stringify(r2.shards));

  // (3) classes with no recorded minutes are listed as unknown and counted as the median (of 2, 4, 6: 4).
  const r3 = shardPlan({ classes: ['a', 'b', 'c', 'd'], recorded: { a: 2, b: 4, c: 6 }, n: 2 });
  report('C4 shards: a class with no recorded minutes is listed as unknown', same(r3.unknown, ['d']), JSON.stringify(r3));
  report('C4 shards: the unknown class is placed as the median (loads 8 and 8)', same(r3.loads, [8, 8]),
    JSON.stringify(r3.loads));
  const r3b = lptShards([{ name: 'x' }, { name: 'y' }], 2);
  report('C4 shards: with no known minutes every class is unknown and counts as 1',
    same(r3b.unknown, ['x', 'y']) && same(r3b.loads, [1, 1]), JSON.stringify(r3b));

  // (4) an empty recorded map gives a count-balanced plan.
  const names7 = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7'];
  const r4 = shardPlan({ classes: names7, recorded: {}, n: 3 });
  const s4 = sizes(r4.shards);
  report('C4 shards: an empty recorded map gives shards whose sizes differ by at most 1',
    Math.max(...s4) - Math.min(...s4) <= 1 && everything(r4.shards).length === 7, JSON.stringify(s4));

  // (5) pinned classes stay on their shard and the rest fill the lighter shards.
  const r5 = shardPlan({
    classes: ['big', 's1', 's2', 's3', 's4'], recorded: { big: 20, s1: 1, s2: 1, s3: 1, s4: 1 }, n: 2, pinned: [['big']],
  });
  report('C4 shards: a pinned class stays on its shard, the rest fill the lighter one',
    same(r5.shards[0], ['big']) && r5.shards[1].length === 4 && same(r5.loads, [20, 4]), JSON.stringify(r5));
  const r5b = shardPlan({ classes: ['big', 's1', 's2'], recorded: { big: 20, s1: 1, s2: 1 }, n: 2, pinned: [[], ['big']] });
  report('C4 shards: a pinned class on shard 2 stays on shard 2',
    r5b.shards[1].includes('big') && !r5b.shards[0].includes('big'), JSON.stringify(r5b.shards));
  const noPin = shardPlan({
    classes: items.map((x) => x.name), recorded: Object.fromEntries(items.map((x) => [x.name, x.minutes])), n: 3,
  });
  report('C4 shards: shardPlan without pinned gives lptShards exactly',
    same(noPin.shards, a.shards) && same(noPin.loads, a.loads) && same(noPin.unknown, a.unknown), JSON.stringify(noPin));

  // (6) overLimit: only classes over 5 minutes that are not split, longest first.
  const over = overLimit({ recorded: { a: 7, b: 5, c: 9, d: 12 }, split: ['d'] });
  report('C4 shards: overLimit lists the unsplit classes over 5 minutes, longest first',
    same(over, [{ cls: 'c', minutes: 9 }, { cls: 'a', minutes: 7 }]), JSON.stringify(over));

  // (7) splitTaskEntries names the class and minutes and uses the engine it is given.
  const te = splitTaskEntries([{ cls: 'Foo.Bar', minutes: 7.5 }], { engine: 'godot' });
  const want = [{
    title: 'Split the test class Foo.Bar (7.5 min recorded, over the 5 min limit)',
    track: 'engine:godot', kind: 'test-split', evidence: { cls: 'Foo.Bar', minutes: 7.5 },
  }];
  report('C4 shards: splitTaskEntries names the class, the minutes and the given engine', same(te, want), JSON.stringify(te));

  // (8) n = 0, n = 1.5 and n = 1: one shard holding everything.
  const oneShard = [0, 1.5, 1].every((n) => {
    const r = lptShards(items, n);
    return r.shards.length === 1 && r.shards[0].length === items.length;
  });
  report('C4 shards: n = 0, n = 1.5 and n = 1 each give one shard holding everything', oneShard);

  // ---- C4 shards cli: the copy's own studio/game.json and times file, recorded by the module's own recordTimes ----
  const rt = await import(pathToFileURL(path.join(dir, 'harness', 'rules-times.mjs')).href);
  const cfg = { engines: { unity: { rules: { times: 'cli-results/*.xml', shards: { filters: ['Game.Economy'] } } } } };
  fs.mkdirSync(path.join(dir, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'studio', 'game.json'), `${JSON.stringify(cfg)}\n`);
  const resDir = path.join(dir, 'cli-results');
  fs.mkdirSync(resDir, { recursive: true });
  fs.writeFileSync(path.join(resDir, 'junit.xml'), '<testsuites><testsuite name="s">'
    + '<testcase classname="Game.Combat" name="Hits" time="240"/>'
    + '<testcase classname="Game.Combat" name="Parry" time="120"/>'
    + '<testcase classname="Game.Economy" name="Buy" time="30"/>'
    + '</testsuite></testsuites>\n');
  const ran = rt.recordTimes(dir, 'unity', { dir, train: 'c4', command: '(full run)', since: 0 }) !== null;

  // (a) classMinutes sums the recorded test seconds of each class (Combat 360 s = 6 min, Economy 30 s = 0.5 min).
  const cm = rt.classMinutes(dir, 'unity');
  report('C4 shards cli: classMinutes sums the recorded test seconds of each class',
    ran && cm.recorded['Game.Combat'] === 6 && cm.recorded['Game.Economy'] === 0.5 && cm.missing === false, JSON.stringify(cm));

  const cli = (args) => spawnSync(process.execPath, [path.join(dir, 'harness', 'rules-times.mjs'), ...args],
    { cwd: dir, encoding: 'utf8', windowsHide: true });

  // (b) over lists the class over 5 minutes; --json gives its queued-task entry on track engine:unity.
  const overRun = cli(['over', '--engine', 'unity']);
  report('C4 shards cli: over lists the class over 5 minutes and not the split one',
    overRun.status === 0 && overRun.stdout.includes('6 min  Game.Combat') && !overRun.stdout.includes('Game.Economy'),
    overRun.stdout + overRun.stderr);
  const overJson = cli(['over', '--engine', 'unity', '--json']);
  let entries = [];
  try { entries = JSON.parse(overJson.stdout); } catch { entries = []; }
  const hit = entries.find((e) => e.evidence?.cls === 'Game.Combat');
  report('C4 shards cli: over --json gives a queued-task entry on track engine:unity',
    overJson.status === 0 && hit?.track === 'engine:unity' && hit.kind === 'test-split', overJson.stdout + overJson.stderr);

  // (c) shards --n 2 prints two shards whose loads are those of shardPlan (Economy pinned on shard 1).
  const st = await import(pathToFileURL(path.join(dir, 'harness', 'shard-times.mjs')).href);
  const expectPlan = st.shardPlan({
    classes: ['Game.Combat', 'Game.Economy'], recorded: { 'Game.Combat': 6, 'Game.Economy': 0.5 }, n: 2, pinned: [['Game.Economy']],
  });
  const plan = cli(['shards', '--engine', 'unity', '--n', '2']);
  const lines = expectPlan.loads.map((l, i) => `shard ${i + 1}: ${l} min`);
  report('C4 shards cli: shards --n 2 prints two shards with the loads of shardPlan',
    plan.status === 0 && lines.every((l) => plan.stdout.includes(l)) && plan.stdout.includes('Game.Combat'),
    plan.stdout + plan.stderr);

  // (d) no record: MISSING TELEMETRY and exit 0.
  const none = cli(['over', '--engine', 'nothere']);
  report('C4 shards cli: with no record over prints MISSING TELEMETRY and exits 0',
    none.status === 0 && none.stdout.includes('MISSING TELEMETRY: no per-class times are recorded for nothere')
      && rt.classMinutes(dir, 'nothere').missing === true, none.stdout + none.stderr);

  // (e) neither command creates or changes anything under the root: a listing with mtimes and sizes, before and after.
  const snap = () => {
    const out = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        const s = fs.lstatSync(p);
        out.push(`${path.relative(dir, p)}|${s.mtimeMs}|${s.size}|${s.isSymbolicLink()}`);
        if (e.isDirectory()) walk(p);
      }
    };
    walk(dir);
    return out.sort();
  };
  const before = snap();
  for (const args of [
    ['over', '--engine', 'unity'], ['over', '--engine', 'unity', '--json'],
    ['shards', '--engine', 'unity', '--n', '2'], ['shards', '--engine', 'unity', '--n', '2', '--json'],
    ['over', '--engine', 'nothere'],
  ]) cli(args);
  const after = snap();
  const same2 = before.length === after.length && before.every((x, i) => x === after[i]);
  report('C4 shards cli: neither command creates or changes a file under the root', same2,
    `${before.length} entries before, ${after.length} after`);
}
