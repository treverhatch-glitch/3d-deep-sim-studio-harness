/**
 * qa/selftest-340u.mjs — 3.40 (u): the parts of a split rules check, 2 or more at once, start by their usual time, longest
 * first (a part with none on record first, ties in list order). Results, keys, groups and the red part's output stay by
 * part, so a red part that now runs last is still the one named. Scaffolding as qa/selftest-285b.mjs (section 2).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, readJsonlTrimmed as rulesRuns, writeIn as write } from './kit.mjs';

export async function selftest340U({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340u-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_TEST_FREEMEM_MB: '64000', STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340u-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `340u-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340u.jsonl');
  const cacheFile = path.join(S, '.studio', 'engine', 'unity-rules.json');
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code) => {
    const f = path.join(S, `.probe-340u-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S }, encoding: 'utf8', timeout: 300000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const J = (x) => JSON.stringify(x).slice(0, 2800);

  try {
    // ================= the scheduler on a fake clock: time moves only when every running part is waiting =================
    {
      const P = await import(pathToFileURL(path.join(S, 'harness', 'rules-parts.mjs')).href);
      const tick = () => new Promise((r) => setTimeout(r, 0));
      const sim = async (parts, max, extra = {}) => {
        let now = 0;
        const pend = [];
        const starts = [];
        const start = (p, i) => new Promise((res) => { starts.push(i); pend.push({ end: now + p.dur, res, filter: p.filter }); });
        let fin = false;
        const pr = P.runParts({ parts, start, max, gb: 1, floorGb: 0, freeGb: () => 100, pollMs: 1, ...extra }).then((r) => { fin = true; return r; });
        while (!fin) {
          await tick(); await tick(); await tick();
          if (pend.length && !fin) { pend.sort((a, b) => a.end - b.end); const j = pend.shift(); now = j.end; j.res({ status: 'pass', filter: j.filter }); }
        }
        return { r: await pr, wall: now, starts };
      };
      const durs = [30, 1, 1, 1, 1, 29];
      const withUsual = durs.map((d, i) => ({ filter: `P${i}`, dur: d, usual: d }));
      const listOrder = durs.map((d, i) => ({ filter: `P${i}`, dur: d }));
      const a = await sim(withUsual, 3);
      const b = await sim(listOrder, 3);
      await guard('3.40 (u1) six parts, usual times 30, 1, 1, 1, 1, 29, three at once, run on a fake clock: wall time is under what list order gives, and the first three starts are the two long parts and one more (fails before: the same wall time, list order)', () => [
        a.wall < b.wall && b.starts.slice(0, 3).join() === '0,1,2' && a.starts.slice(0, 2).sort().join() === '0,5' && a.starts.length === 6, J({ a: { wall: a.wall, starts: a.starts }, b: { wall: b.wall, starts: b.starts } })]);

      const c = await sim([{ filter: 'A', dur: 5, usual: 5 }, { filter: 'B', dur: 20, usual: 20 }, { filter: 'C', dur: 7 }, { filter: 'D', dur: 10, usual: 10 }], 2);
      await guard('3.40 (u2) a part with no usual time on record starts first, then the timed ones longest first (fails before: list order)', () => [c.starts.join() === '2,1,3,0', J(c.starts)]);

      const redAt = withUsual.map((p, i) => ({ ...p, dur: 1, bad: i === 5 }));
      const startRed = (p) => Promise.resolve({ status: p.bad ? 'red' : 'pass', filter: p.filter });
      const r3 = await P.runParts({ parts: redAt, start: startRed, max: 3, gb: 1, floorGb: 0, freeGb: () => 100, pollMs: 1 });
      const sameSet = a.r.results.map((x) => x.filter).join() === withUsual.map((p) => p.filter).join() && a.r.results.length === 6 && a.r.results.every((x, i) => x.filter === `P${i}`);
      await guard('3.40 (u3) the order changes nothing else: every part runs exactly once, results are in part order (one per part, each its own), and a red part is found by its filter', () => [
        sameSet && new Set(a.starts).size === 6 && r3.results[5]?.status === 'red' && r3.results[5].filter === 'P5' && r3.results.slice(0, 5).every((x) => x === null || (x.status === 'pass' && x.filter.startsWith('P'))), J({ r: a.r.results, r3: r3.results })]);

      const m1 = await sim(withUsual, 1);
      await guard('3.40 (u4) one at a time (max 1) starts in list order', () => [m1.starts.join() === '0,1,2,3,4,5', J(m1.starts)]);
    }

    // ================= the whole check: a made-up engine repo, the real parallel runner =================
    const stub = path.join(T, 'rules-stub.mjs');
    fs.writeFileSync(stub, `import fs from 'node:fs';
const [log, filter] = process.argv.slice(2);
fs.appendFileSync(log, JSON.stringify({ filter: filter ?? null }) + '\\n');
const n = String(filter || '').replace('Category=', '');
let src = '';
try { src = fs.readFileSync('Sim/' + n + '/' + n + '.cs', 'utf8'); } catch { /* no such system */ }
if (src.includes('BAD')) { console.log('  Failed Rules.' + n + '.Adds [3 ms]'); console.log('1 test failed'); process.exit(1); }
console.log('Passed!');
`);
    const NAMES = ['Alpha', 'Beta', 'Gamma', 'Delta'];
    let rn = 0;
    const engineRepo = (bad) => {
      const R = path.join(T, `repo-${++rn}`);
      const GW = path.join(T, `gate-${rn}`);
      fs.mkdirSync(R, { recursive: true });
      g(R, 'init', '-q', '-b', 'port/main');
      for (const n of NAMES) write(R, `Sim/${n}/${n}.cs`, `class ${n} { }\n`);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
      const tip = g(R, 'rev-parse', 'HEAD').stdout.trim();
      g(R, 'checkout', '-q', '-b', 'dev');
      g(R, 'worktree', 'add', '-q', GW, 'port/main');
      g(R, 'checkout', '-q', '-B', 'feat/a', 'port/main');
      for (const n of NAMES) write(R, `Sim/${n}/${n}.cs`, `class ${n} { int a; ${bad.includes(n) ? 'BAD' : ''} }\n`);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', 'feat/a work');
      const head = g(R, 'rev-parse', 'feat/a').stdout.trim();
      g(R, 'checkout', '-q', 'dev');
      return { R, GW, head, tip };
    };
    const seed = (times) => { fs.rmSync(path.join(S, '.studio', 'engine'), { recursive: true, force: true }); if (times) { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify({ trees: {}, runs: [], partStats: Object.fromEntries(Object.entries(times).map(([k, v]) => [`Category=${k}`, { seconds: v, runs: [v], at: new Date().toISOString() }])) })); } };
    // Seeded: Alpha is the shortest part (1 s) and first by name; by usual time it now runs last.
    const USUAL = { Alpha: 1, Beta: 100, Gamma: 90, Delta: 80, Smoke: 5 };
    const direct = (E, name, times, admit = false) => {
      seed(times);
      const rlog = path.join(T, `ran.jsonl`);
      fs.rmSync(rlog, { force: true });
      const cmd = `node "${fwd(stub)}" "${fwd(rlog)}"`;
      setEngines({ unity: { target: 'port/main', cwd: fwd(E.R), rules: { test: `${cmd} ALL`, focus: { test: `${cmd} "{filter}"`, map: [{ match: '^Sim/([A-Za-z]+)/', filter: 'Category=$1' }], smoke: 'Category=Smoke', splitMax: 2, splitGb: 1, fullEveryHours: 24 }, shards: { keep: 'reads' } } } });
      const r = probe(`import { rulesConfig, shardsRun } from ${u('harness/engine-rules.mjs')};
