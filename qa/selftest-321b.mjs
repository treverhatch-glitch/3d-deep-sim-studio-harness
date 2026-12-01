/**
 * qa/selftest-321b.mjs — 3.21 (b): a by-name run that finds no test on a smaller tree is not a reason to give up by-name
 * narrowing. A lane adds the failing test; trees without that lane have no such test, so "No test matches" there means
 * "not red here". Only a filter that matches nothing even on the red batch does not fit the runner. The stand-in runner
 * prints a test per file it finds (Sim/New/New.cs is the added test) and runs a FullyQualifiedName~ filter by name.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest321B({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s321b-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const env = { ...process.env, ...ident, STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_HEAVY_SLOTS: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_TEST_FREEMEM_MB: '64000', STUDIO_VISUAL_GATE: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off' };
  for (const k of Object.keys(env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) env[k] = '';
  const S = path.join(tmpRoot, `321b-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const u = fileUrlOf(S);
  let pn = 0;
  const probe = (code, extra = {}) => {
    const f = path.join(S, `.probe-321b-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...env, AGENT_EVENTS_FILE: path.join(S, '.studio', 'ev-321b.jsonl'), STUDIO_MAIN_ROOT: S, ...extra }, encoding: 'utf8', timeout: 300000 });
    try { fs.rmSync(f, { force: true }); } catch { /* swept */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2000) }; }
  };
  const reset = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks', 'line']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); };
  let rn = 0;
  const engineRepo = (lanes) => {
    const R = path.join(T, `repo-${++rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    for (const [f, t] of Object.entries({ 'Sim/Base/Base.cs': 'class Base { }\n', 'notes.txt': 'n\n' })) write(R, f, t);
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev');
    const heads = {};
    for (const [br, files] of Object.entries(lanes)) {
      g(R, 'checkout', '-q', '-B', br, 'port/main');
      for (const [f, t] of Object.entries(files)) write(R, f, t);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', `${br} work`);
      heads[br] = g(R, 'rev-parse', br).stdout.trim();
      g(R, 'checkout', '-q', 'dev');
    }
    return { R, heads, tip: g(R, 'rev-parse', 'port/main').stdout.trim() };
  };
  // ALL runs every test; a filter runs the named ones. FITS=0: a filter never matches anything.
  const stub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs';
const [ctl, filter = 'ALL', fits = '1'] = process.argv.slice(2);
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const tests = [{ name: 'Game.Tests.Base.Works', src: read('Sim/Base/Base.cs') }, { name: 'Game.Tests.New.Works', src: read('Sim/New/New.cs') }].filter((t) => t.src !== null);
const sel = filter === 'ALL' ? tests : fits === '0' ? [] : tests.filter((t) => filter.split('|').some((x) => t.name.includes(x.replace(/^\\s*FullyQualifiedName~/, ''))));
fs.appendFileSync(ctl + '-rules.jsonl', JSON.stringify({ filter }) + '\\n');
if (!sel.length) { console.log('No test matches the given testcase filter ' + filter); process.exit(0); }
let failed = 0;
for (const t of sel) { if (t.src.includes('BAD')) { failed += 1; console.log('  Failed ' + t.name + ' [3 ms]'); console.log('  Error Message:'); console.log('   wrong'); } else console.log('  Passed ' + t.name + ' [1 ms]'); }
process.exit(failed ? 1 : 0);
`);
  const runsOf = (ctl) => { try { return fs.readFileSync(`${ctl}-rules.jsonl`, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).filter); } catch { return []; } };
  const setup = (E, ctl, fits = '1') => setEngines({ unity: { land: 'node -e 0', target: 'port/main', cwd: fwd(E.R), timeoutMin: 5, batchMax: 4, rules: { test: `node "${fwd(stub)}" "${fwd(ctl)}" ALL`, focus: { test: `node "${fwd(stub)}" "${fwd(ctl)}" "{filter}" ${fits}`, map: [], fullEveryHours: 0 }, byName: true } } });
  const GATE = `import { rulesConfig, rulesGate } from ${u('harness/engine-rules.mjs')};
import { chainOnTarget } from ${u('harness/unity-train.mjs')};
const cfg = rulesConfig('unity', { root: process.cwd() });
const repo = process.env.REPO; const logs = [];
const r = rulesGate({ engine: 'unity', repo, tip: process.env.TIP, lanes: JSON.parse(process.env.LANES), cfg, from: [repo], root: process.cwd(), id: 'g', owe: true, log: (m) => logs.push(String(m)), chain: (t, ls) => chainOnTarget(repo, t, ls, 'g321', 'unity') });
console.log(JSON.stringify({ kept: r.kept.map((l) => l.task), dropped: r.dropped.map((d) => d.lane.task), green: Boolean(r.green), skipped: Boolean(r.skipped), runs: r.runs, filtered: r.filtered?.runs, whole: r.wholeRuns?.runs, why: r.why, logs: logs.filter((l) => /by name|ran no test|not in this tree|target itself/.test(l)) }));`;
  const gate = (E, ls) => probe(GATE, { REPO: E.R, TIP: E.tip, LANES: JSON.stringify(ls.map((b) => ({ task: b, branch: b, head: E.heads[b] }))) });
  const NEW = { 'Sim/New/New.cs': 'class New { BAD }\n' };
  const ABSENT = /the failing tests are not in this tree \(no lane in it adds them\): not red here/;
  const J = (x) => JSON.stringify(x).slice(0, 2800);

  try {
    {
      reset();
      const E = engineRepo({ a: { 'notes.txt': 'n1\n' }, b: { 'notes.txt': 'n2\n' }, bad: NEW });
      const ctl = path.join(T, 'ctl-1');
      setup(E, ctl);
      gate(E, ['a', 'b']);
      const n0 = runsOf(ctl).length;
      const r = gate(E, ['a', 'b', 'bad']);
      const rr = runsOf(ctl).slice(n0);
      await guard('3.21 (b1) the last of three lanes adds a failing test and every smaller tree prints "No test matches": it is handed back, only the batch run was whole, every narrowing run was by name, the log says the tests are not in this tree; the survivors had a whole green before (fails before the change: the first such answer turned by-name off and every step ran the whole suite)', () => [
        r.dropped?.join() === 'bad' && r.kept?.join() === 'a,b' && r.whole === 1 && rr.filter((f) => f === 'ALL').length === 1 && r.logs?.some((l) => ABSENT.test(l)) && !r.logs?.some((l) => /ran no test/.test(l)), J({ r, rr })]);
    }
    {
      reset();
      const E = engineRepo({ a: { 'notes.txt': 'n1\n' }, bad: NEW, c: { 'notes.txt': 'n3\n' } });
      const ctl = path.join(T, 'ctl-2');
      setup(E, ctl);
      gate(E, ['a', 'c']);
      const n0 = runsOf(ctl).length;
      const r = gate(E, ['a', 'bad', 'c']);
      const rr = runsOf(ctl).slice(n0);
      await guard('3.21 (b2) the lane that adds the failing test is in the middle: the tree of the first lane has no such test (not red here), the first two lanes are red by name; the middle lane is handed back with whole runs only once (fails before the change: whole runs after the first "No test matches")', () => [
        r.dropped?.join() === 'bad' && r.kept?.join() === 'a,c' && r.whole === 1 && rr.filter((f) => f === 'ALL').length === 1 && r.logs?.some((l) => ABSENT.test(l)), J({ r, rr })]);
    }
    {
      reset();
      const E = engineRepo({ a: { 'notes.txt': 'n1\n' }, bad: { 'Sim/Base/Base.cs': 'class Base { BAD }\n' }, c: { 'notes.txt': 'n3\n' } });
      const ctl = path.join(T, 'ctl-3');
      setup(E, ctl, '0');
      const r = gate(E, ['a', 'bad', 'c']);
      const rr = runsOf(ctl);
      await guard('3.21 (b3) a filter that matches nothing even on the red batch does not fit the runner: today\'s message and whole runs from then on, with exactly two by-name runs (the target, then one confirming run on the whole batch); the lane is still handed back', () => [
        r.dropped?.join() === 'bad' && r.filtered === 2 && rr.filter((f) => f !== 'ALL').length === 2 && r.logs?.some((l) => /ran no test.*whole runs/.test(l)) && !r.logs?.some((l) => ABSENT.test(l)), J({ r, rr })]);
    }
    {
      reset();
      const E = engineRepo({ bad: NEW });
      const ctl = path.join(T, 'ctl-4');
      setup(E, ctl);
      const r = gate(E, ['bad']);
      await guard('3.21 (b4) the target asked by name has no such test: it is not red and not "not runnable", the check judges the lane and hands it back (fails before the change: the by-name target run fell back to a whole run of the target and the by-name steps were off)', () => [
        r.dropped?.join() === 'bad' && !r.skipped && r.logs?.some((l) => /on the target itself the check is pass \(the failing tests by name\)/.test(l)) && r.whole === 1, J(r)]);
    }
    {
      reset();
      const E = engineRepo({ a: { 'notes.txt': 'n1\n' }, b: { 'notes.txt': 'n2\n' }, bad: NEW });
      const ctl = path.join(T, 'ctl-5');
      setup(E, ctl);
      const r = gate(E, ['a', 'b', 'bad']);
      const rr = runsOf(ctl);
      await guard('3.21 (b5) a tree that was only "not red here" is no kept green: the two lanes left were such a prefix tree, and their whole check still runs the whole suite (exactly two whole runs: the batch, then the survivors) and is green (fails before the change: the narrowing ran whole)', () => [
        r.dropped?.join() === 'bad' && r.green === true && r.whole === 2 && rr.filter((f) => f === 'ALL').length === 2 && rr[rr.length - 1] === 'ALL', J({ r, rr })]);
    }
  } finally {
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* swept */ }
  }
}
