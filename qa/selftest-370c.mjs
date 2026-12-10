/**
 * qa/selftest-370c.mjs — 3.7.0 (c): repeat reds, the retry that was not by name, a restart that forgot its greens.
 * c1 the same test red in two batches: the lanes in both, ranked, as one hold with one command; redRank on, a whole train
 * holds them and lands the rest. c2 the common set is the whole batch: no hold, a search. c3 every "target alone" verdict
 * names its Play run (full, selected, by name) and count; a completed red full Play run clears full_run_overdue. c4 a
 * retry that cannot run by name says it is a full run with its minutes; redRank on goes to the search. c5 a restart with
 * unchanged lanes runs no rules part again and says which train's greens it kept; a changed lane re-runs only its part.
 * Stand-ins only (a made-up repo, a land stub, a rules stub): docs/REAL-RUNS.md says what a real run shows.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, readRunsJsonl, writeIn as write } from './kit.mjs';

export async function selftest370C({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const T = path.join(tmpRoot, `s370c-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const section = async (n, fn) => { try { await fn(); } catch (e) { report(`3.70 (${n}) setup`, false, String(e?.stack || e).slice(0, 1500)); } };
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = { ...clean, ...ident, STUDIO_HEAVY_SLOTS: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0',
    STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_TEST_FREEMEM_MB: '64000', CI: '', NODE_OPTIONS: '' };
  const studio = (name) => {
    const S = path.join(tmpRoot, `370c-${name}-${process.pid}`);
    fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
    fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
    g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
    return S;
  };
  const X = 'Game.Tests.Core1.Run';

  try {
    // ================= c1, c2: the common suspects, pure =================
    await section('c1', async () => {
      const rr = await imp('harness/red-repeat.mjs');
      const reds = [{ train: 't1', lanes: ['A', 'B', 'C', 'D'], tests: [X] }, { train: 't2', lanes: ['A', 'B', 'D', 'E'], tests: [X, 'Other.T.U'] }];
      const touches = (t) => ({ D: 2, B: 1 })[t] || 0;
      const p = rr.commonSuspects({ reds, live: ['A', 'B', 'D', 'E'], touches, mode: 'shadow' });
      const on = rr.commonSuspects({ reds, live: ['A', 'B', 'D', 'E'], touches, mode: 'on' });
      const say = p ? rr.commonSay(p, { train: 't2', engine: 'unity' }) : '';
      const sayOn = on ? rr.commonSay(on, { train: 't2', engine: 'unity' }) : '';
      const cmds = say.match(/npm run task -- train decide/g) || [];
      await guard('3.70 (c1) the same test red in two trains, lanes {A,B,C,D} then {A,B,D,E}: one proposal names A, B and D, ranked by the files they change in the test\'s folders (D, B, A), in ONE hold with one command that restarts with the rest (fails before: no such step)', () => [
        p?.action === 'propose' && p.common.join() === 'D,B,A' && p.hold.join() === 'D,B,A' && p.test === X && cmds.length === 1 && /--hold D,B,A --restart/.test(say) && p.rest.join() === 'E', J({ p, say })]);
      await guard('3.70 (c1b) with redRank "on" the same red is a hold the train makes itself (D, B, A held, E goes on) and the words say so', () => [
        on?.action === 'hold' && on.hold.join() === 'D,B,A' && on.rest.join() === 'E' && /The train holds D, B, A in one go/.test(sayOn) && !/npm run task/.test(sayOn), J({ on, sayOn })]);
      const tr = rr.commonSuspects({ reds, live: ['A', 'B', 'D', 'E'], touches, targetRed: (t) => t === X });
      const one = rr.commonSuspects({ reds: reds.slice(1), live: ['A', 'B', 'D', 'E'] });
      const old = rr.commonSuspects({ reds: [{ train: 't0', lanes: ['A'], tests: [X] }, ...reds.slice(1), { train: 't3', lanes: ['A', 'F'], tests: [X] }], live: ['A', 'F'] });
      await guard('3.70 (c1c) adversarial: a test red on the target alone, a single red, and a red two trains back (not in a row) propose nothing', () => [
        tr === null && one === null && old?.reds === 2 && old.trains.join() === 't2,t3', J({ tr, one, old })]);
      const many = rr.commonSuspects({ reds: [{ train: 't1', lanes: ['A', 'B', 'C', 'D', 'E', 'F'], tests: [X] }, { train: 't2', lanes: ['A', 'B', 'C', 'D', 'E', 'G'], tests: [X] }], live: ['A', 'B', 'C', 'D', 'E', 'G'], mode: 'on' });
      await guard('3.70 (c1d) adversarial: never more than half the lanes of those batches at once: 5 common of 7 lanes holds 4, the best ranked first', () => [
        many?.hold.length === 4 && many.cap === 4 && many.hold.join() === 'A,B,C,D', J(many)]);
    });
    await section('c2', async () => {
      const rr = await imp('harness/red-repeat.mjs');
      const reds = [{ train: 't1', lanes: ['A', 'B'], tests: [X] }, { train: 't2', lanes: ['A', 'B'], tests: [X] }];
      const c = rr.commonSuspects({ reds, live: ['A', 'B'], mode: 'on' });
      const say = c ? rr.commonSay(c, { train: 't2', engine: 'unity' }) : '';
      await guard('3.70 (c2) the common set is the whole batch: nothing is held (not even with redRank on) and the words say the batch must be searched and the search starts', () => [
        c?.action === 'search' && c.hold.length === 0 && /must be searched, and the search starts now/.test(say), J({ c, say })]);
    });

    // ================= c3, c4: what judged the target; the retry that is not by name =================
    await section('c3', async () => {
      const rr = await imp('harness/red-repeat.mjs');
      const full = rr.runKind({ status: 'pass', play: { mode: 'full' }, stages: [{ name: 'play', status: 'pass', total: 240 }] });
      const named = rr.runKind({ status: 'red', stages: [{ name: 'play', status: 'fail', total: 3 }] }, { names: ['A.B.c', 'A.B.d', 'A.B.e'] });
      const ignored = rr.runKind({ status: 'pass', play: { mode: 'focus' }, stages: [{ name: 'play', status: 'pass', total: 40 }] }, { names: ['A.B.c'] });
      const s1 = rr.targetSay('pass', full); const s2 = rr.targetSay('red', named);
      await guard('3.70 (c3) a "target alone" verdict says its run: "green on a full Play run of 240 test(s)", "red on 3 test(s) by name"; named tests a script ran 40 of are a selected run, not by name', () => [
        full.play === 'full' && full.count === 240 && named.play === 'by-name' && named.count === 3 && ignored.play === 'selected' && ignored.count === 40
          && /green on a full Play run of 240 test/.test(s1) && /red on 3 test\(s\) by name/.test(s2), J({ full, named, ignored, s1, s2 })]);
      const R = path.join(T, 'c3');
      fs.mkdirSync(path.join(R, '.studio', 'engine'), { recursive: true });
      const ut = await imp('harness/unity-train.mjs');
      const cfg = { play: { focus: { map: [{ match: '^Sim/(\\w+)/', filter: 'Game.Tests.$1' }] } }, fullLandHours: 24, fullLandMaxHours: 240 };
      fs.writeFileSync(path.join(R, '.studio', 'engine', 'unity-full-land.json'), JSON.stringify({ at: new Date(Date.now() - 300 * 3600000).toISOString() }));
      const before = ut.playHeld(R, 'unity', cfg, {});
      rr.notePlayRun(R, 'unity', { status: 'pass', play: { mode: 'focus' }, stages: [{ name: 'play', status: 'pass', seconds: 600, total: 20 }] });
      const focusOnly = ut.playHeld(R, 'unity', cfg, {});
      rr.notePlayRun(R, 'unity', { status: 'red', failures: [], play: { mode: 'full' }, stages: [{ name: 'play', status: 'fail', seconds: 300, total: 0 }] });
      rr.notePlayRun(R, 'unity', { status: 'pass', compileOnly: true, play: { mode: 'full' }, stages: [{ name: 'play', status: 'pass', seconds: 60, total: 0 }] });
      const notDone = ut.playHeld(R, 'unity', cfg, {});
      rr.notePlayRun(R, 'unity', { status: 'red', failures: [X], play: { mode: 'full' }, stages: [{ name: 'play', status: 'fail', seconds: 3840, total: 240 }] });
      const after = ut.playHeld(R, 'unity', cfg, {});
      const adds = rr.overdueAdds(R, 'unity');
      await guard('3.70 (c3b) full_run_overdue: a selected Play run does not clear it, nor a full one that named no failing test, nor a compile-only one; a completed full Play run that is RED (it names its failing test) clears it, as a green one would; the message says the minutes it adds (64 - 10 = 54) (fails before: only the daily full run of the target alone cleared it)', () => [
        /overdue/.test(before) && /overdue/.test(focusOnly) && /overdue/.test(notDone) && after === '' && /adds about 54 min to each land run/.test(adds) && /red or green, counts as the full run done/.test(adds), J({ before, focusOnly, notDone, after, adds })]);
    });
    await section('c4', async () => {
      const rr = await imp('harness/red-repeat.mjs');
      const { nextStep } = await imp('harness/engine-steps.mjs');
      const names = ['Game.Tests.A.Run', 'Game.Tests.B.Run'];
      const no = rr.byNameCheck({ names, probeOn: false, stage: 'play' });
      const yes = rr.byNameCheck({ names, probeOn: true, stage: 'play' });
      const said = rr.retrySay(2, no, 64 * 60000);
      const skipOn = rr.retrySkip({ cfg: { redRank: 'on' }, names, check: no });
      const skipShadow = rr.retrySkip({ cfg: {}, names, check: no });
      const skipFlaky = rr.retrySkip({ cfg: { redRank: 'on' }, names, check: no, flaky: () => true });
      await guard('3.70 (c4) a retry of tests that cannot run by name (the probe is off) says so first: "cannot run by name here (why): the retry is a full Play run, about 64 min"; by name it says "by name" (fails before: "re-running only 2 failed test(s)" for a full run)', () => [
        !no.ok && yes.ok && /these 2 test\(s\) cannot run by name here \(the Play Mode probe is off/.test(said) && /full Play run, about 64 min/.test(said) && /by name$/.test(rr.retrySay(2, yes, 1)), J({ no, yes, said })]);
      const land = { kind: 'land', group: ['A', 'B', 'C'], status: 'red', failures: names };
      const st = (stageRetry) => nextStep({ lanes: ['A', 'B', 'C'], results: [land], owners: {}, stageRetry, byNameOk: false });
      await guard('3.70 (c4b) redRank on: the full retry of an unchanged tree is skipped for the search (the next step is the search, not a retry); shadow retries as before; a red only on listed flaky tests keeps its retry', () => [
        skipOn && !skipShadow && !skipFlaky && st(!skipOn).step !== 'retry' && st(true).step === 'retry', J({ skipOn, skipShadow, skipFlaky, a: st(false), b: st(true) })]);
    });

    // ================= c1t: a whole train, the common suspects held (on) or proposed (shadow) =================
    await section('c1t', async () => {
      const S = studio('c1t');
      const R0 = path.join(T, 'c1t');
      fs.mkdirSync(R0, { recursive: true });
      fs.writeFileSync(path.join(S, 'harness', 'route.mjs'), 'export async function routeChatCompletion() { return { ok: false, error: \'no route in this test\' }; }\n');
      const stub = path.join(R0, 'land-stub.mjs');
      fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2); const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
git('checkout', '-q', '--detach', 'port/main'); const before = git('rev-parse', 'HEAD').stdout.trim();
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
const done = (code, extra = {}) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, named, code, ...extra }) + '\\n'); process.exit(code); };
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); done(2); }
const red = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').includes('shared.txt');
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ stages: [{ name: 'play', status: red ? 'fail' : 'pass', seconds: 1, total: named ? named.length : 7 }] }));
if (red) console.log('Failed : ${X}\\n  Expected: 1  But was: 2\\n1 test(s) failed');
if (!red && E.STUDIO_LAND_PROBE !== '1') git('branch', '-f', 'port/main', 'HEAD');
git('checkout', '-q', '--detach', before); done(red ? 1 : 0);
`);
      const trainCode = `import { runUnityTrain } from ${fileUrlOf(S)('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane) => handed.push(lane.task) } });
console.log(JSON.stringify({ landed: r.landed, held: (r.held || []).map((h) => h.task), handed, logs: logs.filter((l) => /target alone is|common|batches in a row/.test(l)).map((l) => l.slice(0, 400)) }));`;
      const evFile = path.join(S, '.studio', 'events-370c.jsonl');
      let n = 0;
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
        for (const [t, f] of [['T-1', 'a.txt'], ['T-2', 'shared.txt'], ['T-3', 'c.txt'], ['T-4', 'd.txt']]) {
          const br = `feat/${t.toLowerCase()}`; g(R, 'checkout', '-q', '-B', br, 'port/main'); write(R, f, 'x\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', br);
          heads[t] = g(R, 'rev-parse', br).stdout.trim(); g(R, 'checkout', '-q', 'dev');
        }
        const eng = { land: `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branches}`, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, redRank };
        write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: eng } })}\n`);
        fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
        // The train before this one was red on the same test with T-1, T-2, T-4 and T-5 (T-5 has landed since).
        fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-reds.json'), JSON.stringify({ reds: [{ train: 'prev-1', at: new Date().toISOString(), lanes: ['T-1', 'T-2', 'T-4', 'T-5'], tests: [X], stage: 'play' }] }));
        const queue = ['T-1', 'T-2', 'T-3', 'T-4'].map((task, i) => ({ task, agent: `p-${i}`, branch: `feat/${task.toLowerCase()}`, head: heads[task], at: new Date(Date.now() + i).toISOString() }));
        fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(queue));
        const f = path.join(S, `.probe-370c-${n}.mjs`);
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
        return { a, runs, cs: events.filter((e) => /common_suspects$/.test(e.type)).map((e) => e.meta), ta: events.filter((e) => /target_alone$/.test(e.type)).map((e) => e.meta) };
      };
      const on = await train('on');
      await guard('3.70 (c1t) a whole train, redRank on, the test red in the train before with T-1, T-2, T-4: the train holds T-1, T-2, T-4 in one go after its first red and lands T-3 (fails before: one lane at a time)', () => [
        on.cs.length === 1 && on.cs[0].action === 'hold' && on.cs[0].hold.join() === 'T-1,T-2,T-4' && on.a.landed?.join() === 'T-3' && on.a.held?.sort().join() === 'T-1,T-2,T-4', J(on)]);
      const sh = await train('shadow');
      await guard('3.70 (c1u) the same in shadow: one common_suspects event with the one command (--hold T-1,T-2,T-4 --restart), nothing held by it; the target alone is said with its run: "green on 1 test(s) by name", the event carries meta.play and the count', () => [
        sh.cs.length === 1 && sh.cs[0].action === 'propose' && /--hold T-1,T-2,T-4 --restart/.test(sh.cs[0].command || '') && sh.a.logs?.some((l) => /the target alone is green on 1 test\(s\) by name/.test(l))
          && sh.ta.some((m) => m.play === 'by-name' && m.count === 1 && m.status === 'pass'), J(sh)]);
    });

    // ================= c5: a restart keeps its greens =================
    await section('c5', async () => {
      const S = studio('c5');
      const R = path.join(T, 'c5repo');
      fs.mkdirSync(R, { recursive: true });
      g(R, 'init', '-q', '-b', 'port/main');
      for (const s of ['Move', 'Fees', 'Bank', 'Cart']) write(R, `Sim/${s}/${s}.cs`, `class ${s} { }\n`);
      write(R, 'Smoke/S.txt', 's\n'); write(R, 'Rest/R.txt', 'r\n');
      g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
      const heads = {};
      for (const [t, s] of [['A', 'Move'], ['B', 'Fees'], ['C', 'Bank'], ['D', 'Cart']]) {
        g(R, 'checkout', '-q', '-B', `feat/${t}`, 'port/main'); write(R, `Sim/${s}/${s}.cs`, `class ${s} { int ${t}; }\n`); g(R, 'add', '-A'); g(R, 'commit', '-qm', t);
        heads[t] = g(R, 'rev-parse', 'HEAD').stdout.trim();
      }
      g(R, 'checkout', '-q', 'port/main');
      const ctl = path.join(T, 'c5-calls.jsonl');
      const stub = path.join(T, 'c5-stub.mjs');
      fs.writeFileSync(stub, `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(ctl)}, JSON.stringify({ f: process.argv[2] }) + '\\n');\nconsole.log('  Passed Game.Rules.Tests.Works [1 ms]');\n`);
      write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { target: 'port/main', cwd: fwd(R), rules: {
        test: `node "${fwd(stub)}" ALL`, focus: { test: `node "${fwd(stub)}" "{filter}"`, map: [{ match: '^Sim/(\\w+)/', filter: 'Cat=$1' }], smoke: 'Cat=Smoke', fullEveryHours: 24 },
        shards: { keep: 'reads', rest: 'Rest', reads: { smoke: ['^Smoke/'], rest: ['^Rest/'] } } } } } }, null, 2)}\n`);
      // As at the studio: a full pass on record from the landings, and no sharded run that reused nothing for over a day.
      write(S, '.studio/engine/unity-rules.json', `${JSON.stringify({ trees: {}, runs: [], lastFullAt: new Date().toISOString(), shardsFreshAt: new Date(Date.now() - 30 * 3600000).toISOString() })}\n`);
      const code = `import { rulesConfig, rulesGate } from ${fileUrlOf(S)('harness/engine-rules.mjs')};
import { chainOnTarget } from ${fileUrlOf(S)('harness/unity-train.mjs')};
const [list, id, heads] = [process.argv[2], process.argv[3], JSON.parse(process.argv[4])];
const repo = ${JSON.stringify(R)}; const root = process.cwd();
const tip = ${JSON.stringify(g(R, 'rev-parse', 'port/main').stdout.trim())};
const cfg = rulesConfig('unity', { root, repo, ref: 'port/main' });
const lanes = list.split(',').map((t) => ({ task: t, branch: 'feat/' + t, head: heads[t] }));
const logs = [];
const r = rulesGate({ engine: 'unity', repo, tip, lanes, cfg, from: [repo], owe: true, root, id, log: (m) => logs.push(String(m)), chain: (t, ls) => chainOnTarget(repo, t, ls, id, 'unity', { union: [] }) });
console.log(JSON.stringify({ green: Boolean(r.green), kept: r.kept.map((l) => l.task), mode: r.mode, logs: logs.filter((l) => /kept green from|reuses no green|kept for/.test(l)).map((l) => l.slice(0, 300)) }));`;
      fs.writeFileSync(path.join(S, '.probe-370c-c5.mjs'), code);
      const calls = () => { try { return fs.readFileSync(ctl, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).f); } catch { return []; } };
      const check = (lanes, id, hs = heads) => {
        const k = calls().length;
        const r = spawnSync(process.execPath, ['.probe-370c-c5.mjs', lanes, id, JSON.stringify(hs)], { windowsHide: true, cwd: S, encoding: 'utf8', timeout: 300000,
          env: { ...base, STUDIO_MAIN_ROOT: S, AGENT_EVENTS_FILE: path.join(S, '.studio', 'events-370c.jsonl') } });
        let a; try { a = JSON.parse(String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop()); } catch { a = { _raw: out(r).slice(-1500) }; }
        return { ...a, ran: calls().slice(k).flatMap((f) => f.split('|')).sort() };
      };
      const t1 = check('A,B,C,D', 't370-1');
      const t2 = check('A,B,C', 't370-2');
      await guard('3.70 (c5) a restart after D is held: the new train\'s rules check of A, B, C (another tree, its lanes unchanged) runs no part again and says "kept green from train t370-1: 4 of 4 parts" (fails before: every part ran again, "this focus check reuses no green from another tree")', () => [
        t1.green && t1.ran.length === 5 && t2.green && t2.ran.length === 0 && t2.logs?.some((l) => /kept green from train t370-1: 4 of 4 parts/.test(l)), J({ t1, t2 })]);
      g(R, 'checkout', '-q', 'feat/B'); write(R, 'Sim/Fees/Fees.cs', 'class Fees { int B2; }\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'B again');
      const hB = { ...heads, B: g(R, 'rev-parse', 'HEAD').stdout.trim() };
      g(R, 'checkout', '-q', 'port/main');
      const t3 = check('A,B,C', 't370-3', hB);
      await guard('3.70 (c5b) one changed lane (B moved): only the part whose key changed (Cat=Fees) runs again; the other three are kept from train t370-1 (fails before: all four ran)', () => [
        t3.green && t3.ran.join() === 'Cat=Fees' && t3.logs?.some((l) => /kept green from train t370-1: 3 of 4 parts/.test(l)), J({ t3 })]);
      const rk = await imp('harness/rules-kept.mjs');
      const old = { tree: 'x', at: new Date(Date.now() - 30 * 3600000).toISOString() };
      await guard('3.70 (c5c) adversarial: while the backstop is due, a green from another tree older than freshEveryHours still does not answer; its own tree\'s green always does', () => [
        !rk.keptAnswers(old, 'y', 'due', { shards: { freshEveryHours: 24 } }) && rk.keptAnswers(old, 'x', 'due', { shards: { freshEveryHours: 24 } }) && rk.keptAnswers(old, 'y', '', {}), 'keptAnswers']);
    });
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
