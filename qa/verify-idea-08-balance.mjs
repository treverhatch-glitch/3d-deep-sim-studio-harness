#!/usr/bin/env node
/**
 * qa/verify-idea-08-balance.mjs — the balance sweep (scripts/balance-sweep.mjs) finds a broken game by playing it: one
 * small farm under qa/fixtures/idea-08/ is broken in one way per rule, and each is run through the real command in a temp
 * copy of the studio. Also: the healthy farm and the repo's cartridges pass, the same sweep gives the same bytes, a
 * failure replays, the settings are checked, and the Unity command line's sweep names the same JSON keys and rules in
 * the same order (its C# is read as text here, not built).
 *   node qa/verify-idea-08-balance.mjs [--root <checkout>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = process.argv.indexOf('--root');
const ROOT = at > 0 ? path.resolve(process.argv[at + 1]) : HERE;
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-idea-08-'));
const FARMS = path.join(T, 'qa', 'fixtures', 'idea-08');
const results = [];
async function check(id, what, run) {
  let ok = false;
  let seen;
  try { [ok, seen] = await run(); } catch (err) { seen = err.stack; }
  results.push(Boolean(ok));
  const said = typeof seen === 'string' ? seen : JSON.stringify(seen);
  console.log(ok ? `PASS ${id}: ${what}` : `FAIL ${id}: ${what} -> ${String(said).replace(/\s+/g, ' ').slice(0, 900)}`);
}

for (const d of ['harness', 'scripts', 'cartridges', 'studio/balance', 'studio/gates.json', 'package.json']) {
  fs.cpSync(path.join(ROOT, d), path.join(T, d), { recursive: true });
}
fs.cpSync(path.join(HERE, 'qa', 'fixtures', 'idea-08'), FARMS, { recursive: true });
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(STUDIO_|NODE_|GIT_)/.test(k)));
const node = (...args) => {
  const r = spawnSync(process.execPath, args, { windowsHide: true, cwd: T, env: ENV, encoding: 'utf8', timeout: 180000 });
  return { status: r.status, out: r.stdout || '', err: r.stderr || '' };
};
const sweep = (...args) => node(path.join('scripts', 'balance-sweep.mjs'), ...args);
const OUT = path.join(T, 'report.json');
const TRACE = path.join(T, 'report.first-failure.json');
const SEEDS = '1,2,3,4,5,6,7,8';
/** One farm through the command: its exit code, what it said and the report it wrote. */
function farm(name, ...more) {
  fs.rmSync(OUT, { force: true });
  const r = sweep('--cartridge', name, '--dir', path.join(FARMS, name), '--seeds', SEEDS, '--out', OUT, ...more);
  return { ...r, report: fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null };
}
const settings = (balance) => {
  const f = path.join(T, 'studio', 'game.json');
  if (balance === undefined) fs.rmSync(f, { force: true });
  else fs.writeFileSync(f, JSON.stringify({ cartridge: 'our-game', balance }));
};
const KEYS = ['schema', 'sim', 'scenario', 'knob', 'current', 'seeds', 'invariants', 'rows', 'failures', 'notJudged', 'ok'];
const seedsOf = (f) => f.at.map((x) => x.seed).join();

/** farm: [the rule it breaks, the failing seeds, the first tick, what is said] */
const BROKEN = {
  nan: ['nonfinite', SEEDS, 11, /state\.market\.stalls\[0\]\.price is NaN/],
  deadlock: ['no-progress', '2,4,6,8', 21, /nothing changes for 200 ticks/],
  dominant: ['choice-share', SEEDS, null, /"berries" takes 100% of 8 wins \(limit 60%\)/],
  runaway: ['resource', SEEDS, 30, /loan is 1073741824/],
  endless: ['never-ends', SEEDS, 200, /no outcome after 200 ticks/],
};
for (const [name, [rule, seeds, tick, what]] of Object.entries(BROKEN)) {
  await check(`I08-${name}`, `a game that breaks ${rule} exits 1 and names the rule alone, every failing seed and the first tick`, () => {
    const r = farm(name);
    const [f, ...others] = r.report.failures;
    const line = r.err.split('\n').find((l) => l.includes(`FAIL ${rule}`)) || '';
    return [r.status === 1 && !others.length && !r.report.ok && f.rule === rule && seedsOf(f) === seeds && what.test(f.what)
      && (tick === null || f.at[0].tick === tick) && what.test(line) && line.includes(`seeds ${seeds.split(',').join(', ')};`)
      && line.includes(`seed ${f.at[0].seed} at tick ${f.at[0].tick}`) && r.out.includes(`| ${rule} |`), r];
  });
}

