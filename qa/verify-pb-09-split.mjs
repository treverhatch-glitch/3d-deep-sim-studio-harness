#!/usr/bin/env node
/**
 * qa/verify-pb-09-split.mjs — the test layout a running game wrote itself, split within the target time (harness/test-split.mjs).
 * S1-S5 the proposal, S6-S8 the overseer's decision and the real rules check that runs it (engine-rules.mjs, with a stand-in
 * test program that says what it ran), T1-T2 parts that run at once, P1 the Play Mode parts. No engine and no dotnet here.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pb-09-')));
process.env.AGENT_EVENTS_FILE = path.join(TMP, 'events.jsonl');
for (const k of ['STUDIO_ROLE', 'STUDIO_LOCK_OWNER', 'STUDIO_TASK_PIN']) delete process.env[k];
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);
const TS = await imp('harness/test-split.mjs');
const ER = await imp('harness/engine-rules.mjs');
const SH = await imp('harness/pipelines/lane-hardware/sharding.mjs');
const X2 = await imp('harness/train-extra2.mjs');

const J = JSON.stringify;
const count = { pass: 0, fail: 0 };
async function check(id, what, fn) {
  let ok; let seen;
  try { [ok, seen] = await fn(); } catch (e) { [ok, seen] = [false, `THREW: ${e.stack}`]; }
  count[ok ? 'pass' : 'fail'] += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${what}${ok ? '' : ` -> ${(typeof seen === 'string' ? seen : J(seen)).slice(0, 1800)}`}`);
}
const put = (f, v = 'x\n') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : J(v, null, 1)); };
const git = (dir, ...a) => spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8', windowsHide: true });
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', msg, '--no-verify'); return git(dir, 'rev-parse', 'HEAD').stdout.trim(); };

// ---------- a studio whose game has a hand-written layout ----------

/** The stand-in for `dotnet test`: runs the classes its filter takes, says so in a log, and writes a result file with times. */
const RUNNER = path.join(TMP, 'runner.mjs');
put(RUNNER, `import fs from 'node:fs'; import path from 'node:path';
const [, , classesFile, logFile, filter, out, waitMs] = process.argv;
const one = (c, name) => { const m = /^(?:FullyQualifiedName\\s*(!?~))?\\s*(.+)$/.exec(c); return name.includes(m[2]) !== (m[1] === '!~'); };
const takes = (name) => filter.split('|').some((t) => t.split('&').every((c) => one(c, name)));
const ran = JSON.parse(fs.readFileSync(classesFile, 'utf8')).filter((c) => takes(c.name + '.Works'));
if (Number(waitMs)) await new Promise((r) => setTimeout(r, Number(waitMs)));
const clock = (s) => new Date(s * 1000).toISOString().slice(11, 19) + '.000';
if (out) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, ran.map((c) => '<UnitTestResult testName="' + c.name + '.Works" duration="' + clock(c.sec) + '" />').join('\\n'));
}
fs.appendFileSync(logFile, JSON.stringify({ filter, out, ran: ran.map((c) => c.name) }) + '\\n');
`);
const cls = (ns, n, sec) => Array.from({ length: n }, (_, i) => ({ name: `Rules.${ns}.T${String(i + 1).padStart(2, '0')}`, sec }));
const CAREER = [...cls('Career', 9, 200), { name: 'Rules.Career.Big', sec: 180 }]; // 33 minutes
const AUTO = cls('Auto', 27, 12);
const CLASSES = [...CAREER, ...AUTO, ...cls('Weather', 2, 15), ...cls('Fuel', 2, 20), ...cls('Hall', 4, 60), ...cls('Loose', 3, 30)];
const F = (x) => `FullyQualifiedName~Rules.${x}`;
const REST = `FullyQualifiedName!~Rules.Career&FullyQualifiedName!~Rules.Weather&FullyQualifiedName!~Rules.Fuel&FullyQualifiedName!~Rules.Hall`;
/** The layout of the addendum: Career is one 33 minute part, and the catch-all runs the 27 classes of Auto a second time. */
const RULES = {
  focus: { map: [{ match: '^Sim/Career/', filter: F('Career') }, { match: '^Sim/Auto/', filter: F('Auto') }], split: true, splitMax: 1, splitGb: 0.1 },
  shards: { filters: [F('Weather'), F('Fuel'), F('Hall')], rest: REST, keep: 'reads', reads: { rest: ['^Sim/', '^Data/'] } },
};

