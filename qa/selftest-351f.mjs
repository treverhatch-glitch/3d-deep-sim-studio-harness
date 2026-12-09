/**
 * qa/selftest-351f.mjs — 3.5.1 (f): trains and the machine, from an overseer's live patches on real trains.
 * f1 a train holds its land's RAM only in the stages that run an editor; the session reserve and the land hold agree;
 * a reused pid holds nothing. f2 shard greens keyed by what they read survive a dropped check ahead (a changed file
 * runs again). f3 the red ranker: shadow logs only; on, its clear pick runs after the target check, alone before any
 * hand-back. f4 a failed merge-tree says what happened, runs once more when git did not run, and raises an alert. f5 a
 * failing test with a build-fault word is a red. f6 a run record whose pid is another program now is stale. f7 a
 * detached train's progress is in its out log; each rules part says when it ends. f8 the disk refusal names the copies
 * of the pass; heavy stop waits for the holder to be gone.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, readRunsJsonl, writeIn as write } from './kit.mjs';

export async function selftest351F({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const T = path.join(tmpRoot, `s351f-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  // A part whose code is missing (the tree before 3.5.1) fails as one line instead of ending the unit.
  const section = async (n, fn) => { try { await fn(); } catch (e) { report(`3.51 (${n}) setup`, false, String(e?.stack || e).slice(0, 1500)); } };
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = { ...clean, ...ident, STUDIO_HEAVY_SLOTS: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_TEST_FREEMEM_MB: '64000', CI: '', NODE_OPTIONS: '' };
  // A studio copy as qa/selftest-340m.mjs makes it, for the checks that run harness code in a process of its own.
  const studio = (name) => {
    const S = path.join(tmpRoot, `351f-${name}-${process.pid}`);
    fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
    fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
    g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
    return S;
  };
  let pn = 0;
  const probe = (S, code, env = {}) => {
    const f = path.join(S, `.probe-351f-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...base, STUDIO_MAIN_ROOT: S, AGENT_EVENTS_FILE: path.join(S, '.studio', 'events-351f.jsonl'), ...env }, encoding: 'utf8', timeout: 400000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    try { return JSON.parse(String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop()); } catch { return { _raw: out(r).slice(-2000) }; }
  };

  try {
    // ================= f1: the train's RAM by stage =================
    await section('f1', async () => {
      const { selfIdentity } = await imp('harness/proc-identity.mjs');
      const hb = await imp('harness/heavy-budget.mjs');
      const er = await imp('harness/engine-ram.mjs');
      const R1 = path.join(T, 'f1');
      fs.mkdirSync(path.join(R1, '.studio', 'locks'), { recursive: true });
      const lock = (stage, identity = selfIdentity()) => fs.writeFileSync(path.join(R1, '.studio', 'locks', 'unity-train.lock'), JSON.stringify({ pid: process.pid, identity, at: Date.now(), id: 't1', engine: 'unity', ramGb: 7, ...(stage ? { stage: { name: stage, at: Date.now() } } : {}) }));
      const reserve = () => hb.engineTrainReserve(R1, [], { env: {} }).gb;
      const hold = async () => (await er.engineHoldPass({ act: false, env: {}, deps: { root: R1, targets: [{ name: 'unity', label: 'Unity' }], heavy: { heavyHolders: () => [] }, holders: [], readQueue: () => [{ task: 'T-1' }], near: () => false, freeGb: 3, needGb: () => 7 } })).hold;
      const rows = {};
      for (const st of [null, 'boarding', 'rules check', 'compile', 'land', 'full rules run', 'deciding', 'overseer window', 'waiting']) { lock(st); rows[st || '(none)'] = { reserve: reserve(), hold: await hold() }; }
      const want = { '(none)': 7, boarding: 0, 'rules check': 0, compile: 7, land: 7, 'full rules run': 7, deciding: 7, 'overseer window': 7, waiting: 7 };
      await guard('3.51 (f1) a live train holds its land\'s RAM in the stages that run an editor or are about to (compile, land, the full rules run, deciding, the overseer window, waiting) and while its lock has no stage; not while it boards or runs the rules check (fails before: 7 GB held in every stage)', () => [
        Object.entries(want).every(([k, v]) => rows[k]?.reserve === v), J(rows)]);
      await guard('3.51 (f1b) the session reserve and the Line Producer\'s land hold agree in every stage: a hold exactly where the reserve counts (before, both held in every stage)', () => [
        Object.values(rows).every((x) => (x.reserve > 0) === x.hold), J(rows)]);
      lock('land', { start: 1000, proc: 'linux:1@not-this-boot' });
      const reused = { reserve: reserve(), hold: await hold() };
      await guard('3.51 (f1c) a lock whose pid now belongs to another program (its recorded start does not match) holds no RAM; a queued land is still held for as before (fails before: a bare pid counted)', () => [
        reused.reserve === 0 && reused.hold === true, J(reused)]);
    });

    // ================= f2: kept shard greens after a dropped check ahead =================
    await section('f2', async () => {
      const S = studio('f2');
      const u = fileUrlOf(S);
      const R = path.join(T, 'f2repo');
      fs.mkdirSync(R, { recursive: true });
      g(R, 'init', '-q', '-b', 'port/main');
      for (const [f, t] of Object.entries({ 'Sim/Move/Move.cs': 'class Move { }\n', 'Sim/Fees/Fees.cs': 'class Fees { }\n', 'Smoke/S.txt': 's\n', 'Rest/R.txt': 'r\n' })) write(R, f, t);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
      const stub = path.join(T, 'f2-stub.mjs');
      const ctl = path.join(T, 'f2-ctl');
      fs.writeFileSync(stub, `import fs from 'node:fs';\nfs.appendFileSync(process.argv[2] + '-rules.jsonl', JSON.stringify({ filter: process.argv[3] }) + '\\n');\nconsole.log('  Passed Game.Rules.Tests.Works [1 ms]');\n`);
      write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { target: 'port/main', cwd: fwd(R), rules: {
        test: `node "${fwd(stub)}" "${fwd(ctl)}" ALL`,
        focus: { test: `node "${fwd(stub)}" "${fwd(ctl)}" "{filter}"`, map: [{ match: '^Sim/(Move|Fees)/', filter: 'Cat=$1' }], smoke: 'Cat=Smoke', fullEveryHours: 24 },
        shards: { keep: 'reads', rest: 'Rest', reads: { smoke: ['^Smoke/'], rest: ['^Rest/'] } } } } } }, null, 2)}\n`);
      const cacheFile = path.join(S, '.studio', 'engine', 'unity-rules.json');
      const sideFile = path.join(S, '.studio', 'engine', 'unity-ahead-dropped.json');
      const warm = () => probe(S, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
import { rulesConfig, shardsRun } from ${u('harness/engine-rules.mjs')};
const root = process.cwd(); const repo = ${JSON.stringify(R)}; const ctl = ${JSON.stringify(`${ctl}-rules.jsonl`)};
const n = () => { try { return fs.readFileSync(ctl, 'utf8').trim().split('\\n').filter(Boolean).length; } catch { return 0; } };
const tip = String(spawnSync('git', ['rev-parse', 'port/main'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout).trim();
const cfg = rulesConfig('unity', { root, repo, ref: 'port/main' }); const k = n();
const r = shardsRun({ engine: 'unity', repo, sha: tip, cfg, from: [repo], root, id: 'f' });
console.log(JSON.stringify({ ran: fs.readFileSync(ctl, 'utf8').trim().split('\\n').filter(Boolean).slice(k).map((l) => JSON.parse(l).filter).sort(), green: r.status === 'pass' }));`);
      // A check ahead that added two greens (Move and Fees), then dropped.
      const drop = () => {
        const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        const keys = Object.keys(c.parts || {});
        const added = keys.filter((k) => /Cat=(Move|Fees)/.test(JSON.stringify(c.parts[k])));
        fs.writeFileSync(path.join(S, '.studio', 'engine', 'unity-rules-ahead.json'), JSON.stringify({ train: 't1', tasks: ['a'], verdict: '' }));
        fs.writeFileSync(path.join(S, '.studio', 'engine', 'unity-rules-ahead-out.json'), JSON.stringify({ state: 'done', status: 'pass', before: { trees: [], parts: keys.filter((k) => !added.includes(k)), timedOut: [] } }));
        probe(S, `import { aheadVerdict } from ${u('harness/rules-ahead.mjs')}; await aheadVerdict(process.cwd(), 'unity', { keep: false, why: 'x' }); console.log('{}');`);
        return { added: added.length, side: fs.existsSync(sideFile) ? JSON.parse(fs.readFileSync(sideFile, 'utf8')) : null };
      };
      const w0 = warm();
      const d1 = drop();
      const w1 = warm();
      await guard('3.51 (f2) a dropped check ahead keeps its shard greens keyed by what the shards read: the next check on the same tree runs none of the four again, and the drop note lists them as kept, not missed (fails before: the note counted both as missed)', () => [
        w0.ran?.length === 4 && d1.added === 2 && w1.green === true && w1.ran?.length === 0 && d1.side?.parts?.length === 0 && d1.side?.kept === 2, J({ w0, d1, w1 })]);
      write(R, 'Sim/Move/Move.cs', 'class Move { int x; }\n');
      g(R, 'add', '-A'); g(R, 'commit', '-qm', 'move changed');
      drop();
      const w2 = warm();
      await guard('3.51 (f2-i1) adversarial: after a drop, a shard whose read file changed (Move) is NOT reused and runs again; the untouched Fees shard is reused (fails before: both ran again)', () => [
        w2.ran?.includes('Cat=Move') && !w2.ran?.includes('Cat=Fees') && w2.green === true, J({ w2 })]);
    });

    // ================= f3: the red ranker =================
    await section('f3', async () => {
      const { nextStep } = await imp('harness/engine-steps.mjs');
      const F = ['Game.Tests.Cart.Works'];
      const land = { kind: 'land', group: ['A', 'B', 'C'], status: 'red', failures: F };
      const ties = { suspect: 'B', tied: ['B'], untied: ['A', 'C'], sp: { rule: 'ranker' } };
      const st = (results) => nextStep({ lanes: ['A', 'B', 'C'], results, ties, owners: {}, targetCheck: true, byNameOk: true, guilty: true, ownTestsRed: 'hold' });
      const probeOk = { kind: 'probe', group: [], status: 'pass', check: true, byName: true, failures: [] };
      const withoutOk = { kind: 'without', group: ['A', 'C'], suspect: 'B', status: 'pass', byName: true, failures: [] };
      const s1 = st([land]); const s2 = st([land, probeOk]); const s3 = st([land, probeOk, withoutOk]);
      const aloneRed = st([land, probeOk, withoutOk, { kind: 'confirm', group: ['B'], status: 'red', byName: true, failures: F }]);
      const aloneOk = [land, probeOk, withoutOk, { kind: 'confirm', group: ['B'], status: 'pass', byName: true, failures: [] }];
      const s4 = st(aloneOk);
      const flaky = st([...aloneOk, { kind: 'repeat', group: ['A', 'B', 'C'], status: 'pass', byName: true, failures: [] }]);
      const combo = st([...aloneOk, { kind: 'repeat', group: ['A', 'B', 'C'], status: 'red', byName: true, failures: F }]);
      const wrong = st([land, probeOk, { kind: 'without', group: ['A', 'C'], suspect: 'B', status: 'red', byName: true, failures: F }]);
      await guard('3.51 (f3) on: a ranked pick is tried first only after the check of the target alone (probe by name), then the batch without it (fails before: a ranked suspect skipped the target check)', () => [
        s1.step === 'probe' && s1.check === true && s2.step === 'without' && s2.suspect === 'B' && s2.group.join() === 'A,C', J({ s1, s2 })]);
      await guard('3.51 (f3-i1) adversarial: a ranked pick green without it is run alone before anything; red alone hands it back on that proof; green alone is never a hand-back of it (the guilty rule: the red set again, green = flaky next round, red = a combination) (fails before: handed back on "green without it" alone)', () => [
        s3.step === 'confirm' && s3.group.join() === 'B' && aloneRed.step === 'handback' && aloneRed.lanes.join() === 'B' && aloneRed.proof === 'alone' && aloneRed.cause === 'red'
          && s4.step === 'repeat' && flaky.step === 'next-round' && flaky.rule === 'flaky' && combo.step === 'handback' && combo.cause === 'combination' && combo.lanes.join() === 'B', J({ s3, aloneRed, s4, flaky, combo })]);
      await guard('3.51 (f3-i2) adversarial: a wrong pick (the batch without it is still red) costs no hand-back: the usual search goes on (bisect)', () => [
        wrong.step === 'bisect', J({ wrong })]);

      const rr = await imp('harness/red-rank.mjs');
      const R3 = path.join(T, 'f3');
      fs.mkdirSync(R3, { recursive: true });
      const lanes = ['A', 'B', 'C'].map((t) => ({ task: t, head: 'HEAD' }));
      let asked = 0;
      const answer = (ranked) => async () => { asked += 1; return { ok: true, text: JSON.stringify({ ranked }), model: 'fake' }; };
      const clear = [{ task: 'B', score: 0.9, why: 'it changes the cart' }, { task: 'A', score: 0.1 }, { task: 'C', score: 0.05 }];
      const evs = [];
      const call = (cfg, ask, extra = {}) => rr.rankRed({ engine: 'unity', cfg, repo: R3, tip: 'HEAD', lanes, tests: F, tail: 'Expected 3 but was 4', titleOf: (t) => `Task ${t}`, root: R3, id: extra.id || 'tr-1', ask, ev: (...a) => evs.push(a), ...extra });
      const shadow = await call({}, answer(clear));
      const rows = () => fs.readFileSync(path.join(R3, '.studio', 'red-rank.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      await guard('3.51 (f3b) shadow (the default): the ranker is asked, its ranking and pick go to .studio/red-rank.jsonl and a red_rank event, and it returns no suspect: the plan is the one without it', () => [
        shadow.mode === 'shadow' && shadow.sp === null && rows()[0]?.pick === 'B' && rows()[0]?.acted === false && evs.some((e) => e[0] === 'red_rank'), J({ shadow, rows: rows() })]);
      const on = await call({ redRank: 'on' }, answer(clear), { id: 'tr-2' });
      const dup = await call({ redRank: 'on' }, answer([...clear, { task: 'B', score: 0.2 }]), { id: 'tr-3' });
      const unknown = await call({ redRank: 'on' }, answer([{ task: 'Z', score: 0.9 }, ...clear.slice(1)]), { id: 'tr-3' });
      const tied = await call({ redRank: 'on' }, answer([{ task: 'B', score: 0.7 }, { task: 'A', score: 0.6 }, { task: 'C', score: 0.1 }]), { id: 'tr-3' });
      const fail = await call({ redRank: 'on' }, async () => ({ ok: false, why: 'no channel' }), { id: 'tr-3' });
      const n0 = asked;
      const split = await call({ redRank: 'on' }, answer(clear), { id: 'tr-3', decided: true });
      const offR = await call({ redRank: 'off' }, answer(clear), { id: 'tr-3' });
      await guard('3.51 (f3c) on: a clear pick becomes the suspect (rule ranker); a lane named twice, a lane not in the batch, no clear top or a failed route give none; no call at all when the lanes are already tied or split, or redRank is off', () => [
        on.sp?.lane?.task === 'B' && on.rule === 'ranker' && !dup.sp && /twice/.test(dup.row?.error || '') && !unknown.sp && /not a lane/.test(unknown.row?.error || '') && !tied.sp && !fail.sp
          && !split.sp && !offR.sp && asked === n0, J({ on: { sp: on.sp?.lane, rule: on.rule }, dup: dup.row, unknown: unknown.row, tied: tied.row, fail: fail.row, asked, n0 })]);
      rr.rankProof('tr-2', { step: 'handback', cause: 'red', lanes: ['B'] });
      const end = rr.rankEnd(R3, { id: 'tr-2', ev: (...a) => evs.push(a) });
      const endMiss = rr.rankEnd(R3, { id: 'tr-1', ev: (...a) => evs.push(a) });
      await guard('3.51 (f3d) at the train\'s end the ranker records whether its top pick was the lane the train proved (hit), and a shadow pick no run proved (miss)', () => [
        end?.hits === 1 && end.proven.join() === 'B' && endMiss?.hits === 0 && evs.filter((e) => e[0] === 'red_rank_end').length === 2, J({ end, endMiss })]);
    });

    // ================= f3t: the red ranker in a whole train (a stand-in train as qa/selftest-341b.mjs) =================
    await section('f3t', async () => {
      const S = studio('f3t');
      const R0 = path.join(T, 'f3t');
      fs.mkdirSync(R0, { recursive: true });
      // The route's answer is a file, so the ranker's own ask goes through harness/route.mjs (a stand-in in this copy).
      fs.writeFileSync(path.join(S, 'harness', 'route.mjs'), `import fs from 'node:fs';
export async function routeChatCompletion() { return { ok: true, content: fs.readFileSync('.studio/fake-rank.json', 'utf8'), model: 'fake' }; }\n`);
      const rank = [{ task: 'T-2', score: 0.9, why: 'x' }, { task: 'T-1', score: 0.2, why: 'x' }, { task: 'T-3', score: 0.1, why: 'x' }];
      const stub = path.join(R0, 'land-stub.mjs');
      fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2); const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
git('checkout', '-q', '--detach', 'port/main'); const before = git('rev-parse', 'HEAD').stdout.trim();
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
const done = (code, extra = {}) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, named, code, ...extra }) + '\\n'); process.exit(code); };
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); done(2); }
const red = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').includes('shared.txt');
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ stages: [{ name: 'play', status: red ? 'fail' : 'pass', seconds: 1, total: 1 }] }));
if (red) console.log('Failed : Game.Tests.Core1.Run\\n  Expected: 1  But was: 2\\n1 test(s) failed');
if (!red && E.STUDIO_LAND_PROBE !== '1') git('branch', '-f', 'port/main', 'HEAD');
git('checkout', '-q', '--detach', before); done(red ? 1 : 0);
`);
      const trainCode = `import { runUnityTrain } from ${fileUrlOf(S)('harness/unity-train.mjs')};
const handed = [];
const r = await runUnityTrain({ root: process.cwd(), log: () => {}, deps: { handBack: (lane) => handed.push(lane.task) } });
console.log(JSON.stringify({ landed: r.landed, handed }));`;
      const evFile = path.join(S, '.studio', 'events-351f-ft.jsonl');
      let n = 0;
      // A world: Core1 (a test of the target) goes red when shared.txt is in the tree; only T-2 brings it, and no file ties it.
      const train = async (redRank) => {
        n += 1;
        for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy', 'red-rank.jsonl']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true });
        fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true });
        fs.writeFileSync(evFile, '');
        const R = path.join(R0, `repo-${n}`); const GW = path.join(R0, `gate-${n}`); const ctl = path.join(R0, `ctl-${n}`);
        fs.mkdirSync(R, { recursive: true });
        g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'b\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
        g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', '--detach', GW, 'port/main');
        const heads = {};
        for (const [t, f] of [['T-1', 'a.txt'], ['T-2', 'shared.txt'], ['T-3', 'c.txt']]) {
          const br = `feat/${t.toLowerCase()}`; g(R, 'checkout', '-q', '-B', br, 'port/main'); write(R, f, 'x\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', br);
          heads[t] = g(R, 'rev-parse', br).stdout.trim(); g(R, 'checkout', '-q', 'dev');
        }
        const land = `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branches}`;
        const eng = { land, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false };
        write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { ...eng, ...(redRank ? { redRank } : {}) } } })}\n`);
        fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
        fs.writeFileSync(path.join(S, '.studio', 'fake-rank.json'), JSON.stringify({ ranked: rank }));
        const queue = ['T-1', 'T-2', 'T-3'].map((task, i) => ({ task, agent: `p-${i}`, branch: `feat/${task.toLowerCase()}`, head: heads[task], at: new Date(Date.now() + i).toISOString() }));
        fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(queue));
        const f = path.join(S, `.probe-351f-ft${n}.mjs`);
        fs.writeFileSync(f, trainCode);
        const env = { ...base, STUDIO_MAIN_ROOT: S, AGENT_EVENTS_FILE: evFile, STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0',
          STUDIO_ENGINE_SLOTS: '1', STUDIO_REACHABILITY: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_DISK_MIN_FREE_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0' };
        const child = spawn(process.execPath, [f], { windowsHide: true, cwd: S, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let so = ''; let se = '';
        child.stdout.on('data', (d) => { so += d; }); child.stderr.on('data', (d) => { se += d; });
        await new Promise((res) => child.on('close', res));
        let a; try { a = JSON.parse(so.split('\n').filter((x) => x.startsWith('{')).pop()); } catch { a = { _raw: `${so}${se}`.slice(-1500) }; }
        const runs = readRunsJsonl(ctl).map((r) => `${r.srcs.map((x) => (/TARGET$/i.test(x) ? 'target' : x.slice(5).toUpperCase())).join('+') || 'target'}${r.named ? ':named' : ''}:${r.code}`);
        const events = fs.readFileSync(evFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
        return { a, runs, ranks: events.filter((e) => /red_rank$/.test(e.type)).length };
      };
      const on = await train('on');
      const shadow = await train('shadow');
      const off = await train('off');
      const iT = on.runs.findIndex((r) => r.startsWith('target'));
      const iW = on.runs.findIndex((r) => r.startsWith('T-1+T-3'));
      await guard('3.51 (f3t) a whole train, redRank on, a clear pick (T-2): the batch runs red, then the target alone, then the batch without T-2, then T-2 alone; T-2 is handed back, the others land', () => [
        on.runs[0] === 'T-1+T-2+T-3:1' && iT > 0 && iW === iT + 1 && /^T-2/.test(on.runs[iW + 1] || '') && on.runs.join() !== off.runs.join() && on.a.handed?.join() === 'T-2' && ['T-1', 'T-3'].every((t) => on.a.landed?.includes(t)) && on.ranks === 1, J(on)]);
      await guard('3.51 (f3u) a whole train in shadow: one ranking event, and the runs and the hand-back are exactly those with redRank off (no ranker event)', () => [
        shadow.ranks === 1 && off.ranks === 0 && shadow.runs.join() === off.runs.join() && JSON.stringify(shadow.a) === JSON.stringify(off.a) && off.runs.length > 2, J({ shadow, off })]);
    });

    // ================= f4: the merge step =================
    await section('f4', async () => {
      const ms = await imp('harness/merge-step.mjs');
      const calls = [];
      const fake = (seq) => (...a) => { calls.push(a); return seq.shift(); };
      let waited = 0;
      const once = ms.mergeTree('/r', 'a', 'b', { git: fake([{ status: null, signal: null, error: { code: 'EAGAIN', message: 'spawn git EAGAIN' }, stdout: '', stderr: '' }, { status: 0, stdout: 'tree\n', stderr: '' }]), wait: (m) => { waited = m; } });
      const n1 = calls.length;
      const twice = ms.mergeTree('/r', 'a', 'b', { git: fake([{ status: null, signal: 'SIGKILL', stdout: '', stderr: '' }, { status: null, signal: 'SIGKILL', stdout: '', stderr: '' }]), wait: () => {} });
      const msg2 = ms.mergeTreeError(twice, '/r', { free: () => 27.84 });
      const ran128 = ms.mergeTree('/r', 'a', 'b', { git: fake([{ status: 128, stdout: '', stderr: 'fatal: bad object x' }]), wait: () => { waited = -1; } });
      await guard('3.51 (f4a) merge-tree with no exit status runs once more after a short wait; a run that exited is not run again; the message names the status, signal, error and the free disk, and no git version', () => [
        once.status === 0 && n1 === 2 && waited > 0 && waited <= 5000 && twice.tries === 2 && /no exit status \(signal SIGKILL\)/.test(msg2) && /ran twice/.test(msg2) && /27\.8 GB free on the disk of \/r/.test(msg2)
          && ran128.status === 128 && !ran128.tries && waited !== -1 && !/2\.38/.test(msg2), J({ once, twice, msg2, ran128, waited })]);
      // git itself fails (exit 128): the folder is no repository any more (a bad object only gives exit 1, a conflict).
      const R4 = path.join(T, 'f4-not-a-repo');
      fs.mkdirSync(R4, { recursive: true });
      const { chainOnTarget } = await imp('harness/unity-train.mjs');
      const c = chainOnTarget(R4, 'a'.repeat(40), [{ task: 'T-1', branch: 'b', head: 'f'.repeat(40) }], 'x', 'unity', { union: [] });
      await guard('3.51 (f4b) a real failed merge-tree in a train\'s chain says "exit status 128" with git\'s own line and the free disk, marked infra (fails before: "git 2.38 or newer is needed")', () => [
        /merge-tree --write-tree failed: exit status 128/.test(c.error || '') && /GB free on the disk of/.test(c.error) && !/2\.38/.test(c.error) && c.infra === true, J(c)]);
      const { alertsNow } = await imp('harness/communicator.mjs');
      const now = Date.now();
      const e = { ts: new Date(now - 1000).toISOString(), type: 'task.train.unity.merge_failed', msg: 'train t9: git merge-tree --write-tree failed', meta: { train: 't9' } };
      const f = { now, events: [e, { ...e }], workers: [], stopFiles: [], blockers: [], crewPaused: [], queue: [], held: [], needs: [], asks: [], line: null, sup: null, inProgress: [] };
      let al = [];
      try { al = alertsNow(f, { state: {} }).filter((x) => /merge/.test(x.key)); } catch (err) { al = [{ err: String(err) }]; }
      await guard('3.51 (f4c) a train that could not merge its batch raises one alert for the orchestrator (one per train, however many events)', () => [
        al.length === 1 && al[0].key === 'merge-failed:t9' && al[0].kind === 'fix' && /merge-tree/.test(al[0].text), J(al)]);
    });

    // ================= f5: a red test with a build-fault word =================
    await section('f5', async () => {
      const { judged, INFRA_DOTNET } = await imp('harness/rules-parts.mjs');
      const red = judged(1, '  Failed Game.Tests.Cart.CartTests.Leaves [3 ms]\n  Error Message:\n   the cart is blocked by the gate, left NaN\n', INFRA_DOTNET);
      const fault = judged(1, "CSC : error CS2012: Cannot open 'Game.dll' for writing -- 'The process cannot access the file because it is being used by another process.'", INFRA_DOTNET);
      await guard('3.51 (f5a) the runner\'s own result first: a failed test named in the output is a red even when its message holds a build-fault word ("blocked by"); a build fault with no test result stays a build fault (fails before: "infra")', () => [
        red.status === 'red' && fault.status === 'infra', J({ red, fault })]);
      // A rules check on three lanes: feat/b breaks a test whose message says "blocked by".
      const S = studio('f5');
      const u = fileUrlOf(S);
      const stub = path.join(T, 'f5-dotnet.mjs');
      fs.writeFileSync(stub, `import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2); const verb = a[0]; const noBuild = a.includes('--no-build');
const rest = a.slice(1).filter((x) => x !== '--no-build'); const fi = rest.indexOf('--filter'); const filter = fi > 0 ? rest[fi + 1] : 'ALL';
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const sys = ['Fees', 'Move', 'Bank']; const src = (s) => read(path.join('Sim', s, s + '.cs'));
if (verb === 'build') { console.log('Build succeeded.'); process.exit(0); }
const tests = sys.map((s) => ({ name: 'Game.Tests.' + s + '.' + s + 'Tests.Works', sys: s }));
const sel = filter === 'ALL' ? tests : tests.filter((t) => filter.split('|').some((x) => { const m = /^\\s*(?:Category=(\\w+)|FullyQualifiedName~(.+?))\\s*$/.exec(x); return m && (m[1] ? t.sys === m[1] : t.name.includes(m[2])); }));
let failed = 0;
for (const t of sel) { if (src(t.sys).includes('BAD')) { failed += 1; console.log('  Failed ' + t.name + ' [3 ms]'); console.log('  Error Message:'); console.log('   the cart is blocked by the gate, left NaN'); } else console.log('  Passed ' + t.name + ' [1 ms]'); }
process.exit(failed ? 1 : 0);
`);
      const dotnet = path.join(T, process.platform === 'win32' ? 'dotnet.cmd' : 'dotnet');
      fs.writeFileSync(dotnet, process.platform === 'win32' ? `@"${process.execPath}" "${stub}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${stub}" "$@"\n`);
      if (process.platform !== 'win32') fs.chmodSync(dotnet, 0o755);
      const R = path.join(T, 'f5repo');
      fs.mkdirSync(R, { recursive: true });
      g(R, 'init', '-q', '-b', 'port/main');
      for (const [f, t] of Object.entries({ 'Sim/Fees/Fees.cs': 'class Fees { }\n', 'Sim/Move/Move.cs': 'class Move { }\n', 'Sim/Bank/Bank.cs': 'class Bank { }\n' })) write(R, f, t);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
      const heads = {};
      for (const [br, f, t] of [['feat/a', 'Sim/Fees/Fees.cs', 'class Fees { int a; }\n'], ['feat/b', 'Sim/Move/Move.cs', 'class Move { BAD }\n'], ['feat/c', 'Sim/Bank/Bank.cs', 'class Bank { int c; }\n']]) {
        g(R, 'checkout', '-q', '-B', br, 'port/main'); write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); heads[br] = g(R, 'rev-parse', br).stdout.trim();
      }
      g(R, 'checkout', '-q', 'port/main');
      const ctl = path.join(T, 'f5-ctl');
      write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { land: 'node -e "process.exit(0)"', target: 'port/main', cwd: fwd(R), timeoutMin: 5, batchMax: 3, rules: {
        test: `dotnet test "${fwd(ctl)}"`, focus: { test: `dotnet test "${fwd(ctl)}" --filter "{filter}"`, map: [{ match: '^Sim/(\\w+)/', filter: 'Category=$1' }], split: true, splitMax: 3, fullEveryHours: 24 } } } } }, null, 2)}\n`);
      const r = probe(S, `import { rulesConfig, rulesGate } from ${u('harness/engine-rules.mjs')};
import { chainOnTarget } from ${u('harness/unity-train.mjs')};
const cfg = rulesConfig('unity', { root: process.cwd() }); const repo = process.env.REPO; const logs = [];
const lanes = JSON.parse(process.env.LANES);
const r = rulesGate({ engine: 'unity', repo, tip: process.env.TIP, lanes, cfg, from: [repo], root: process.cwd(), id: 'g', owe: true, log: (m) => logs.push(String(m)), chain: (t, ls) => chainOnTarget(repo, t, ls, 'g351', 'unity') });
console.log(JSON.stringify({ kept: r.kept.map((l) => l.task), dropped: r.dropped.map((d) => d.lane.task), notJudged: r.notJudged || null, logs: logs.filter((l) => /fault|judged/.test(l)) }));`,
      { STUDIO_DOTNET: dotnet, REPO: R, TIP: g(R, 'rev-parse', 'port/main').stdout.trim(), LANES: JSON.stringify(['feat/a', 'feat/b', 'feat/c'].map((b) => ({ task: b.slice(5), branch: b, head: heads[b] }))) });
      await guard('3.51 (f5b) a rules check where feat/b breaks a test whose message says "blocked by": a red, feat/b is handed back and the others are kept (fails before: "a build fault, not a test result" twice, not judged, nobody blamed)', () => [
        r.dropped?.join() === 'b' && r.kept?.join() === 'a,c' && !r.notJudged && !(r.logs || []).some((l) => /build fault/.test(l)), J(r)]);
    });

    // ================= f6: a run record whose pid is another program now =================
    await section('f6', async () => {
      const { selfIdentity } = await imp('harness/proc-identity.mjs');
      const up = await imp('harness/upgrade-preflight.mjs');
      const R6 = path.join(T, 'f6');
      fs.mkdirSync(R6, { recursive: true });
      g(R6, 'init', '-q', '-b', 'main'); write(R6, 'harness/x.mjs', '//\n'); g(R6, 'add', '-A'); g(R6, 'commit', '-qm', 'x');
      const life = (id, identity) => write(R6, `.studio/train/${id}/life.json`, JSON.stringify({ id, pid: process.pid, at: '2026-11-05T00:00:00.000Z', lanes: [], ended: null, harness: { tree: 'old', version: '3.4.0' }, ...(identity ? { identity } : {}) }));
      life('20261105-000000-1', { start: 1000, proc: 'linux:1@not-this-boot' });
      const stale = (await up.longRunItems(R6)).find((x) => x.id === 'long-run/runs');
      life('20261105-000000-1', selfIdentity());
      const live = (await up.longRunItems(R6)).find((x) => x.id === 'long-run/runs');
      await guard('3.51 (f6) the preflight\'s long-run/runs: a train record whose pid now belongs to another program (its recorded start differs) is stale; the same record with this process\'s start still counts (fails before: a bare pid in use counted)', () => [
        stale?.status === 'PASS' && live?.status === 'WARN' && /train 20261105-000000-1/.test(live.detail || ''), J({ stale, live })]);
    });

    // ================= f7: progress of a detached train and of each rules part =================
    await section('f7', async () => {
      const S = studio('f7');
      const u = fileUrlOf(S);
      const r = probe(S, `import fs from 'node:fs'; import path from 'node:path';
import { followDetached } from ${u('harness/train-detach.mjs')};
const sink = { write() {} };
const code = await followDetached({ root: process.cwd(), argv: ['add', 'Docs: a note', '--type', 'nope-351f'], outStream: sink, errStream: sink, pollMs: 100 });
const d = path.join(process.cwd(), '.studio', 'train', 'runs');
const files = fs.readdirSync(d);
console.log(JSON.stringify({ code, files, out: files.filter((f) => f.endsWith('.out.log')).map((f) => fs.readFileSync(path.join(d, f), 'utf8')).join('') }));`);
      await guard('3.51 (f7a) a detached train\'s output goes to its out log, what it prints on stderr too (no separate err log): its progress can be read there (fails before: the out log empty, everything in .err.log)', () => [
        r.code === 1 && /nope-351f/.test(r.out || '') && !(r.files || []).some((f) => f.endsWith('.err.log')), J(r)]);
      const job = { parts: [{ filter: 'Cat=A', command: `"${process.execPath}" -e "setTimeout(() => {}, 300)"` }, { filter: 'Cat=B', command: `"${process.execPath}" -e "process.exit(1)"` }], engine: 'unity', cwd: T, env: { ...process.env }, timeoutMs: 60000, max: 2, gb: 0.1, floorGb: 0, freeGb: 100, pollMs: 50 };
      const rp = spawnSync(process.execPath, [path.join(dir, 'harness', 'rules-parts.mjs')], { input: JSON.stringify(job), encoding: 'utf8', windowsHide: true, timeout: 120000 });
      const lines = String(rp.stderr || '').split('\n').filter((l) => /part .* ended/.test(l));
      await guard('3.51 (f7b) the rules check writes one line per part as it ends (its filter, how it ended, how long), so a hang can be told from progress (fails before: nothing until every part ended)', () => [
        lines.length === 2 && lines.some((l) => /Cat=B ended red/.test(l)) && lines.some((l) => /Cat=A ended pass/.test(l)) && /Cat=B/.test(lines[0]), J({ lines, err: String(rp.stderr || '').slice(-600), status: rp.status })]);
    });

    // ================= f8: two messages =================
    await section('f8', async () => {
      const m = await imp('harness/machine.mjs');
      const statfs = () => ({ bavail: 12 * 1024 ** 3 / 4096, bsize: 4096, blocks: 900 * 1024 ** 3 / 4096 });
      const env = { STUDIO_DISK_MIN_FREE_GB: '10' };
      const two = m.diskStop({ root: T, env, statfs, dirs: [], needGb: 6, needFrom: 'the newest unity work copy, T-1', copies: 2, eachGb: 3 });
      const one = m.diskStop({ root: T, env, statfs, dirs: [], needGb: 3, needFrom: 'the newest unity work copy, T-1' });
      await guard('3.51 (f8a) the disk refusal for the second copy of a pass says "2 new engine work copies this pass need 6 GB in all (each about 3 GB ...)"; one copy reads as before (fails before: "a new engine work copy needs about 6 GB")', () => [
        two.stop && /2 new engine work copies this pass need 6 GB in all \(each about 3 GB, the newest unity work copy, T-1\)/.test(two.why) && one.stop && /a new engine work copy needs about 3 GB \(the newest/.test(one.why), J({ two: two.why, one: one.why })]);
      const hv = await imp('harness/heavy.mjs');
      const { spawnedIdentity, readStarts } = await imp('harness/proc-identity.mjs');
      const R8 = path.join(T, 'f8');
      fs.mkdirSync(path.join(R8, '.studio', 'locks'), { recursive: true });
      // The holder ends 1.5 s after the stop; the process list already says it is gone (the race the online checks saw).
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1500)'], { windowsHide: true, stdio: 'ignore' });
      const idn = spawnedIdentity(child.pid, process.execPath);
      fs.writeFileSync(path.join(R8, '.studio', 'locks', 'machine-heavy-1.lock'), JSON.stringify({ pid: child.pid, identity: idn, at: Date.now(), label: 'slow-351f', owner: 'x' }));
      const st0 = readStarts([child.pid]).get(child.pid) || {};
      let n = 0;
      const listProcs = () => (++n <= 2 ? [{ pid: child.pid, ppid: process.pid, ...st0 }] : []);
      const res = hv.stopHeavy(R8, { label: 'slow-351f', by: 'tester', env: {}, listProcs, signal: () => {}, graceMs: 200 });
      try { child.kill(); } catch { /* ended */ }
      await guard('3.51 (f8b) heavy stop --all/--label waits briefly for a holder its kill just ended to be gone before it says the slot is still held: the slot is freed (fails before: "still held" in the race)', () => [
        res.stopped?.[0]?.freed === true && res.ok === true && !fs.existsSync(path.join(R8, '.studio', 'locks', 'machine-heavy-1.lock')), J({ res, n })]);
    });
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    for (const x of ['f2', 'f3t', 'f5', 'f7']) { try { fs.rmSync(path.join(tmpRoot, `351f-${x}-${process.pid}`), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ } }
  }
}