await check('I08-healthy', 'the healthy game passes, both ways to play it win, and no trace of an earlier failure stays', () => {
  farm('nan');
  const before = fs.existsSync(TRACE);
  const r = farm('healthy');
  const { choices, won } = r.report.rows[0];
  return [before && r.status === 0 && r.report.ok && won === 8 && choices.length === 2 && choices.every((c) => c.share === 0.5)
    && !r.report.notJudged.length && !fs.existsSync(TRACE), r];
});

await check('I08-same-bytes', 'the same sweep writes the same bytes, and --json prints the report and nothing else', () => {
  const runs = [1, 2].map(() => { farm('deadlock'); return fs.readFileSync(OUT, 'utf8'); });
  const r = farm('deadlock', '--json');
  return [runs[0] === runs[1] && r.out.replace(/\r\n/g, '\n') === runs[0] && Object.keys(r.report).join() === KEYS.join(), runs];
});

await check('I08-replay', 'the first failure is a trace harness/replay.mjs plays to the same tick', () => {
  fs.mkdirSync(path.join(T, 'cartridges', 'nan'), { recursive: true });
  for (const f of ['index.mjs', 'qa.mjs']) fs.copyFileSync(path.join(FARMS, 'nan', f), path.join(T, 'cartridges', 'nan', f));
  fs.cpSync(path.join(FARMS, 'healthy'), path.join(T, 'cartridges', 'healthy'), { recursive: true });
  farm('nan');
  const r = node(path.join('harness', 'replay.mjs'), '--trace', TRACE);
  for (const d of ['nan', 'healthy']) fs.rmSync(path.join(T, 'cartridges', d), { recursive: true });
  return [r.status === 1 && /"failingTick": 11\b/.test(r.out) && /price is NaN/.test(r.out), r];
});

await check('I08-knob', 'every value of a knob is judged, and a broken value names its number', () => {
  const r = farm('healthy', '--knob', 'wheat', '--values', '2,5');
  const [f, ...others] = r.report.failures;
  return [r.status === 1 && !others.length && f.rule === 'choice-share' && f.value === 2 && f.choice === 'berries'
    && f.replay.tuning.wheat === 2 && r.report.rows.length === 2 && /choice-share \(wheat=2, strategy berries\)/.test(r.err), r];
});

await check('I08-not-judged', 'where nobody wins the share of wins is not judged, and the value is named', () => {
  const r = farm('healthy', '--knob', 'goal', '--values', '300,99999');
  const [n, ...others] = r.report.notJudged;
  return [r.status === 0 && !others.length && n.values.join() === '99999' && /Not judged: choice-share at goal=99999 \(0 wins/.test(r.out), r];
});

await check('I08-default', 'with no settings the studio\'s sweep config is played as before, band and invariants, and passes', () => {
  settings(undefined);
  const r = sweep();
  const rep = JSON.parse(fs.readFileSync(path.join(T, '.studio', 'balance', 'report.json'), 'utf8'));
  return [r.status === 0 && /\| 400 \(current\) \| 100% \| 298 \| 295–300 \| 0 \| 0 \| yes \|/.test(r.out) && rep.ok
    && rep.rows.length === 6 && rep.rows.filter((x) => x.inBand).length === 4 && /Not judged: choice-share \(the cartridge/.test(r.out), r];
});

await check('I08-own-game', 'a game with a balance block has its own cartridge swept by the plain command, as it ships', () => {
  fs.cpSync(path.join(T, 'cartridges', '_template'), path.join(T, 'cartridges', 'our-game'), { recursive: true });
  settings({ seeds: 12 });
  const r = sweep('--write');
  const latest = fs.readFileSync(path.join(T, 'studio', 'balance', 'latest.md'), 'utf8');
  settings(undefined);
  return [r.status === 0 && /# Balance sweep: our-game · as shipped/.test(r.out) && /12 seeds/.test(r.out)
    && /as shipped \(current\)/.test(latest), r];
});

await check('I08-limits', 'the settings set the limits, 0 turns a rule off, and a wrong setting stops the sweep', () => {
  const said = {};
  settings({ invariants: { maxChoiceShare: 0 } });
  said.off = farm('dominant');
  settings({ invariants: { maxTicks: 0 } });
  said.endless = farm('endless');
  settings({ invariants: { noProgressTicks: 40 } });
  said.sooner = farm('deadlock');
  settings({ invariants: { maxTicks: 50 } });
  said.short = farm('healthy');
  settings({ invariants: { maxChoiceShare: 7 } });
  said.wrong = farm('healthy');
  settings(undefined);
  return [said.off.status === 0 && said.endless.status === 0 && /for 40 ticks/.test(said.sooner.err)
    && said.short.report.failures.some((f) => f.rule === 'never-ends') && said.wrong.status === 1
    && /balance\.invariants\.maxChoiceShare 7 is not a share/.test(said.wrong.err), said];
});

await check('I08-config', 'the fragment loads in the registry, its starter passes its own check, and bad values are named', async () => {
  const { loadFragments, mergedDefaults, validateConfig } = await import(pathToFileURL(path.join(ROOT, 'harness', 'config-registry.mjs')).href);
  const all = await loadFragments();
  const own = all.filter((f) => f.id === 'balance');
  const { balance } = mergedDefaults(all);
  const bad = [{ seeds: 0 }, { seeds: [1, 1] }, { seeds: [-1] }, { invariants: 3 }, { invariants: { maxTick: 5 } }, { block: true }, 7]
    .map((b) => validateConfig({ balance: b }, own).length);
  return [own.length === 1 && balance.seeds === 50 && balance.invariants.noProgressTicks === 200
    && !validateConfig({ balance }, own).length && bad.every((n) => n === 1), { balance, bad }];
});

await check('I08-advisory', 'the stage is the studio\'s one `balance` check, and it does not block', () => {
  const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'studio', 'gates.json'), 'utf8')).gates
    .filter((g) => /balance/.test(`${g.id} ${g.command}`));
  const cli = fs.readFileSync(path.join(ROOT, 'scripts', 'balance-sweep.mjs'), 'utf8');
  return [rows.length === 1 && rows[0].command === 'node scripts/balance-sweep.mjs' && rows[0].required === false
    && /balance-invariants\.mjs/.test(cli), rows];
});