function studio(name, { rules = RULES, classes = CLASSES, times = true, wait = 0, out = 'Results/times.trx', game = {} } = {}) {
  const root = path.join(TMP, name, 'studio');
  const repo = path.join(TMP, name, 'engine');
  const [list, log] = ['classes.json', 'ran.jsonl'].map((f) => path.join(TMP, name, f));
  put(list, classes);
  const q = (s) => `"${s.replace(/\\/g, '/')}"`;
  const run = `${q(process.execPath)} ${q(RUNNER)} ${q(list)} ${q(log)}`;
  put(path.join(root, 'studio', 'game.json'), { ...game, engines: { unity: { cwd: repo, target: 'main', rules: { test: `${run} "FullyQualifiedName~Rules" ${out} ${wait}`,
    times: 'Results/times.trx', ...rules, focus: { test: `${run} "{filter}" ${out} ${wait}`, ...rules.focus } } } } });
  for (const d of ['Career', 'Auto', 'Weather', 'Hall']) put(path.join(repo, 'Sim', d, 'a.cs'), `${d}\n`);
  put(path.join(repo, 'Data', 'x.json'), '{}');
  git(repo, 'init', '-q', '-b', 'main');
  const sha = commit(repo, 'init');
  if (times) SH.recordFixtures(root, { engine: 'unity', platform: 'headless', tests: classes.map((c) => ({ name: `${c.name}.Works`, seconds: c.sec, cls: c.name })) });
  const ran = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const full = (o = {}) => {
    const cfg = ER.rulesConfig('unity', { root, repo, ref: 'main' });
    fs.rmSync(log, { force: true });
    const r = ER.shardsRun({ engine: 'unity', repo, sha, cfg, root, id: 'v', useCache: false, env: { ...process.env, STUDIO_RAM_FLOOR_GB: '0' }, ...o });
    return { r, runs: ran() };
  };
  return { root, repo, sha, full, propose: (o = {}) => TS.proposeSplit({ root, engine: 'unity', repo, ref: 'main', ...o }) };
}
/** How often each class ran, by the stand-in's own word. */
const times = (runs) => { const n = new Map(); for (const c of runs.flatMap((r) => r.ran)) n.set(c, (n.get(c) || 0) + 1); return n; };
const once = (runs, classes = CLASSES) => { const n = times(runs); return classes.every((c) => n.get(c.name) === 1) && n.size === classes.length; };
/** The split program's own command, as a person or a session types it. The checkout's own studio is never asked. */
const cli = (s, args, env = {}) => {
  const code = `process.argv.splice(1, 0, 'x'); const m = await import(${J(pathToFileURL(path.join(REPO, 'harness/test-split.mjs')).href)}); const r = m.decide(${J(s.root)}, 'unity', ${J(args[0])}, ${J(args[1] || '')}); console.log(J(r));`
    .replace('console.log(J(r))', 'console.log(JSON.stringify(r))');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: s.root, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env } });
  return r.stdout.trim() ? JSON.parse(r.stdout.trim().split('\n').pop()) : { code: -1, text: r.stderr };
};

// ---------- the proposal ----------

