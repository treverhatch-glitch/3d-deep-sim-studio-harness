/**
 * qa/selftest-340m.mjs — 3.40 (m): a dropped check ahead leaves a side file with the shard greens it finished; the next
 * rules check says (engine.rules.ahead_missed) how many of its to-run shards had the same keys, and still runs them.
 * Measure only: the run list and the cache are the same with and without the file. Scaffolding as qa/selftest-330k.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest340M({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340m-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = { ...clean, ...ident, STUDIO_HEAVY_SLOTS: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_TEST_FREEMEM_MB: '64000', CI: '', NODE_OPTIONS: '' };

  const S = path.join(tmpRoot, `340m-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const u = fileUrlRelSOf(S);
  const R = path.join(T, 'repo');
  fs.mkdirSync(R, { recursive: true });
  g(R, 'init', '-q', '-b', 'port/main');
  for (const [f, t] of Object.entries({ 'Sim/Move/Move.cs': 'class Move { }\n', 'Sim/Fees/Fees.cs': 'class Fees { }\n', 'Smoke/S.txt': 's\n', 'Rest/R.txt': 'r\n' })) write(R, f, t);
  g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
  const stub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs';
fs.appendFileSync(process.argv[2] + '-rules.jsonl', JSON.stringify({ filter: process.argv[3] }) + '\\n');
console.log('  Passed Game.Rules.Tests.Works [1 ms]');
`);
  const ctl = path.join(T, 'ctl');
  write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { target: 'port/main', cwd: fwd(R), rules: {
    test: `node "${fwd(stub)}" "${fwd(ctl)}" ALL`,
    focus: { test: `node "${fwd(stub)}" "${fwd(ctl)}" "{filter}"`, map: [{ match: '^Sim/(Move|Fees)/', filter: 'Cat=$1' }], smoke: 'Cat=Smoke', fullEveryHours: 24 },
    shards: { keep: 'reads', rest: 'Rest', reads: { smoke: ['^Smoke/'], rest: ['^Rest/'] } } } } } }, null, 2)}\n`);
  const evFile = path.join(S, '.studio', 'events-340m.jsonl');
  const cacheFile = path.join(S, '.studio', 'engine', 'unity-rules.json');
  const sideFile = path.join(S, '.studio', 'engine', 'unity-ahead-dropped.json');
  const aheadFile = path.join(S, '.studio', 'engine', 'unity-rules-ahead.json');
  const outFile = path.join(S, '.studio', 'engine', 'unity-rules-ahead-out.json');
  let pn = 0;
  const probe = (body) => {
    const f = path.join(S, `.probe-340m-${++pn}.mjs`);
    fs.writeFileSync(f, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
import { rulesConfig, shardsRun } from ${u('harness/engine-rules.mjs')};
import { aheadVerdict } from ${u('harness/rules-ahead.mjs')};
const root = process.cwd(); const repo = ${JSON.stringify(R)}; const ctl = ${JSON.stringify(`${ctl}-rules.jsonl`)};
const n = () => { try { return fs.readFileSync(ctl, 'utf8').trim().split('\\n').filter(Boolean).length; } catch { return 0; } };
${body}`);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...base, STUDIO_MAIN_ROOT: S, AGENT_EVENTS_FILE: evFile }, encoding: 'utf8', timeout: 400000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    try { return JSON.parse(String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop()); } catch { return { _raw: out(r).slice(-2000) }; }
  };
  const warm = () => { fs.rmSync(evFile, { force: true }); return probe(`const tip = String(spawnSync('git', ['rev-parse', 'port/main'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout).trim();
const cfg = rulesConfig('unity', { root, repo, ref: 'port/main' }); const k = n();
const r = shardsRun({ engine: 'unity', repo, sha: tip, cfg, from: [repo], root, id: 'm' });
console.log(JSON.stringify({ ran: fs.readFileSync(ctl, 'utf8').trim().split('\\n').filter(Boolean).slice(k).map((l) => JSON.parse(l).filter).sort(), green: r.status === 'pass' }));`); };
  const missed = () => { try { return fs.readFileSync(evFile, 'utf8').split('\n').filter((l) => l.includes('engine.rules.ahead_missed')).map((l) => JSON.parse(l)); } catch { return []; } };
  const cache = () => JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  const blank = () => fs.writeFileSync(cacheFile, JSON.stringify({ trees: {}, runs: [], parts: {} }));
  // Times aside: the fields, and the seconds a verdict's sentence carries ("passed (1 s, 4 shard(s))": 0 or 1 by the machine's load).
  const TIMES = ['at', 'ms', 'seconds', 'runs', 'shardsFreshAt', 'measured'];
  const shape = () => JSON.stringify(cache(), (k, v) => (TIMES.includes(k) ? undefined : k === 'why' && typeof v === 'string' ? v.replace(/\(\d+ s\b/, '(N s') : v));
  const J = (x) => JSON.stringify(x).slice(0, 2800);

  try {
    warm();
    const c0 = cache(); const keys = Object.keys(c0.parts);
    c0.parts[keys[0]].seconds = 30; c0.parts[keys[1]].seconds = 12;
    fs.writeFileSync(cacheFile, JSON.stringify(c0));
    // A dropped check ahead: it added the first two greens (the other two were there before it).
    fs.writeFileSync(aheadFile, JSON.stringify({ train: 't1', tasks: ['a'], verdict: '' }));
    fs.writeFileSync(outFile, JSON.stringify({ state: 'done', status: 'pass', before: { trees: [], parts: keys.slice(2), timedOut: [] } }));
    probe(`await aheadVerdict(root, 'unity', { keep: false, why: 'x' }); console.log('{}');`);
    const side = fs.existsSync(sideFile) ? JSON.parse(fs.readFileSync(sideFile, 'utf8')) : {};
    const sideText = fs.existsSync(sideFile) ? fs.readFileSync(sideFile, 'utf8') : '';

    blank();
    const a = warm(); const ea = missed(); const ca = shape();
    blank(); fs.rmSync(sideFile, { force: true });
    const b = warm(); const cb = shape();
    // 3.51 (f2): shard greens keyed by what they read are kept on a drop, so they are no longer counted as missed.
    await guard('3.40 (m1) a dropped check ahead with two finished greens, then a check whose to-run shards have the same keys: engine.rules.ahead_missed says shards 0 of 4, dropped 0, kept 2 (3.51: reads-keyed greens survive the drop); all four shards STILL RUN as without the file; the side file is gone (fails before: no event)', () => [
      side.parts?.length === 0 && side.kept === 2 && ea.length === 1 && ea[0].meta?.shards === 0 && ea[0].meta?.of === 4 && ea[0].meta?.dropped === 0 && ea[0].meta?.kept === 2 && a.ran.length === 4 && a.ran.join() === b.ran.join() && !fs.existsSync(sideFile), J({ side, ea, a, b })]);
    await guard('3.40 (m5) the cache after the check is the same with and without the side file (times and dates aside)', () => [ca === cb && ca.length > 20, J({ ca: ca.slice(0, 300), cb: cb.slice(0, 300) })]);

    blank();
    fs.writeFileSync(sideFile, JSON.stringify({ at: new Date().toISOString(), parts: [{ filter: 'x', key: 'no-such-key', seconds: 99 }] }));
    const c = warm(); const ec = missed();
    await guard('3.40 (m2) a side file whose keys match none of the shards to run: the event says shards 0 of 4, dropped 1, and the shards run as before', () => [
      ec.length === 1 && ec[0].meta?.shards === 0 && ec[0].meta?.seconds === 0 && ec[0].meta?.of === 4 && ec[0].meta?.dropped === 1 && c.ran.join() === b.ran.join() && !fs.existsSync(sideFile), J({ ec, c })]);

    blank();
    fs.writeFileSync(sideFile, '{"parts": [oops');
    const d = warm(); const ed = missed();
    await guard('3.40 (m3) a corrupt side file: no event, no error, the same shards run', () => [ed.length === 0 && d.green === true && d.ran.join() === b.ran.join(), J({ ed, d })]);

    // Kept (landed unchanged): nothing is written.
    fs.rmSync(sideFile, { force: true });
    fs.writeFileSync(aheadFile, JSON.stringify({ train: 't2', tasks: ['a'], verdict: '' }));
    fs.writeFileSync(outFile, JSON.stringify({ state: 'done', status: 'pass', before: { trees: [], parts: [], timedOut: [] } }));
    probe(`await aheadVerdict(root, 'unity', { keep: true }); console.log('{}');`);
    await guard('3.40 (m4) a check ahead that is kept (its land run landed the batch unchanged) writes no side file', () => [!fs.existsSync(sideFile), `exists=${fs.existsSync(sideFile)}`]);
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
