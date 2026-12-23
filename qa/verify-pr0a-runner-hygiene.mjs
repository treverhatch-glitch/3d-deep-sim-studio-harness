/**
 * qa/verify-pr0a-runner-hygiene.mjs — fail-before / pass-after regressions for PR-0A
 * (C-21 rules-finish/engine-rules, C-22 engine-quarantine/unity-train, C-32 train-hold cancel & locking).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const J = (x) => JSON.stringify(x);
const mk = (p) => { fs.mkdirSync(p, { recursive: true }); return p; };
const wf = (p, text) => { mk(path.dirname(p)); fs.writeFileSync(p, text); };
const url = (dir, rel) => pathToFileURL(path.join(dir, rel)).href;
const fwd = (p) => String(p).replace(/\\/g, '/');

function initGit(cwd, branch = 'main') {
  const env = {
    ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
  };
  const g = (...a) => spawnSync('git', a, { cwd, env, encoding: 'utf8', windowsHide: true });
  g('init', '-q', '-b', branch);
  g('add', '-A');
  g('commit', '-qm', 'init', '--no-verify');
  return g;
}

function holdMutexChild(mutexPath, holdMs, onReleaseCode = '') {
  const code = `
    import fs from 'node:fs';
    import os from 'node:os';
    import path from 'node:path';
    const f = ${J(mutexPath)};
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ pid: process.pid, host: os.hostname(), at: Date.now(), n: 1 }));
    process.stdout.write('LOCKED\\n');
    setTimeout(() => {
      ${onReleaseCode}
      try { fs.rmSync(f, { force: true }); } catch {}
      process.exit(0);
    }, ${holdMs});
  `;
  return new Promise((resolve, reject) => {
    const ch = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let buf = '';
    ch.stdout.on('data', (d) => {
      buf += d.toString();
      if (buf.includes('LOCKED')) resolve(ch);
    });
    ch.on('error', reject);
    ch.on('exit', (c) => { if (!buf.includes('LOCKED')) reject(new Error(`holder exited ${c}`)); });
  });
}

export async function verify({ dir, report, tmpRoot }) {
  const imp = (rel) => import(url(dir, rel));
  const T = mk(path.join(tmpRoot, `pr0a-${process.pid}`));
  const ok = (name, cond, detail) => report(name, Boolean(cond), cond ? '' : String(detail).slice(0, 1200));

  await testC21({ imp, T, ok });
  await testC22({ dir, imp, T, ok });
  await testC32Hold({ imp, T, ok });
}

async function testC21({ imp, T, ok }) {
  const fin = await imp('harness/rules-finish.mjs');
  const er = await imp('harness/engine-rules.mjs');

  // C-21a: non-timeout error in second run is labeled 'error' (not 'timeout'), while true timeout stays 'timeout'
  const mkJob = () => ({
    parts: [{ filter: 'P0', command: 'x', usual: 10 }, { filter: 'P1', command: 'x', usual: 10 }],
    root: T, engine: 'unity', train: 't-c21a', max: 2, env: {},
  });
  const ran0 = { results: [{ filter: 'P0', status: 'pass', seconds: 2 }, { filter: 'P1', status: 'error', timedOut: true, seconds: 60 }], atOnce: 2, decisions: [] };
  const notesErr = [];
  const outErr = fin.finishRun(ran0, mkJob(), {
    cfg: {}, wholeMin: 1, log: () => {}, deps: {
      run: () => ({ ran: { results: [{ filter: 'P1', status: 'error', timedOut: false, errorCode: 'ENOENT', seconds: 1 }], atOnce: 1, decisions: [] } }),
      signal: () => {}, notice: (n) => notesErr.push(n),
    },
  });
  const outTmo = fin.finishRun(ran0, mkJob(), {
    cfg: {}, wholeMin: 1, log: () => {}, deps: {
      run: () => ({ ran: { results: [{ filter: 'P1', status: 'error', timedOut: true, seconds: 60 }], atOnce: 1, decisions: [] } }),
      signal: () => {}, notice: () => {},
    },
  });
  ok('PR0A-C21a: finishRun labels non-timeout error as error and preserves true timeout',
    outErr.finish?.result === 'error' && outErr.finishNote === '' && notesErr.length === 0
      && outTmo.finish?.result === 'timeout' && /timed out again/.test(outTmo.finishNote),
    J({ err: outErr.finish, errNote: outErr.finishNote, notesErr, tmo: outTmo.finish, tmoNote: outTmo.finishNote }));

  // C-21b: sequential split keeps earlier green parts on ETIMEDOUT in non-shards focus split mode
  const r21b = mk(path.join(T, 'c21b-root'));
  const repo21b = mk(path.join(T, 'c21b-repo'));
  const stub = path.join(T, 'c21b-stub.mjs');
  wf(stub, `const f = process.argv[2] || '';
if (f === 'P0') { console.log('Passed!'); process.exit(0); }
setTimeout(() => process.exit(0), 90000);
`);
  wf(path.join(repo21b, 'a.txt'), 'a\n');
  const g21b = initGit(repo21b);
  const sha21b = g21b('rev-parse', 'HEAD').stdout.trim();
  const cfg21b = {
    // 15 s: P0 has to end inside it on a loaded machine too (1.5 s was too short on a Windows runner); P1 never does.
    command: `node "${fwd(stub)}"`, inputs: [], timeoutMin: 0.25, timeoutSet: true,
    focus: { split: true, splitMax: 1 },
  };
  const sel21b = {
    mode: 'focus', filter: 'P0|P1', command: cfg21b.command, shards: false,
    parts: [
      { filter: 'P0', command: `node "${fwd(stub)}" P0` },
      { filter: 'P1', command: `node "${fwd(stub)}" P1` },
    ],
    partKeys: { P0: 'part:P0-key', P1: 'part:P1-key' },
  };
  const res21b = er.runRulesAt({
    engine: 'unity', repo: repo21b, sha: sha21b, cfg: cfg21b, sel: sel21b,
    root: r21b, id: 't-21b', useCache: false, log: () => {}, env: { ...process.env, STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_PROGRAMS: 'off' },
  });
  const cache21b = JSON.parse(fs.readFileSync(er.rulesFile(r21b, 'unity'), 'utf8'));
  const p0Kept = cache21b.parts?.['part:P0-key']?.status === 'pass';
  ok('PR0A-C21b: sequential split keeps earlier passing parts on timeout',
    res21b.status === 'error' && p0Kept, J({ status: res21b.status, why: res21b.why, p0Kept, parts: Object.keys(cache21b.parts || {}) }));

  // C-21c: timedOut cache stores load, expires by timedOutTtlMin, and bypasses when load drops
  const r21c = mk(path.join(T, 'c21c-root'));
  const repo21c = mk(path.join(T, 'c21c-repo'));
  const passStub = path.join(T, 'c21c-pass.mjs');
  wf(passStub, 'console.log("Passed!"); process.exit(0);\n');
  wf(path.join(repo21c, 'x.txt'), 'x\n');
  const g21c = initGit(repo21c);
  const sha21c = g21c('rev-parse', 'HEAD').stdout.trim();
  const cfg21c = { command: `node "${fwd(passStub)}"`, inputs: [], timeoutMin: 10, timeoutSet: false, timedOutTtlMin: 60 };
  const sel21c = { mode: 'full', filter: '', command: cfg21c.command };
  const key21c = er.rulesKey({ repo: repo21c, sha: sha21c, cfg: cfg21c, sel: sel21c, print: '' });
  // Case 1: expired by TTL (2h old, same load)
  const twoHoursAgo = new Date(Date.now() - 120 * 60000).toISOString();
  wf(er.rulesFile(r21c, 'unity'), J({ trees: {}, timedOut: { [key21c]: { min: 30, load: 1, at: twoHoursAgo, mode: 'full' } } }));
  const resTtl = er.runRulesAt({
    engine: 'unity', repo: repo21c, sha: sha21c, cfg: cfg21c, sel: sel21c,
    root: r21c, id: 't-ttl', useCache: true, log: () => {}, env: { ...process.env, STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_PROGRAMS: 'off' },
  });
  // Case 2: recent (2 min ago) recorded under load 2.0, re-run at load 1.0
  const twoMinAgo = new Date(Date.now() - 2 * 60000).toISOString();
  wf(er.rulesFile(r21c, 'unity'), J({ trees: {}, timedOut: { [key21c]: { min: 60, load: 2.0, at: twoMinAgo, mode: 'full' } } }));
  const resLoad = er.runRulesAt({
    engine: 'unity', repo: repo21c, sha: sha21c, cfg: cfg21c, sel: sel21c,
    root: r21c, id: 't-load', useCache: true, log: () => {}, env: { ...process.env, STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_PROGRAMS: 'off' },
  });
  // Case 3: fresh timeout at load 1.0 records load field in rules.json
  const r21cRec = mk(path.join(T, 'c21c-rec'));
  const cfgRec = { command: `node "${fwd(stub)}" P1`, inputs: [], timeoutMin: 0.015, timeoutSet: false, limits: false };
  er.runRulesAt({
    engine: 'unity', repo: repo21c, sha: sha21c, cfg: cfgRec, sel: { mode: 'full', filter: '', command: cfgRec.command },
    root: r21cRec, id: 't-rec', useCache: false, log: () => {}, env: { ...process.env, STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_PROGRAMS: 'off' },
  });
  const recSaved = Object.values(JSON.parse(fs.readFileSync(er.rulesFile(r21cRec, 'unity'), 'utf8')).timedOut || {})[0];
  ok('PR0A-C21c: timedOut cache expires by TTL, bypasses on load drop, and records load',
    resTtl.status === 'pass' && !resTtl.notRun && resLoad.status === 'pass' && !resLoad.notRun && typeof recSaved?.load === 'number',
    J({ ttl: { status: resTtl.status, notRun: resTtl.notRun }, load: { status: resLoad.status, notRun: resLoad.notRun }, recSaved }));
}

async function testC22({ dir, imp, T, ok }) {
  const eq = await imp('harness/engine-quarantine.mjs');
  const ut = await imp('harness/unity-train.mjs');

  // C-22a: engine-quarantine locks studio/game.json writes with withFileLock('game-json')
  const r22a = mk(path.join(T, 'c22a'));
  const gf = path.join(r22a, 'studio', 'game.json');
  wf(gf, J({
    engines: {
      unity: {
        quarantine: [{ test: 'Game.Tests.A', by: 'owner', why: 'flaky', at: new Date().toISOString(), until: '2099-01-01T00:00:00.000Z' }],
      },
    },
  }));
  const mutex = path.join(r22a, '.studio', 'locks', 'game-json.mutex');
  const holder = await holdMutexChild(mutex, 300, `
    const cur = JSON.parse(fs.readFileSync(${J(gf)}, 'utf8'));
    cur.concurrentMarker = 'preserved';
    fs.writeFileSync(${J(gf)}, JSON.stringify(cur, null, 2));
  `);
  const t0 = Date.now();
  const lifted = eq.liftQuarantine(r22a, 'unity', { test: 'Game.Tests.A', by: 'owner' });
  const elapsed = Date.now() - t0;
  await new Promise((res) => (holder.exitCode !== null ? res() : holder.once('exit', res)));
  const afterGame = JSON.parse(fs.readFileSync(gf, 'utf8'));
  ok('PR0A-C22a: engine-quarantine locks studio/game.json writes via withFileLock',
    lifted.ok && elapsed >= 200 && afterGame.concurrentMarker === 'preserved' && afterGame.engines.unity.quarantine.length === 0,
    J({ lifted, elapsed, marker: afterGame.concurrentMarker, qLen: afterGame.engines?.unity?.quarantine?.length }));

  // C-22b: withQuarantine anchors to --filter / -testFilter instead of lastIndexOf
  const qf = eq.quarantineFilterOf({ term: 'FullyQualifiedName!={test}', join: '&', whole: '--filter "{terms}"' }).qf;
  const cmd1 = eq.withQuarantine('dotnet test SimTests.csproj --filter "Sim" --results-directory out/Sim', 'Sim', qf, ['Game.Tests.Bad']);
  const cmd2 = eq.withQuarantine('Unity.exe -testFilter "MyTests" -logFile out/MyTests.log', 'MyTests', qf, ['Game.Tests.Bad']);
  ok('PR0A-C22b: withQuarantine anchors to --filter/-testFilter instead of lastIndexOf',
    cmd1 === 'dotnet test SimTests.csproj --filter "(Sim)&FullyQualifiedName!=Game.Tests.Bad" --results-directory out/Sim'
      && cmd2 === 'Unity.exe -testFilter "(MyTests)&FullyQualifiedName!=Game.Tests.Bad" -logFile out/MyTests.log',
    J({ cmd1, cmd2 }));

  // C-22c: prefix negation in unityFilterArg, clearing inherited STUDIO_UNITY_QUARANTINE_FILTER, and EditMode quarantine under Play focus
  const pref = ut.unityFilterArg(['MyGame.PlayTests'], ['MyGame.PlayTests.FlakyTest']);
  const exact = ut.unityFilterArg(['Game.Tests.X', 'Game.Tests.Q'], ['Game.Tests.Q']);
  const envPos = eq.quarantineEnv(T, 'unity', ['Game.Tests.A'], true);

  // Live train run with inherited stale STUDIO_UNITY_QUARANTINE_FILTER and Play focus + active EditMode quarantine
  const S = mk(path.join(T, 'c22c-studio'));
  for (const rel of ['harness', 'scripts', 'qa', 'package.json']) {
    fs.cpSync(path.join(dir, rel), path.join(S, rel), { recursive: true });
  }
  const R = mk(path.join(T, 'c22c-repo'));
  const GW = mk(path.join(T, 'c22c-gw'));
  wf(path.join(R, 'Assets', 'Sim', 'a.cs'), 'class A {}\n');
  const gR = initGit(R, 'port/main');
  gR('checkout', '-q', '-b', 'dev');
  gR('worktree', 'add', '-q', GW, 'port/main');
  gR('checkout', '-q', '-B', 'feat/play', 'port/main');
  wf(path.join(R, 'Assets', 'Play', 'p.cs'), 'class P {}\n');
  gR('add', '-A');
  gR('commit', '-qm', 'play change', '--no-verify');
  const head = gR('rev-parse', 'feat/play').stdout.trim();
  gR('checkout', '-q', 'dev');

  const runsFile = path.join(T, 'c22c-runs.jsonl');
  const landStub = path.join(T, 'c22c-land.mjs');
  wf(landStub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, outF, br] = process.argv.slice(2);
const E = process.env;
spawnSync('git', ['-c','user.name=t','-c','user.email=t@e','merge','-q','--no-ff','-m','land','refs/heads/' + br], { cwd: gw });
fs.appendFileSync(outF, JSON.stringify({
  q: E.STUDIO_QUARANTINE ?? null,
  qfilter: E.STUDIO_UNITY_QUARANTINE_FILTER ?? null,
  playArgs: E.STUDIO_UNITY_PLAYMODE_ARGS ?? null,
  editArgs: E.STUDIO_UNITY_EDITMODE_ARGS ?? null,
}) + '\\n');
console.log('[quarantine] honoured');
`);
  wf(path.join(S, 'studio', 'game.json'), J({
    engines: {
      unity: {
        land: `node "${fwd(landStub)}" "${fwd(GW)}" "${fwd(runsFile)}" {branch}`,
        target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, rules: false,
        batchMax: 2, landProbe: false, board: false,
        play: { focus: { map: [{ match: '^Assets/Play/', filter: 'MyGame.PlayTests' }] } },
        quarantine: [{
          test: 'MyGame.EditTests.FlakyEdit', by: 'owner', why: 'flaky',
          at: new Date().toISOString(), until: '2099-01-01T00:00:00.000Z',
        }],
      },
    },
  }));
  wf(path.join(S, '.studio', 'engine', 'unity-full-land.json'), J({ at: new Date().toISOString(), tree: head }));
  wf(path.join(S, '.studio', 'train', 'unity-queue.json'), J([{ task: 'T-1', agent: 'b1', branch: 'feat/play', head, at: new Date().toISOString() }]));
  const probe = path.join(S, '.probe-c22c.mjs');
  wf(probe, `import { runUnityTrain } from ${J(url(S, 'harness/unity-train.mjs'))};
await runUnityTrain({ root: process.cwd(), log: () => {}, deps: { handBack: () => {} } });
`);
  spawnSync(process.execPath, [probe], {
    cwd: S, encoding: 'utf8', windowsHide: true, timeout: 60000,
    env: {
      ...process.env, STUDIO_MAIN_ROOT: S, AGENT_EVENTS_FILE: path.join(S, '.studio', 'events.jsonl'),
      STUDIO_MACHINE_SCAN: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_CPU_PROBE: 'off',
      STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off',
      STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
      STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off',
      STUDIO_VERIFY_DETACH: 'off', STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1',
      STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off',
      STUDIO_REACHABILITY: 'off', STUDIO_ENGINE_KILLED_RETRY_SEC: '0',
      STUDIO_UNITY_QUARANTINE_FILTER: '!Stale.Inherited.Test',
    },
  });
  const runs = fs.existsSync(runsFile) ? fs.readFileSync(runsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const run0 = runs[0] || {};
  ok('PR0A-C22c: clears inherited STUDIO_UNITY_QUARANTINE_FILTER, guards EditMode under Play focus, preserves Retraction 1',
    pref === '-testFilter "MyGame.PlayTests;!MyGame.PlayTests.FlakyTest"'
      && exact === '-testFilter "Game.Tests.X"'
      && !('STUDIO_UNITY_QUARANTINE_FILTER' in envPos)
      && run0.qfilter === null
      && String(run0.editArgs || '').includes('!MyGame.EditTests.FlakyEdit'),
    J({ pref, exact, envPos, run0 }));
}

async function testC32Hold({ imp, T, ok }) {
  const th = await imp('harness/train-hold.mjs');

  // C-32d-1: waitDecision polls <engine>-cancel.json and exits immediately with { cancelled: true }
  const r1 = mk(path.join(T, 'c32-cancel'));
  wf(path.join(r1, '.studio', 'train', 'unity-cancel.json'), J({ train: 'tr-1', by: 'owner', why: 'stop now', at: new Date().toISOString() }));
  const t0 = Date.now();
  const res = th.waitDecision(r1, 'unity', 'tr-1', 0.03, [], ['T-1']);
  const ms = Date.now() - t0;
  ok('PR0A-C32-cancel: waitDecision returns { cancelled: true } promptly on <engine>-cancel.json',
    res?.cancelled === true && res?.by === 'owner' && ms < 500, J({ res, ms }));

  // C-32d-2: waitDecision guards window/decide transitions with withFileLock('train-decide')
  const r2 = mk(path.join(T, 'c32-lock'));
  const mutex = path.join(r2, '.studio', 'locks', 'train-decide.mutex');
  const df = path.join(r2, '.studio', 'train', 'unity-decide.json');
  const holder = await holdMutexChild(mutex, 300, `
    fs.mkdirSync(path.dirname(${J(df)}), { recursive: true });
    fs.writeFileSync(${J(df)}, JSON.stringify({ train: 'tr-2', hold: ['T-1'], by: 'owner', why: 'ok', at: new Date().toISOString() }));
  `);
  const t1 = Date.now();
  const d2 = th.waitDecision(r2, 'unity', 'tr-2', 0.02, [], ['T-1']);
  const ms2 = Date.now() - t1;
  await new Promise((res2) => (holder.exitCode !== null ? res2() : holder.once('exit', res2)));
  // Before fix: waitDecision does not wait for train-decide.mutex and hits staleDecision on an empty decideFile, or proceeds before 200ms
  // Wait: if decideFile is written on release, waitDecision could pick it up on the 1s poll later — so use a 0.001 min (60ms) window!
  // Let's check: with window 0.001 min (60ms):
  //   Before fix: waitDecision never waits for mutex, window expires in ~60ms (< 200ms) -> returns null!
  //   After fix: waitDecision waits for mutex (300ms) BEFORE checking/writing window, OR reads decideFile after lock releases -> elapsed >= 250ms!
  const r3 = mk(path.join(T, 'c32-lock2'));
  const mutex3 = path.join(r3, '.studio', 'locks', 'train-decide.mutex');
  const holder3 = await holdMutexChild(mutex3, 300, '');
  const t3 = Date.now();
  th.waitDecision(r3, 'unity', 'tr-3', 0.001, [], ['T-1']);
  const ms3 = Date.now() - t3;
  await new Promise((res3) => (holder3.exitCode !== null ? res3() : holder3.once('exit', res3)));
  const decAfter = JSON.parse(fs.readFileSync(df, 'utf8'));
  ok('PR0A-C32-lock: waitDecision acquires withFileLock("train-decide") around decideFile/windowFile',
    ms3 >= 220 && d2 === null && Boolean(decAfter?.stale), J({ ms3, ms2, d2, stale: decAfter?.stale }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr0a-'));
  let bad = 0;
  let total = 0;
  const report = (label, pass, detail = '') => {
    total += 1;
    console.log(`[pr0a] ${pass ? 'PASS' : 'FAIL'} ${label}${pass ? '' : ` :: ${detail}`}`);
    if (!pass) bad += 1;
  };
  verify({ dir, report, tmpRoot })
    .catch((e) => { bad += 1; console.error(`[pr0a] ERROR ${e.stack || e}`); })
    .finally(() => {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      console.log(`[pr0a] SUMMARY ${total - bad}/${total} PASS, ${bad}/${total} FAIL`);
      process.exit(bad ? 1 : 0);
    });
}
