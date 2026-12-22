#!/usr/bin/env node
/**
 * qa/verify-pb-04-reuse.mjs — PB-04: a train restarted without a lane keeps every rules part the lane's files are not
 * read by; one compile per tree per train. The rules check, its keys and its records are the real
 * ones over a temp engine repo (the test command is a stand-in that logs each run); the compile checks are two real engine
 * trains with a stand-in land command that says what it honours.   node qa/verify-pb-04-reuse.mjs [--root <checkout>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checker, git, imp, worldKit, write } from './verify-pb-02-eject.mjs';

const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pb04-')));
for (const k of Object.keys(process.env)) if (/^(STUDIO_|AGENT_)/.test(k)) delete process.env[k];
Object.assign(process.env, { AGENT_EVENTS_FILE: path.join(T, 'events.jsonl'), STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0' });
const { ok, end } = checker();
const fwd = (p) => p.split(path.sep).join('/');
const { withRulesSkip } = await imp('harness/rules-skip.mjs');
const { rulesGate, rulesConfig } = await imp('harness/engine-rules.mjs');
const { chainOnTarget } = await imp('harness/unity-train.mjs');
const R = await imp('harness/train-restart.mjs');

// ---------- the rules check ----------
const CMD = `import fs from 'node:fs';
const f = process.argv[3]; fs.appendFileSync(process.argv[2], f + '\\n');
const s = /^Cat=(S\\d)$/.exec(f)?.[1];
if (s && fs.existsSync('Sim/' + s + '/bad.txt')) { console.log('Failed Game.' + s + '.T1 [1 ms]\\nFailed! - Failed: 1, Passed: 1'); process.exit(1); }
console.log('Passed! - Failed: 0, Passed: 2');`;
let n = 0;
/** A studio, an engine repo with nine systems, and lanes: { task: { file: text } }. check(id, tasks) is one batch rules check. */
function world({ lanes, rules = {}, shards = {}, focus = {} }) {
  n += 1;
  const root = path.join(T, `w${n}`, 'studio-root'); const repo = path.join(T, `w${n}`, 'engine');
  const runsAt = path.join(T, `w${n}`, 'runs.txt'); const cmd = write(path.join(T, `w${n}`), 'cmd.mjs', CMD);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  for (let i = 0; i < 9; i += 1) write(repo, `Sim/S${i}/a.cs`, 'a\n');
  write(repo, 'Art/base.mat', 'b\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'start');
  const tip = git(repo, 'rev-parse', 'HEAD');
  const list = Object.entries(lanes).map(([task, files]) => {
    git(repo, 'checkout', '-q', '-b', `feat/${task}`, 'main');
    for (const [f, t] of Object.entries(files)) write(repo, f, t);
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', task);
    return { task, branch: `feat/${task}`, head: git(repo, 'rev-parse', 'HEAD') };
  });
  git(repo, 'checkout', '-q', 'main');
  const test = `node "${fwd(cmd)}" "${fwd(runsAt)}" {filter}`;
  const unity = { land: 'node x.mjs {branches}', cwd: fwd(repo), gateWorktree: fwd(repo), target: 'main', rules: { test: test.replace('{filter}', 'whole'),
    focus: { test, map: [{ match: '^Sim/(S\\d)/', filter: 'Cat=$1' }], smoke: 'Smoke', split: true, join: '|', ...focus }, shards: { keep: 'reads', ...shards }, ...rules } };
  write(root, 'studio/game.json', JSON.stringify({ engines: { unity } }));
  const cfg = rulesConfig('unity', { root, repo, ref: 'main', engineCfg: unity });
  const ran = () => (fs.existsSync(runsAt) ? fs.readFileSync(runsAt, 'utf8').split('\n').filter(Boolean) : []);
  const check = (id, tasks, more = {}) => {
    const log = []; const before = ran().length;
    const batch = list.filter((l) => tasks.includes(l.task));
    const r = withRulesSkip(rulesGate)({ engine: 'unity', repo, tip, lanes: batch, cfg, root, id, env: { ...process.env }, log: (m) => log.push(String(m)),
      chain: (t, ls) => chainOnTarget(repo, t, ls, id, 'unity', { union: [] }), ...more });
    return { r, log, line: log.find((l) => l.startsWith('[restart-reuse] reason=')) || '', ran: ran().slice(before) };
  };
  return { root, repo, tip, list, cfg, check };
}
const code = (k) => Object.fromEntries(Array.from({ length: k }, (_, i) => [`T-${i}`, { [`Sim/S${i}/a.cs`]: `lane ${i}\n` }]));
const ART = { 'T-9': { 'Art/barrel.mat': 'm\n', 'Art/barrel.png': 'p\n' } };
const ids = (k) => Array.from({ length: k }, (_, i) => `T-${i}`);
const tail = (x) => ({ line: x.line, ran: x.ran, why: x.r.why, log: x.log.slice(-6) });

async function rulesReuse() {
  // The batch a decision restarts: exactly the running one less the held lane.
  const all = [...ids(9), 'T-9'];
  const rest = R.restartBatch({ running: all, held: ['T-9'], queued: all });
  const paths = { rules: { paths: ['Sim'] } };
  {
    const w = world({ lanes: { ...code(9), ...ART }, ...paths });
    const a = w.check('TR1', all);
    const b = w.check('TR2', rest);
    ok('PB04-1', 'a green batch of 10, one art lane held: the restart says rules=10/10 kept and runs no rules part', a.r.green && a.ran.length === 10 && rest.length === 9
      && /reason=shrink_only rules=10\/10 /.test(b.line) && b.ran.length === 0 && b.r.green, { first: tail(a), restart: tail(b) });
    const c = w.check('TR3', rest.slice(1));
    ok('PB04-1-CODE', 'a code lane held after that: its own part and the smoke part run again, the other eight stay, also those the parent itself had kept',
      /rules=8\/10 /.test(c.line) && c.ran.slice().sort().join() === 'Cat=S0,Smoke' && c.r.green, tail(c));
  }
  {
    const w = world({ lanes: { ...code(9), ...ART } });
    w.check('TR1', all);
    const b = w.check('TR2', rest);
    ok('PB04-LOOSE', 'with no rules.paths an art file may be read by any part: all run again, and the log says which setting ends that', b.ran.length === 10 && /rules=0\/10 /.test(b.line)
      && b.log.some((l) => /all 10 rules parts run again for 2 file\(s\) no part names \(Art\).*looseRestOnly/.test(l)), tail(b));
    const s = world({ lanes: { ...code(9), ...ART }, shards: { looseRestOnly: ['^Art/'] } });
    s.check('TR1', all);
    const t = s.check('TR2', rest);
    ok('PB04-LOOSE-SET', 'and with rules.shards.looseRestOnly naming the art folder only the whole-tree part runs', t.ran.join() === 'Smoke' && /rules=9\/10 /.test(t.line), tail(t));
  }
  {
    // Every check is a full sharded one, and no sharded run was fresh for a day: the backstop is due.
    const w = world({ lanes: { ...code(9), ...ART }, shards: { rest: 'Rest', looseRestOnly: ['^Art/'] }, focus: { fullEveryHours: 0 } });
    const st = path.join(w.root, '.studio', 'engine', 'unity-rules.json');
    const due = () => { const j = JSON.parse(fs.readFileSync(st, 'utf8')); delete j.shardsFreshAt; fs.writeFileSync(st, JSON.stringify(j)); };
    const a = w.check('TR1', all);
    due();
    const b = w.check('TR2', rest);
    ok('PB04-1-FULL', 'the same in a full sharded check whose backstop is due: the nine greens this restart proved answer, the two whole-tree parts run, and the backstop stays due',
      a.r.green && a.ran.length === 11 && /rules=9\/11 /.test(b.line) && b.ran.slice().sort().join() === 'Rest,Smoke' && b.r.green && !JSON.parse(fs.readFileSync(st, 'utf8')).shardsFreshAt, { a: tail(a), b: tail(b) });
    const K = await imp('harness/rules-kept.mjs');
    const hit = Object.values(JSON.parse(fs.readFileSync(st, 'utf8')).parts).find((x) => x.carried);
    const later = (h) => Boolean(hit) && K.provedNow?.(hit, w.cfg, Date.now() + h * 3600000);
    ok('PB04-1-BOUND', 'such a proof lasts 6 h, and never longer than the green itself may answer (rules.shards.freshEveryHours): then the backstop judges the part again',
      later(5) === true && later(7) === false && K.provedNow({ ...hit, at: new Date(Date.now() - 25 * 3600000).toISOString() }, w.cfg) === false, { hit, five: later(5), seven: later(7) });
  }
  {
    const w = world({ lanes: { ...code(9), ...ART }, ...paths });
    w.check('TR1', all);
    const b = w.check('TR1', rest);
    ok('PB04-SAME-TRAIN', 'a train that checks fewer lanes later has its own earlier batch as the parent', /rules=10\/10 .*parent=TR1/.test(b.line) && !b.ran.length, tail(b));
  }
  {
    const w = world({ lanes: { ...code(9), ...ART }, ...paths });
    w.check('TR1', ids(9));
    const more = w.check('TR2', all);
    ok('PB04-ADDED', 'a batch with a lane more than the one before it carries nothing (its own keys still answer)', /reason=non_shrink_restart rules=0\/10 /.test(more.line) && more.r.green, tail(more));
  }
}

// ---------- one compile per tree ----------
const LAND = `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2); const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const say = (x) => fs.appendFileSync(ctl, JSON.stringify({ srcs, only: E.STUDIO_LAND_ONLY || '', ...x }) + '\\n');
console.log('[land-contract] honours v1: STUDIO_LAND_ONLY, run.skipCompile');
if (E.STUDIO_LAND_ONLY === 'compile') { say({ compiled: true }); process.exit(0); }
const skip = JSON.parse(E.STUDIO_ENGINE_TUNE || '{}').run?.skipCompile === true;
console.log(skip ? '[compile] skipped: this tree compiled green' : '[compile] compiling');
git('checkout', '-q', '--detach', 'port/main');
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) process.exit(2);
git('branch', '-f', 'port/main', 'HEAD'); say({ compiled: !skip }); process.exit(0);`;

async function oneCompile() {
  const kit = worldKit('pb04');
  try {
    const stub = write(kit.T, 'compile-land.mjs', LAND);
    const ctl = path.join(kit.T, 'compile-runs.jsonl');
    const gw = path.join(kit.T, 'gate-1');
    const w = kit.world({ files: { 'base.txt': 'b\n', 'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 6000.0.1f1\n' }, lanes: { 'T-201': { 'a.txt': 'a\n' }, 'T-202': { 'b.txt': 'b\n' } }, queue: ['T-201'],
      cfg: { land: `node "${fwd(stub)}" "${fwd(gw)}" "${fwd(ctl)}" {branches}`, compileFirst: true } });
    const runs = () => fs.readFileSync(ctl, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const first = kit.train();
    write(kit.S, '.studio/train/unity-queue.json', JSON.stringify([{ task: 'T-202', agent: 'p', branch: 'feat/t-202', head: w.heads['T-202'], at: new Date().toISOString() }]));
    const at = runs().length;
    const second = kit.train();
    const two = runs().slice(at);
    ok('PB04-2', 'the compile check and the land run of one train on the same tree: one compile, and the land run is told so', first.landed?.join() === 'T-201' && second.landed?.join() === 'T-202'
      && two.length === 2 && two.filter((r) => r.compiled).length === 1 && two[0].only === 'compile' && two[1].compiled === false, { runs: runs(), first: first.message || first, logs: second.logs?.slice(-8), signals: kit.events(/compile_key/) });
    const rec = kit.read('.studio/engine/unity-compiled.json') || [];
    ok('PB04-KEYED', 'every compile record names the engine version and the defines, though the studio set no versionFile', rec.length === 2 && rec.every((r) => r.version === 'm_EditorVersion: 6000.0.1f1' && r.defines === ''), rec);
  } finally { kit.end(); }
}
async function versionFile() {
  const C = await imp('harness/compile-reuse.mjs');
  if (!C.withVersionFile) { ok('PB04-VERSION-FILE', 'harness/compile-reuse.mjs finds the engine\'s version file', false, 'withVersionFile is not there'); return; }
  const repo = path.join(T, 'ver'); fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  const commit = (files) => { for (const [f, t] of Object.entries(files)) write(repo, f, t); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'c'); };
  const of = (cfg, engine = 'unity') => C.withVersionFile(cfg, { engine, repo, ref: 'main' })?.compileReuse;
  commit({ 'a.txt': 'a' });
  const none = of({});
  commit({ 'game/ProjectSettings/ProjectVersion.txt': 'v' });
  const got = { nested: of({})?.versionFile, own: of({ compileReuse: { versionFile: 'my.txt' } }).versionFile, off: of({ compileReuse: false }), other: of({}, 'other') };
  commit({ 'two/ProjectSettings/ProjectVersion.txt': 'v' });
  got.several = of({});
  ok('PB04-VERSION-FILE', 'the engine\'s version file is found at the root or in a project folder; the studio\'s own, the reuse off, no file or several leave the settings as they are',
    none === undefined && got.nested === 'game/ProjectSettings/ProjectVersion.txt' && got.own === 'my.txt' && got.off === false && got.other === undefined && got.several === undefined, { none, got });
  // A record that cannot be written is said, not swallowed.
  const root = path.join(T, 'no-write'); write(root, '.studio/engine/unity-compiled.json/dir.txt', 'x');
  const said = []; const real = process.stderr.write; process.stderr.write = (m) => { said.push(String(m)); return true; };
  let rec; try { rec = C.noteCompileKey(root, 'unity', { tree: 'a'.repeat(40), command: 'x', version: 'v' }); } finally { process.stderr.write = real; }
  ok('PB04-KEY-SAID', 'a compile key that cannot be written is said on stderr', rec === null && said.some((m) => /the compile key of a{10} was not written/.test(m)), { rec, said });
}

try {
  await rulesReuse();
  await versionFile();
  await oneCompile();
} finally { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
end('PB-04');