const A = studio('a');
await check('S1', 'a 33 minute part and 27 classes that run twice: every part is within 10 minutes, the same classes are covered, each once (INVPB09.1, INVPB09.2)', () => {
  const p = A.propose();
  const long = p.before.find((x) => x.filter === F('Career'));
  return [p.ok && p.needed && long.minutes === 33 && long.over && p.twice.length === 27 && p.after.every((x) => x.minutes <= 10 && !x.over)
    && Math.abs(p.after.reduce((n, x) => n + x.minutes, 0) - CLASSES.reduce((n, c) => n + c.sec, 0) / 60) < 0.5,
  { ...p, before: long, after: p.after.map((x) => x.minutes), replace: 0, shards: 0, twice: p.twice.length }];
});
await check('S2', 'the parts of a split keep the read set of the part they come from; small parts that read the same are joined; the rest is told by name what runs elsewhere', () => {
  const p = A.propose();
  const career = p.replace.find((x) => x.from[0] === F('Career'));
  const small = p.replace.find((x) => x.kind === 'whole');
  const rest = p.replace.find((x) => x.kind === 'rest');
  return [career.kind === 'own' && career.to.length >= 4 && small.from.length === 3 && small.to.length === 1 && rest.to.length === 1
    && rest.to[0] === `${REST}&FullyQualifiedName!~Rules.Auto` && rest.reads.length === 2, p.replace];
});
await check('S3', 'a class nobody has timed, or one a branch adds, still runs, in exactly one part', () => {
  const p = A.propose();
  const names = ['Rules.Career.Brand.New.T.Works', 'Rules.Auto.New.Works', 'Rules.Weather.New.Works', 'Rules.Zoo.New.Works'];
  const n = names.map((t) => p.after.filter((x) => ER.filterTakes(x.filter, t)).length);
  return [n.every((x) => x === 1), n];
});
await check('S4', 'a single class over the target is alone and named; a filter that is no list of names and a "$1" entry are left as they are and named', () => {
  const huge = studio('huge', { classes: [{ name: 'Rules.Career.Huge', sec: 1500 }, ...CAREER.slice(0, 3)] }).propose();
  const odd = studio('odd', { rules: { focus: { map: [{ match: '^Sim/(\\w+)/', filter: 'FullyQualifiedName~Rules.$1' }] },
    shards: { filters: ['Category=slow', F('Fuel')], keep: 'reads' } } }).propose();
  return [huge.ok && huge.warnings.some((w) => /OVERSIZED_TEST_FIXTURE: Rules\.Career\.Huge/.test(w)) && odd.ok && odd.unread.join() === 'Category=slow'
    && odd.stay.includes(F('Career')) && odd.replace.every((x) => x.kind !== 'own'), { huge, odd }];
});
await check('S5', 'a system of rules.focus.auto is split with its own files; a system whose name goes on from it keeps its part', () => {
  const classes = [...CAREER, ...cls('CareerMap', 3, 30)];
  const s = studio('auto', { classes, rules: { focus: { auto: { root: 'Sim', paths: ['Sim/{name}/'], filter: 'FullyQualifiedName~Rules.{name}.' } }, shards: { filters: [], keep: 'reads' } } });
  put(path.join(s.repo, 'Sim', 'CareerMap', 'a.cs'), 'm\n');
  commit(s.repo, 'map');
  const p = s.propose();
  const map = p.after.find((x) => x.filter === 'FullyQualifiedName~Rules.CareerMap.');
  return [p.ok && p.stay.length === 0 && p.replace.length === 1 && p.after.length >= 5 && p.after.every((x) => x.minutes <= 10) && map.minutes === 1.5, p];
});

// ---------- the decision, and the check that runs it ----------