// ---------- the Unity command line ----------

const CLI = path.join(ROOT, 'engine', '_unity', 'tools', 'SimCli', 'Program.cs');

await check('I08-from', 'a report another program wrote is shown and judged like the sweep\'s own; one that is no report is refused', () => {
  farm('nan');
  const copy = path.join(T, 'other.json');
  fs.writeFileSync(copy, `\uFEFF${JSON.stringify(JSON.parse(fs.readFileSync(OUT, 'utf8')))}`);
  const bad = sweep('--from', copy);
  farm('healthy');
  const good = sweep('--from', OUT);
  fs.writeFileSync(copy, '{"schema":1,"ok":true}');
  const none = sweep('--from', copy);
  return [bad.status === 1 && /FAIL nonfinite: .*seeds 1, 2, 3/.test(bad.err) && good.status === 0 && /PASS every invariant/.test(good.out)
    && none.status === 1 && /is not a sweep report: seeds is not a list/.test(none.err), { bad, good, none }];
});

await check('I08-csharp', 'SimCli keeps parity and has a sweep whose JSON has the same keys in the same order, and the same rules', () => {
  const cs = fs.readFileSync(CLI, 'utf8');
  const { report } = farm('dominant');
  const written = [...cs.matchAll(/\.With\("(\w+)"/g)].map((m) => m[1]);
  const inOrder = (keys) => written.some((_, i) => keys.every((k, j) => written[i + j] === k));
  const [f] = report.failures;
  // `invariants` holds an object of its own, so its keys stand between the report's.
  const top = Object.keys(report).flatMap((k) => (k === 'invariants' ? [k, ...Object.keys(report.invariants)] : k === 'notJudged' ? [k, 'rule', 'values', 'why'] : [k]));
  const fail = Object.keys(f).flatMap((k) => (k === 'replay' ? [k, ...Object.keys(f.replay)] : [k]));
  const row = Object.keys(report.rows[0]).flatMap((k) => (k === 'choices' ? [k, ...Object.keys(report.rows[0].choices[0])] : [k]));
  const shapes = { top: inOrder(top), fail: inOrder(fail), row: inOrder(row), at: inOrder(Object.keys(f.at[0])) };
  const rules = ['nonfinite', 'invariant', 'no-progress', 'resource', 'never-ends', 'choice-share'].filter((r) => !cs.includes(`"${r}"`));
  const verbs = /verb == "parity"\) return Parity\(args\)/.test(cs) && /verb != "sweep"/.test(cs);
  return [Object.values(shapes).every(Boolean) && !rules.length && verbs, { shapes, rules, verbs, top, fail, row }];
});
console.log('NOT RUN: the C# sweep needs .NET (dotnet run --project <project>/tools/SimCli -- sweep); this suite only reads it.');

fs.rmSync(T, { recursive: true, force: true });
console.log(`IDEA-08 verify summary: ${results.filter(Boolean).length}/${results.length} PASS`);
process.exit(results.every(Boolean) ? 0 : 1);