const cfg = rulesConfig('unity', { root: process.cwd(), repo: ${JSON.stringify(E.R)}, ref: 'port/main' });
const logs = [];
const x = shardsRun({ engine: 'unity', repo: ${JSON.stringify(E.R)}, sha: ${JSON.stringify(E.head)}, cfg, from: [${JSON.stringify(E.R)}], root: process.cwd(), id: ${JSON.stringify(name)}, ...(${admit} ? { admit: () => true } : {}), log: (m) => logs.push(String(m)) });
console.log(JSON.stringify({ status: x.status, part: x.part?.filter || null, failures: x.failures || [], tail: x.tail || '', groups: (x.groups || []).map((q) => q.filter + ':' + q.status), nParts: x.shards?.n, atOnce: x.splitAtOnce, logs: logs.filter((l) => /longest first/.test(l)).length, why: String(x.why).slice(0, 200) }));`);
      const ran = rulesRuns(rlog).map((x) => x.filter);
      let cache = {};
      try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* none */ }
      const kept = Object.entries(cache.parts || {}).map(([k, v]) => `${v.filter}=${k}`).sort();
      return { ...r, ran, kept };
    };

    const E1 = engineRepo([]);
    const fast = direct(E1, 'g1', USUAL);
    const slow = direct(E1, 'g0', null);
    await guard('3.40 (u3) the whole check, all green, usual times seeded vs none: the same commands each ran once, the same parts are kept under the same keys, one group per part, and the log line of the split says the order once (fails before: no such line)', () => [
      fast.status === 'pass' && slow.status === 'pass' && fast.nParts === 5 && fast.groups.length === 5 && fast.ran.length === 5 && [...fast.ran].sort().join() === [...slow.ran].sort().join()
        && fast.kept.length === 5 && fast.kept.join() === slow.kept.join() && fast.logs === 1 && fast.atOnce === 2 && new Set(fast.ran).size === 5, J({ f: [fast.status, slow.status, fast.nParts, fast.groups.length, fast.ran.length, fast.kept.length, fast.logs, fast.atOnce], same: fast.kept.join() === slow.kept.join(), fk: fast.kept.map((x) => x.slice(0, 24)), sk: slow.kept.map((x) => x.slice(0, 24)) })]);
    await guard('3.40 (u2b) the whole check: the first two starts are the two parts with the longest usual time (fails before: list order starts the smoke part and the first by name)', () => [
      fast.ran.slice(0, 2).sort().join() === 'Category=Beta,Category=Gamma', J(fast.ran)]);

    const adm = direct(E1, 'g2', USUAL, true);
    const adm0 = direct(E1, 'g3', null, true);
    await guard('3.40 (u4) with admit (every start decided one by one) the parts run one at a time in list order, with usual times or without', () => [adm.status === 'pass' && adm.ran.length === 5 && adm.ran.join() === adm0.ran.join() && adm.ran[0] !== 'Category=Beta' && adm.logs === 0, J({ adm, adm0 })]);

    // ---- I1: the red part is the shortest, so it now runs last ----
    const E2 = engineRepo(['Alpha']);
    const redNew = direct(E2, 'r1', USUAL);
    const redOld = direct(E2, 'r0', null);
    await guard('3.40 (u-i1) ADVERSARIAL: the only red part is the shortest and runs last: the check is red, names Category=Alpha with ITS output, its green is not kept, the four that passed each keep their own key, and the run in list order says the same (fails before: n/a, must stay green)', () => [
      redNew.status === 'red' && redNew.part === 'Category=Alpha' && redNew.failures.length > 0 && redNew.failures.every((f) => f.includes('Alpha')) && /Alpha/.test(redNew.tail) && !/Beta|Gamma|Delta/.test(redNew.tail)
        && redNew.groups.length === 5 && redNew.groups.filter((x) => x.endsWith(':red')).join() === 'Category=Alpha:red' && redNew.groups.filter((x) => x.endsWith(':pass')).length === 4
        && redNew.kept.length === 4 && !redNew.kept.some((x) => x.startsWith('Category=Alpha=')) && redNew.ran.length === 5 && redNew.ran[4] === 'Category=Alpha'
        && redOld.status === 'red' && redOld.part === redNew.part && J(redOld.failures) === J(redNew.failures), J({ redNew, redOld })]);

    // The rules gate over that tree refuses the lane in both orders.
    const gateRun = (E, times) => {
      seed(times);
      const ctl = path.join(T, `gate-ctl-${pn}`);
      setEngines({ unity: { target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, batchMax: 3, rules: {
        test: `node "${fwd(stub)}" "${fwd(ctl)}"`,
        focus: { test: `node "${fwd(stub)}" "${fwd(ctl)}" "{filter}"`, map: [{ match: '^Sim/([A-Za-z]+)/', filter: 'Category=$1' }], smoke: 'Category=Smoke', split: true, splitMax: 2, splitGb: 1, fullEveryHours: 24 } } } });
      return probe(`import { rulesConfig, rulesGate } from ${u('harness/engine-rules.mjs')};