await check('S6', 'before it is taken the real rules check runs the studio\'s own parts, 27 classes twice; the overseer is told once', () => {
  const { r, runs } = A.full();
  const twice = [...times(runs).values()].filter((n) => n === 2).length;
  const again = A.full();
  const told = fs.readFileSync(process.env.AGENT_EVENTS_FILE, 'utf8').split('\n').filter((l) => l.includes('engine.test_split'));
  return [r.status === 'pass' && twice === 27 && again.r.status === 'pass' && told.length === 1 && /33 min/.test(told[0]) && /"to":"overseer"/.test(told[0]), { status: r, twice, told }];
});
await check('S7', 'a worker cannot take it, nor can anyone without a name; once taken, the next rules check runs every class once, no part over 10 minutes', () => {
  const no = [cli(A, ['accept', 'x'], { STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-1' }), cli(A, ['accept'])];
  const own = A.full().runs.length;
  const yes = cli(A, ['accept', 'overseer-a']);
  const { r, runs } = A.full();
  const secs = runs.map((x) => x.ran.reduce((n, c) => n + CLASSES.find((y) => y.name === c).sec, 0));
  return [no.every((x) => x.code === 3 && /^Refused/.test(x.text)) && own === 6 && yes.code === 0 && r.status === 'pass' && once(runs) && Math.max(...secs) <= 600,
    { no, own, yes, r, secs, n: [...times(runs)].filter(([, n]) => n > 1) }];
});
await check('S8', 'taken once, it follows the times with the classes that fit left where they are; another layout in game.json takes it back; drop ends it', () => {
  const file = path.join(A.root, '.studio', 'engine', 'unity-test-split.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const was = read().replace.find((x) => x.from[0] === F('Career')).to;
  SH.recordFixtures(A.root, { engine: 'unity', platform: 'headless', tests: [{ name: 'Rules.Career.T03.Works', seconds: 210, cls: 'Rules.Career.T03' }] });
  A.full();
  const now = read().replace.find((x) => x.from[0] === F('Career')).to;
  const game = path.join(A.root, 'studio', 'game.json');
  const text = fs.readFileSync(game, 'utf8');
  fs.writeFileSync(game, text.replace('Rules.Fuel"', 'Rules.Fuel."'));
  const other = A.full().runs.some((x) => x.filter === F('Career'));
  fs.writeFileSync(game, text);
  cli(A, ['accept', 'overseer-a']);
  const back = A.full().runs.some((x) => x.filter === F('Career'));
  const drop = cli(A, ['drop', 'overseer-a']);
  return [J(was) === J(now) && other && !back && drop.code === 0 && A.full().runs.some((x) => x.filter === F('Career')), { was, now, other, back, drop }];
});
await check('S9', 'no times are kept: the reason names the setting, and no layout of the studio\'s own is a reason too', () => {
  const none = studio('none', { times: false }).propose();
  const lanes = studio('lanes', { rules: { shards: undefined } }).propose();
  return [!none.ok && /rules\.times/.test(none.why) && !lanes.ok && /there is no layout/.test(lanes.why), { none: none.why, lanes: lanes.why }];
});

// ---------- parts that run at once ----------

const TWO = { focus: { map: [{ match: '^Sim/Weather/', filter: F('Weather') }], split: true, splitMax: 2, splitGb: 0.01 }, shards: { filters: [F('Fuel')] } };
const some = CLASSES.filter((c) => /Weather|Fuel/.test(c.name));
/** What two parts at once leave in the kept times, and the result files they wrote. */
function atOnce(name, o) {
  const s = studio(name, { rules: TWO, classes: some, times: false, wait: 700, ...o });
  // The machine's own worker cap is turned off, and its free RAM given: this host may be too small for two.
  const { r, runs } = s.full({ env: { ...process.env, STUDIO_RAM_FLOOR_GB: '0', STUDIO_MACHINE_SCAN: 'off' }, run: (a) => ER.runRulesAt({ ...a, freeGb: () => 32 }) });
  return { status: r.status, atOnce: r.splitAtOnce, files: new Set(runs.map((x) => x.out)).size,
    kept: [...SH.timingsOf(s.root, 'unity', 'headless').keys()].filter((c) => some.some((x) => x.name === c)).length };
}
await check('T1', 'two parts at once write two times files, and the kept times hold the classes of both', () => {
  const x = atOnce('two');
  return [x.status === 'pass' && x.atOnce === 2 && x.files === 2 && x.kept === some.length, x];
});
await check('T2', '"{part}" in the command names a file of the game\'s own; a run of one command keeps the plain name', () => {
  const x = atOnce('mark', { out: 'Results/mine-{part}.trx', rules: { ...TWO, times: 'Results/mine-*.trx' } });
  const plain = [TS.partCommand('t --log times.trx', '', 'R/times.trx'), TS.partCommand('t --log times-{part}.trx', '', ''), TS.partCommand('t', 'A', 'R/times.trx')];
  return [x.status === 'pass' && x.files === 2 && x.kept === some.length && J(plain) === J(['t --log times.trx', 't --log times-all.trx', 't']), { x, plain }];
});

// ---------- Play Mode ----------

await check('P1', 'a Play Mode run of 50 minutes goes to the land script in parts of at most 20 with each class once; a short one, and one with no times, whole', () => {
  const s = studio('play');
  const play = [...cls('View', 10, 240), ...cls('Hud', 10, 60)];
  SH.recordFixtures(s.root, { engine: 'unity', platform: 'PlayMode', tests: play.map((c) => ({ name: `${c.name}.Works`, seconds: c.sec, cls: c.name })) });
  const hint = (sel, root = s.root) => X2.costHints({ root, engine: 'unity', repo: s.repo, s: { cfg: { compileReuse: false } } }, sel, null).playParts;
  const parts = hint({ mode: 'full', filter: '' }) || [];
  const rest = play.map((c) => c.name).filter((c) => !parts.at(-1)?.without.includes(c));
  const lists = [...parts.slice(0, -1).map((x) => x.run), rest];
  const min = lists.map((l) => l.reduce((n, c) => n + play.find((x) => x.name === c).sec, 0) / 60);
  return [parts.length >= 3 && new Set(lists.flat()).size === 20 && lists.flat().length === 20 && Math.max(...min) <= 20
    && !hint({ mode: 'focus', filter: 'Rules.Hud' }) && !hint({ mode: 'full', filter: '' }, studio('noplay').root) && !hint({ mode: 'skip', filter: '' }), { parts, min }];
});

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`PB-09 verify summary: ${count.pass}/${count.pass + count.fail} PASS`);
process.exitCode = count.fail ? 1 : 0;
