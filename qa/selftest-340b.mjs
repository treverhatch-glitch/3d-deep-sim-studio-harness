/**
 * qa/selftest-340b.mjs — 3.40 (b): a land run ends a hung test itself (engines.<x>.play.watch, harness/land-watch.mjs)
 * and `train status` names the test a long land run is on. Stand-ins: a land command that appends to its own log every
 * 100 ms (a "paused" heartbeat, a moving one, one test that never ends, a log cut short) and stops itself after 30 s, so
 * a watch that never fires costs time, not a hang. Limits are fractions of a minute; nothing waits a fixed time.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest340B({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const J = (x) => JSON.stringify(x).slice(0, 2500);
  const T = path.join(tmpRoot, `s340b-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });

  // ---- b6: the step rules (pure) ----
  const steps = await import(pathToFileURL(path.join(dir, 'harness', 'engine-steps.mjs')).href);
  const red = (more) => ({ kind: 'land', group: ['A', 'B'], status: 'red', failures: ['Game.Tests.A.Works'], ...more });
  const opts = { lanes: ['A', 'B'], flaky: () => true, stageRetry: true, timeoutRetry: () => true };
  const plain = [red({ timeoutOnly: true }), red({})].map((x) => steps.nextStep({ ...opts, results: [x] }).step);
  const hungSteps = [red({ timeoutOnly: true, hung: true }), red({ hung: true })].map((x) => steps.nextStep({ ...opts, results: [x] }).step);
  const hungStage = steps.nextStep({ ...opts, flaky: () => false, results: [red({ hung: true })] }).step;

  const clean = {};
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|PSModulePath|OS|COMPUTERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const S = path.join(T, 'studio');
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340b.jsonl');
  const cancelFile = path.join(T, 'train-cancel.json');
  const env = {
    ...clean, ...ident, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, STUDIO_TRAIN_CANCEL: `${cancelFile}|TR-1`, STUDIO_MACHINE_SCAN: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_DISK_MIN_FREE_GB: '0', STUDIO_HEAVY_OOM_RETRY: 'off',
    STUDIO_OWNER_KEY: path.join(T, 'no-key.pem'), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlOf(S);
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs';
const [mode, log] = process.argv.slice(2);
fs.mkdirSync('logs', { recursive: true });
const put = (l) => fs.appendFileSync(log, l + '\\n');
console.log('Game.Tests.A.Works TimeoutException');
let i = 0;
setInterval(() => {
  i += 1;
  if (mode === 'paused' || mode === 'paused-short') { if (i === 1) put('Running Game.Tests.A.Works'); put('[beat] paused tick=7'); }
  if (mode === 'paused-anon') put('[beat] paused tick=7');
  if (mode === 'moving') { if (i === 1) put('Running Game.Tests.A.Works'); put('[beat] paused tick=' + i); }
  if (mode === 'slow') { if (i === 1) put('Running Game.Tests.B.Slow'); put('frame ' + i); }
  if (mode === 'cut') { if (i === 10) fs.writeFileSync(log, ''); if (i === 20) fs.writeFileSync(log, 'Running Game.Tests.C.Other\\n'); put('[beat] paused tick=' + i); }
  if (i >= (['moving', 'paused-short', 'cut'].includes(mode) ? 40 : 300)) process.exit(0);
}, 100);
`);
  const watch = (more = {}) => ({ log: 'logs/play-*.log', test: '^Running (\\S+)', testMaxMin: 5, stuck: [{ line: '^\\[beat\\] paused tick=(\\d+)', maxMin: 0.02 }], everySec: 0.2, ...more });
  let n = 0;
  const land = (mode, play) => {
    const cwd = path.join(T, `run-${++n}`);
    fs.mkdirSync(cwd, { recursive: true });
    setEngines({ unity: { land: `node "${fwd(stub)}" ${mode} logs/play-${n}.log`, cwd: fwd(cwd), timeoutMin: 5, rules: false, ...(play ? { play: { watch: play } } : {}) } });
    fs.writeFileSync(evFile, '');
    const probe = path.join(S, '.probe-340b.mjs');
    fs.writeFileSync(probe, `import { runUnityGate } from ${u('harness/unity-gate.mjs')};
const r = await runUnityGate({ engine: 'unity', landMeta: { train: 'TR-1' } });
console.log(JSON.stringify(r));`);
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [probe], { windowsHide: true, cwd: S, env, encoding: 'utf8', timeout: 240000 });
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    let j; try { j = JSON.parse(l); } catch { j = { _raw: out(r).slice(-1500) }; }
    return { ...j, sec: Math.round((Date.now() - t0) / 1000), hungEv: evs(/^engine\.land\.hung$/).map((e) => e.meta), cancelled: fs.existsSync(cancelFile), state: fs.existsSync(path.join(S, '.studio', 'engine', 'unity-land-watch.json')) };
  };
  const brief = (r) => ({ status: r.status, why: r.why, failures: r.failures, hung: r.hung, timeouts: r.timeouts, sec: r.sec, hungEv: r.hungEv, cancelled: r.cancelled, raw: r._raw });

  try {
    const b1 = land('paused', watch());
    await guard('3.40 (b1) a "paused" heartbeat with the same token past stuck.maxMin ends the land command (well before its 30 s): the run is red with the test named as its one failure and cause hung, engine.land.hung { test, rule, minutes, lastLine } is emitted, the train is not cancelled (fails before: the watch did not exist; the run went on to its own end and was green)', () => [
      b1.status === 'red' && /^hung: /.test(b1.why) && J(b1.failures) === '["Game.Tests.A.Works"]' && b1.hung?.test === 'Game.Tests.A.Works' && b1.hung?.rule === 'stuck' && b1.sec < 25
        && b1.hungEv.length === 1 && b1.hungEv[0].test === 'Game.Tests.A.Works' && b1.hungEv[0].rule === 'stuck' && b1.hungEv[0].minutes >= 0.02 && /paused tick=7/.test(b1.hungEv[0].lastLine) && !b1.cancelled && !b1.state, J(brief(b1))]);
    const b1b = land('paused-anon', watch());
    await guard('3.40 (b1b) the same with no test name seen: red "hung: <the stuck line>" with no test named (a red on the batch), not "not run" (fails before: green)', () => [
      b1b.status === 'red' && /hung: "\[beat\] paused tick=7"/.test(b1b.why) && !b1b.failures && b1b.hung?.test === null && b1b.hungEv.length === 1 && !b1b.cancelled, J(brief(b1b))]);
    const b2 = land('moving', watch());
    await guard('3.40 (b2) a heartbeat whose token changes each beat is never ended: the run is green, no engine.land.hung', () => [
      b2.status === 'pass' && !b2.hung && !b2.hungEv.length, J(brief(b2))]);
    const b3 = land('slow', watch({ testMaxMin: 0.02, stuck: [] }));
    await guard('3.40 (b3) the same test "now running" past testMaxMin, with no stuck line: ended, red on that test, rule test (fails before: green)', () => [
      b3.status === 'red' && J(b3.failures) === '["Game.Tests.B.Slow"]' && b3.hung?.rule === 'test' && b3.hungEv[0]?.rule === 'test' && b3.sec < 25 && !b3.cancelled, J(brief(b3))]);
    const b4 = land('paused-short', null);
    await guard('3.40 (b4) no play.watch: no watch (no state file, no engine.land.hung), the same paused run lands green as before', () => [
      b4.status === 'pass' && !b4.hung && !b4.hungEv.length && !b4.state, J(brief(b4))]);
    // b5: the wrapper's run, and the look itself on a log cut short and rewritten.
    const b5 = land('cut', watch());
    const lw = await import(pathToFileURL(path.join(dir, 'harness', 'land-watch.mjs')).href);
    const L = path.join(T, 'look', 'play-1.log');
    fs.mkdirSync(path.dirname(L), { recursive: true });
    const st = path.join(T, 'look', 'state.json');
    const w = lw.watchOf({ log: 'play-*.log', test: '^Running (\\S+)', testMaxMin: 1, stuck: [{ line: 'paused (\\d+)', maxMin: 1 }] }, path.dirname(L), st);
    const look = lw.startLook(w, Date.now() - 5000);
    fs.writeFileSync(L, 'Running Game.Tests.A.First\npaused 1\n');
    const t = Date.now();
    const h1 = look.look(t);
    fs.writeFileSync(L, 'Running Game.Tests.B\n');
    const h2 = look.look(t + 30000);
    const s2 = JSON.parse(fs.readFileSync(st, 'utf8')).test;
    fs.appendFileSync(L, 'paused 1\n');
    const h3 = look.look(t + 120000);
    await guard('3.40 (b5) a log cut short and rewritten mid-run does not crash the watch: the run lands green, and the look starts that log over (the new test is named; the timers start again from the cut)', () => [
      b5.status === 'pass' && !b5.hungEv.length && h1 === null && h2 === null && s2 === 'Game.Tests.B' && h3?.rule === 'test' && h3?.test === 'Game.Tests.B' && h3.minutes === 1.5, J({ b5: brief(b5), h1, h2, s2, h3 })]);
    await guard('3.40 (b6) a hung test is not a timeout flake and gets no quiet retry: the hung run has no "timeouts" though its output names a timeout, and nextStep runs no timeout, flaky or stage retry on a hung red (without hung: retries as before; fails before: retry)', () => [
      !b1.timeouts && plain.every((s) => s === 'retry') && hungSteps.every((s) => s !== 'retry') && hungStage !== 'retry', J({ timeouts: b1.timeouts, plain, hungSteps, hungStage })]);

    // b7: a running train on its land stage, past 1.5 times the usual 1 min, with the watch's state file.
    const statusOf = (stageMin) => {
      const now = Date.now();
      write(S, '.studio/engine/durations.json', JSON.stringify({ unity: [{ kind: 'land', ms: 60000, status: 'pass', at: new Date().toISOString() }] }));
      write(S, '.studio/engine/unity-land-watch.json', JSON.stringify({ test: 'Game.Tests.D.Waits', since: now - 9 * 60000, at: now }));
      write(S, '.studio/locks/unity-train.lock', JSON.stringify({ id: 'TR-9', pid: process.pid, by: 't', at: now - stageMin * 60000, lanes: ['A'], stage: { name: 'land', at: now - stageMin * 60000 }, stages: [] }));
      const p = path.join(S, '.probe-340b-status.mjs');
      fs.writeFileSync(p, `import { unityStatusText } from ${u('harness/unity-train.mjs')};\nconsole.log(unityStatusText(process.cwd(), { engine: 'unity' }));`);
      return out(spawnSync(process.execPath, [p], { windowsHide: true, cwd: S, env, encoding: 'utf8', timeout: 120000 }));
    };
    const long = statusOf(10);
    const short = statusOf(1.2);
    await guard('3.40 (b7) train status names the test a land run is on once the run is past 1.5 times its usual length (not before) (fails before: no such line)', () => [
      /Test now running: Game\.Tests\.D\.Waits, 9 min so far; this land run is past 1\.5 times its usual 1 min/.test(long) && !/Test now running/.test(short), J({ long: long.split('\n').filter((x) => /now|Stage/.test(x)), short: short.split('\n').filter((x) => /now running/.test(x)) })]);
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 }); } catch { /* temp */ }
  }
}