import { chainOnTarget } from ${u('harness/unity-train.mjs')};
const cfg = rulesConfig('unity', { root: process.cwd() });
const repo = ${JSON.stringify(E.R)};
const r = rulesGate({ engine: 'unity', repo, tip: ${JSON.stringify(E.tip)}, lanes: [{ task: 'a', branch: 'feat/a', head: ${JSON.stringify(E.head)} }], cfg, from: [repo], root: process.cwd(), id: 'g', owe: true, log: () => {}, chain: (t, ls) => chainOnTarget(repo, t, ls, 'g340u', 'unity') });
console.log(JSON.stringify({ kept: r.kept.map((l) => l.task), dropped: r.dropped.map((d) => d.lane.task), green: r.green || null, why: String(r.dropped[0]?.why || r.why || '').slice(0, 400) }));`);
    };
    const gNew = gateRun(E2, USUAL);
    const gOld = gateRun(E2, null);
    await guard('3.40 (u-i1) ADVERSARIAL: a rules gate over a tree whose shortest part is red refuses the lane with the failing part named, as in list order: nothing kept, nothing green', () => [
      gNew.dropped?.join() === 'a' && !gNew.kept?.length && !gNew.green && /Alpha/.test(gNew.why) && J({ k: gOld.kept, d: gOld.dropped, g: gOld.green }) === J({ k: gNew.kept, d: gNew.dropped, g: gNew.green }), J({ gNew, gOld })]);

    // ---- second half: two parts fail ----
    const E3 = engineRepo(['Alpha', 'Beta']);
    const two = direct(E3, 't1', USUAL);
    const ownName = two.part?.replace('Category=', '');
    await guard('3.40 (u-i1) ADVERSARIAL: two parts fail (the longest and the shortest): the check is red, it names one of them with its own output, and no group says pass for a part that failed', () => [
      two.status === 'red' && ['Category=Alpha', 'Category=Beta'].includes(two.part) && two.failures.length > 0 && two.failures.every((f) => f.includes(ownName))
        && two.groups.some((x) => x === `${two.part}:red`) && !two.groups.some((x) => /^Category=(Alpha|Beta):pass$/.test(x)) && two.kept.every((x) => !/^Category=(Alpha|Beta)=/.test(x)), J(two)]);
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
