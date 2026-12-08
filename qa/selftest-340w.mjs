/**
 * qa/selftest-340w.mjs — 3.40 (w): a rules check that ran every mapped shard again because of files no shard owns says so
 * (shards.loose, one log line, one digest line). Measurement only: whether the measurement throws or answers wrongly,
 * what is kept, what runs and the verdict are those of a run without it. Scaffolding as qa/selftest-330k.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest340W({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340w-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = { ...clean, ...ident, STUDIO_HEAVY_SLOTS: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_TEST_FREEMEM_MB: '64000', CI: '', NODE_OPTIONS: '' };

  const S = path.join(tmpRoot, `340w-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio');
  const u = fileUrlRelSOf(S);
  const R = path.join(T, 'repo');
  fs.mkdirSync(R, { recursive: true });
  g(R, 'init', '-q', '-b', 'port/main');
  for (const [f, t] of Object.entries({ 'Sim/Move/Move.cs': 'class Move { }\n', 'Sim/Fees/Fees.cs': 'class Fees { }\n', 'Smoke/S.txt': 's\n', 'Rest/R.txt': 'r\n' })) write(R, f, t);
  g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
  const stub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs';
fs.appendFileSync(process.argv[2] + '-rules.jsonl', JSON.stringify({ filter: process.argv[3] }) + '\\n');
if (fs.existsSync(process.argv[2] + '-fail-' + process.argv[3])) { console.log('  Failed Game.Rules.Tests.Boom [1 ms]'); process.exit(1); }
console.log('  Passed Game.Rules.Tests.Works [1 ms]');
`);
  const ctl = path.join(T, 'ctl');
  // Mapped shards Cat=Move and Cat=Fees; whole-tree Cat=Smoke (reads Smoke/) and Rest (reads Rest/). Common/ is owned by none.
  const setRules = (extra = {}) => write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { target: 'port/main', cwd: fwd(R), rules: {
    test: `node "${fwd(stub)}" "${fwd(ctl)}" ALL`,
    focus: { test: `node "${fwd(stub)}" "${fwd(ctl)}" "{filter}"`, map: [{ match: '^Sim/(Move|Fees)/', filter: 'Cat=$1' }], smoke: 'Cat=Smoke', fullEveryHours: 24 },
    shards: { keep: 'reads', rest: 'Rest', reads: { smoke: ['^Smoke/'], rest: ['^Rest/'] }, ...extra } } } } }, null, 2)}\n`);
  // One sharded run with a measurement given as source ('' = the real one): what ran, kept, the verdict, the cache's keys, the log.
  let pn = 0;
  const cacheFile = path.join(S, '.studio', 'engine', 'unity-rules.json');
  const warm = (measure = '') => {
    const f = path.join(S, `.probe-340w-${++pn}.mjs`);
    fs.writeFileSync(f, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
import { rulesConfig, shardsRun } from ${u('harness/engine-rules.mjs')};
const root = process.cwd(); const repo = ${JSON.stringify(R)}; const ctl = ${JSON.stringify(`${ctl}-rules.jsonl`)};
const n = () => { try { return fs.readFileSync(ctl, 'utf8').trim().split('\\n').filter(Boolean).length; } catch { return 0; } };
const tip = String(spawnSync('git', ['rev-parse', 'port/main'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout).trim();
const cfg = rulesConfig('unity', { root, repo, ref: 'port/main' });
const k = n(); const logs = [];
const r = shardsRun({ engine: 'unity', repo, sha: tip, cfg, from: [repo], root, id: 'w', log: (m) => logs.push(m)${measure ? `, measure: ${measure}` : ''} });
const ran = fs.readFileSync(ctl, 'utf8').trim().split('\\n').filter(Boolean).slice(k).map((l) => JSON.parse(l).filter).sort();
let keys = []; try { keys = Object.keys(JSON.parse(fs.readFileSync(${JSON.stringify(cacheFile)}, 'utf8')).parts || {}).sort(); } catch {}
const s = r.shards || {};
console.log(JSON.stringify({ ran, green: r.status === 'pass', status: r.status, kept: s.kept, keptOther: s.keptOther, nRan: s.ran, keys, loose: s.loose || null, line: logs.find((l) => /no shard owns/.test(l)) || '' }));`);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...base, STUDIO_MAIN_ROOT: S, AGENT_EVENTS_FILE: path.join(S, '.studio', 'events-340w.jsonl') }, encoding: 'utf8', timeout: 400000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    try { return JSON.parse(String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop()); } catch { return { _raw: out(r).slice(-2000) }; }
  };
  const J = (x) => JSON.stringify(x, (k, v) => (k === 'keys' ? v.length : v)).slice(0, 2800);
  const commit = (rel, text, m) => { write(R, rel, text); g(R, 'add', '-A'); g(R, 'commit', '-qm', m); };

  try {
    setRules();
    warm();
    commit('Common/X.cs', 'class X { }\n', 'loose file');
    const a = warm();
    await guard('3.40 (w1) a lane changes one file no shard owns: both mapped shards run again, shards.loose names its folder (files 1, shards 2 of 2) and the log line says so (fails before: no field)', () => [
      a.ran.join() === 'Cat=Fees,Cat=Move' && a.loose?.files === 1 && a.loose.shards === 2 && a.loose.of === 2 && a.loose.dirs?.[0]?.dir === 'Common' && a.loose.sample.join() === 'Common/X.cs' && /2 shard\(s\) ran again because of 1 file\(s\) no shard owns \(Common\/ 1\)/.test(a.line), J({ a })]);

    commit('Sim/Fees/Fees.cs', 'class Fees { int f; }\n', 'owned file');
    const b = warm();
    await guard('3.40 (w2) a lane changes only a file one shard owns: that shard runs alone and there is no loose field (fails before: n/a, guards the new field)', () => [
      b.ran.join() === 'Cat=Fees' && b.loose === null && b.line === '', J({ b })]);

    setRules({ looseRestOnly: ['^Common/'] });
    commit('Sim/Fees/Fees.cs', 'class Fees { int g; }\n', 'fees');
    commit('Sim/Move/Move.cs', 'class Move { int g; }\n', 'move');
    warm();
    commit('Common/Y.cs', 'class Y { }\n', 'loose file under looseRestOnly');
    const c = warm();
    await guard('3.40 (w3) the changed loose file is under rules.shards.looseRestOnly: the mapped shards are kept and there is no loose field', () => [
      c.ran.length === 0 && c.loose === null && c.line === '' && c.green, J({ c })]);

    // w4: the digest line, from two real results.
    setRules();
    warm();
    const ev = (ms) => ({ type: 'engine.rules', ts: new Date().toISOString(), meta: { ms, shards: { n: 4, loose: a.loose } } });
    const looseDigestLine = (await import(pathToFileURL(path.join(dir, 'harness', 'engine-rules.mjs')).href)).looseDigestLine || (() => 'no digest function');
    const { buildDigest } = await import(pathToFileURL(path.join(dir, 'harness', 'digest.mjs')).href);
    const one = looseDigestLine([ev(600000)]);
    const two = looseDigestLine([ev(600000), ev(1200000)]);
    const old = looseDigestLine([ev(600000), { ...ev(600000), ts: new Date(Date.now() - 2 * 86400000).toISOString() }]);
    const dg = await buildDigest({ events: [ev(600000), ev(1200000)], root: S });
    await guard('3.40 (w4) the digest names the folder and the minutes after two such checks within a day, and says nothing after one (or one plus an old one); buildDigest carries it (fails before: no line)', () => [
      one === '' && old === '' && /2 checks in 24 h/.test(two) && /under Common\//.test(two) && /\(30 min\)/.test(two) && dg.text.includes(two), J({ one, two, old })]);

    // w-i1: the tree after a loose change, green and with a red shard, run under the real measurement, a throwing one,
    // a wrong one and none: the same shards kept and run, the same keys and verdict. The cache is put back before each.
    const snap = () => fs.readFileSync(cacheFile);
    const variants = { none: '() => null', real: '', throws: '() => { throw new Error("boom"); }', wrong: '() => ({ files: 99, dirs: [], sample: [], shards: 99, of: 99 })' };
    const same = (x, y) => J({ ...x, loose: 0, line: 0 }) === J({ ...y, loose: 0, line: 0 });
    const outcome = {};
    for (const red of [false, true]) {
      const base = snap();
      commit(`Common/I${red ? 'r' : 'g'}.cs`, 'class I { }\n', `loose again ${red}`);
      if (red) fs.writeFileSync(`${ctl}-fail-Cat=Move`, 'x');
      for (const [name, src] of Object.entries(variants)) { fs.writeFileSync(cacheFile, base); outcome[`${name}${red ? 'R' : 'G'}`] = warm(src); }
      fs.rmSync(`${ctl}-fail-Cat=Move`, { force: true });
    }
    const o = outcome;
    await guard('3.40 (w-i1) a measurement that throws or answers wrongly changes nothing: kept, ran, the verdict and the kept keys are those of a run without it, for a green tree and one with a red shard (the wrong answer adds a field only; the throw adds none)', () => [
      ['G', 'R'].every((t) => ['real', 'throws', 'wrong'].every((n) => same(o[`${n}${t}`], o[`none${t}`]))) && o.noneG.green && !o.noneR.green && o.noneG.ran.length >= 2 && o.throwsG.loose === null && o.throwsR.loose === null && o.wrongG.loose?.files === 99 && o.realG.loose?.sample.includes('Common/Ig.cs') && o.realG.loose.shards === 2, J(o)]);
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
