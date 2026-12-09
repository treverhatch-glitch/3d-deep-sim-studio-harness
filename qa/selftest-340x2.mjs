/**
 * qa/selftest-340x2.mjs — 3.40 (x2): `engine probe on` guards itself, under STUDIO_DOOR_V2. Only a person or the overseer
 * turns it on, with a reason kept in the probe record (armed); the probe is then on trial until one probe run ends
 * cleanly, and a probe run that fails (no verdict) or hangs (past its limit) turns it off again by itself (auto: true),
 * with an event to the overseer and a decision record. After the trial, engines.<x>.play.probeOffAfter failed or hung
 * runs in a row do. No owner key or signature anywhere. A stand-in studio as qa/selftest-340y.mjs; the probe runs at
 * the hand-in check (task done --train), the train in x2-i1 and x2-t, a stand-in land script whose probe answer a file sets.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { eventsOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, pinnedMachine, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest340X2({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const T = path.join(tmpRoot, `s340x2-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const KEY = path.join(T, 'owner-key.pem');
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: KEY, CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const ON = { STUDIO_DOOR_V2: 'on' };

  // ---- the stand-in studio: its own git (the overseer is "ovr"), events file, engine settings ----
  const S = path.join(tmpRoot, `340x2-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  write(S, 'studio/overseer.json', `${JSON.stringify({ stage: 1, agent: 'ovr' })}\n`);
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340x2.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventsOf(evFile);
  const u = fileUrlOf(S);
  const probeRec = path.join(S, '.studio', 'train', 'unity-probe.json');
  const decFile = path.join(S, '.studio', 'decisions.jsonl');
  const readJ = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const readL = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const raw = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
  const decisions = () => readL(decFile);
  const autoOff = () => evs().filter((e) => e.type === 'task.train.unity.probe_auto_off');
  const reset = () => {
    for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy', 'attempts']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
    for (const f of [decFile, path.join(S, 'studio', 'task-holds.json')]) fs.rmSync(f, { force: true });
    fs.writeFileSync(evFile, '');
  };
  const putRevoked = () => write(S, '.studio/train/unity-probe.json', JSON.stringify({ honoured: false, revoked: true, why: 'main moved during a probe that must land nothing', train: 'U-1', at: '2026-12-05T03:29:00.000Z' }));

  // ---- the stand-in land script: STUDIO_LAND_PROBE=1 answers as <ctl> says; a run that lands merges, red on "RED-TEST" ----
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const mode = (() => { try { return fs.readFileSync(ctl, 'utf8').trim(); } catch { return 'green'; } })();
const probe = E.STUDIO_LAND_PROBE === '1';
fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ probe, mode, srcs, named: E.STUDIO_LAND_RETRY_TESTS || null }) + '\\n');
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const red = () => { console.log('Failed : Game.Tests.OwnTests.Run'); console.log('  Expected: 1  But was: 2'); console.log('1 test(s) failed'); };
if (probe) {
  if (mode === 'hang') { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15000); process.exit(0); }
  if (mode === 'fail') { console.log('the editor stopped before any test ran'); process.exit(4); }
  if (mode !== 'mute') console.log('[land-probe] honoured');
  if (mode === 'red') { red(); process.exitCode = 1; } else process.exitCode = 0;
} else {
  const before = git('rev-parse', 'HEAD').stdout.trim();
  for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); process.exit(2); }
  if (git('grep', '-q', 'RED-TEST', 'HEAD', '--').status === 0) { red(); git('reset', '-q', '--hard', before); process.exitCode = 1; }
}
`);
  let rn = 0;
  const repo = (marker = '') => {
    const R = path.join(T, `repo-${++rn}`); const GW = path.join(T, `gate-${rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'base\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev');
    g(R, 'worktree', 'add', '-q', GW, 'port/main');
    g(R, 'checkout', '-q', '-B', 'feat/t', 'port/main');
    write(R, 'Tests/OwnTests.cs', `class OwnTests {\n  // ${marker}\n}\n`); write(R, 'Sim/Own.cs', 'class Own {}\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'feat/t work');
    g(R, 'checkout', '-q', 'dev');
    return { R, GW, tip: () => g(R, 'rev-parse', 'port/main').stdout.trim() };
  };
  const cfgOf = (E, ctl, extra = {}) => ({ land: `node "${fwd(stub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, board: false, queueTests: 'play', queueCompileMaxMin: 2, landProbe: true, ...extra });
  let pn = 0;
  const child = (code, env = {}) => {
    const f = path.join(S, `.probe-340x2-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf({ ...ON, ...env }), encoding: 'utf8', timeout: 300000 });
    try { fs.rmSync(f, { force: true }); } catch { /* the runner's sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return { ...JSON.parse(l), _out: out(r).slice(-1500) }; } catch { return { _raw: out(r).slice(-2500) }; }
  };
  // The hand-in (task done --train): the door runs the lane's own test class through the probe.
  const handIn = (env = {}) => {
    fs.rmSync(path.join(S, '.studio', 'train', 'unity-queue.json'), { force: true });
    const r = child(`import { queueUnityTask } from ${u('harness/unity-train.mjs')};
const r = queueUnityTask(process.cwd(), { engine: 'unity', task: 'T-501', branch: 'feat/t', agent: 'porter-a' });
console.log(JSON.stringify({ ok: r.ok, error: r.error || null, message: r.message }));`, env);
    const qt = evs().filter((e) => e.type === 'task.train.unity.queue_tests').pop()?.meta || null;
    return { r, qt, rec: readJ(probeRec) };
  };
  const cli = (args, env = {}) => spawnSync(process.execPath, [path.join(S, 'harness', 'engine.mjs'), ...args], { cwd: S, env: envOf(env), encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const probeOn = (by, why, env = {}) => cli(['probe', 'on', '--engine', 'unity', '--by', by, ...(why === null ? [] : ['--why', why])], { ...ON, ...env });
  const ROWS = {
    person: [{}, 'pat', true],
    overseer: [{ STUDIO_LOCK_OWNER: 'ovr' }, 'ovr', true],
    crew: [{ CLAUDECODE: '1', STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-a' }, 'pat', false],
    cleared: [{ CLAUDECODE: '', AI_AGENT: '', CODEX_SANDBOX: '', GEMINI_CLI: '', STUDIO_LOCK_OWNER: 'builder-a' }, 'pat', false],
    pinned: [{ STUDIO_TASK_PIN: 'T-501' }, 'pat', false],
  };
  // A scenario: a fresh studio state and engine repo, the probe revoked, then switched on by a person (on: false skips that).
  const scene = ({ mode = 'green', marker = '', extra = {}, on = true } = {}) => {
    reset();
    const E = repo(marker); const ctl = path.join(T, `ctl-${rn}`);
    fs.writeFileSync(ctl, mode);
    setEngines({ unity: cfgOf(E, ctl, extra) });
    putRevoked();
    const pOn = on ? probeOn('pat', 'the land script was fixed') : null;
    return { E, ctl, pOn, mode: (m) => fs.writeFileSync(ctl, m) };
  };

  // ================= x2-1 WHO =================
  {
    const got = {};
    for (const [name, [env, by]] of Object.entries(ROWS)) {
      reset(); putRevoked();
      const before = raw(probeRec); const ev0 = evs().length;
      const r = probeOn(by, 'checked the land script', env);
      got[name] = { code: r.status, refused: /Refused/.test(out(r)), same: raw(probeRec) === before, decisions: decisions().length, events: evs().length - ev0, armed: readJ(probeRec)?.armed?.by || null };
    }
    await guard('3.40 (x2-1) WHO: probe on is accepted for a person and the named overseer (each switch-on armed in the probe record by that name); refused for a crew agent, an agent shell with its marker variables cleared, and a shell with a task pin claiming to be a person: exit 1, the record byte for byte unchanged, no decision record, no event', () => [
      Object.entries(ROWS).every(([n, [, by, yes]]) => (yes ? got[n].code === 0 && got[n].armed === by && got[n].decisions === 1 : got[n].code === 1 && got[n].refused && got[n].same && got[n].decisions === 0 && got[n].events === 0)),
      J(got)]);
  }

  // ================= x2-2 REASON =================
  {
    reset(); putRevoked();
    const before = raw(probeRec);
    const none = probeOn('pat', null); const blank = probeOn('pat', '   \t ');
    const kept = raw(probeRec) === before && decisions().length === 0 && evs().length === 0;
    const t0 = new Date().toISOString();
    const ok = probeOn('pat', 'the land script prints its probe line now');
    const d = decisions().find((x) => x.action === 'engine probe on'); const a = readJ(probeRec)?.armed;
    await guard('3.40 (x2-2) REASON: without --why, and with a blank one, probe on is refused and nothing changes; with one, the decision record AND the probe record (armed) carry by, why and when (fails before: the probe record is deleted, no armed)', () => [
      none.status === 1 && blank.status === 1 && kept && ok.status === 0 && d?.by === 'pat' && /prints its probe line/.test(d?.why || '') && Boolean(d?.at)
        && a?.by === 'pat' && a?.why === 'the land script prints its probe line now' && String(a?.at || '') >= t0.slice(0, 16) && !readJ(probeRec)?.revoked,
      J({ none: [none.status, out(none).slice(0, 160)], blank: [blank.status, out(blank).slice(0, 160)], kept, d, rec: readJ(probeRec) })]);
  }

  // ================= x2-3 FAILS, x2-4 HANGS (and what they leave: x2-i3) =================
  const noBlame = () => ({
    holds: fs.existsSync(path.join(S, 'studio', 'task-holds.json')), attempts: fs.existsSync(path.join(S, '.studio', 'attempts')), flakes: fs.existsSync(path.join(S, '.studio', 'train', 'unity-flakes.json')),
    queue: (readJ(path.join(S, '.studio', 'train', 'unity-queue.json')) || []).map((e) => Object.keys(e).filter((k) => /hold|own|wait|verified|red|blame/i.test(k))).flat(),
    events: evs().filter((e) => /hand.?back|\.hold|breaker|own_?red|flaky|blame|park/i.test(e.type)).map((e) => e.type),
  });
  const blame = {};
  {
    const sc = scene({ mode: 'fail' });
    const h = handIn();
    const rec = h.rec || {}; const ev = autoOff(); const d = decisions().find((x) => x.action === 'engine probe auto-off');
    blame.failed = noBlame();
    await guard('3.40 (x2-3) FAILS: on trial, a probe run with no verdict (the land script exits 4, an error) turns the probe off by itself: the record is revoked with auto true, why naming "failed" and what was seen (exit 4), and the armed block it undoes (by pat, the reason); one warn event probe_auto_off to the overseer (kind failed, armedBy, armedWhy, armedAt, task); a decision record "engine probe auto-off" by unity-train; the lane is still queued, its tests "not judged" (fails before: nothing turns it off)', () => [
      sc.pOn.status === 0 && rec.revoked === true && rec.auto === true && rec.honoured === false && /^failed\b/.test(rec.why || '') && /exit 4|exited 4/.test(rec.why || '') && rec.armed?.by === 'pat' && /land script was fixed/.test(rec.armed?.why || '')
        && ev.length === 1 && ev[0].status === 'warn' && ev[0].to === 'overseer' && ev[0].meta?.kind === 'failed' && ev[0].meta?.armedBy === 'pat' && /land script was fixed/.test(ev[0].meta?.armedWhy || '') && Boolean(ev[0].meta?.armedAt) && ev[0].meta?.task === 'T-501'
        && d?.by === 'unity-train' && /^failed\b/.test(d?.why || '') && h.r.ok === true && h.qt?.verdict !== 'pass',
      J({ rec, ev, d, h: { r: h.r.message?.slice(0, 300), qt: h.qt } })]);
    // the same with the land script green but silent about the probe (not shown honoured), with landProbe unset
    const sm = scene({ mode: 'mute', extra: { landProbe: false } });
    write(S, '.studio/train/unity-probe.json', JSON.stringify({ ...readJ(probeRec), honoured: true, train: 'U-2' }));
    const m = handIn();
    await guard('3.40 (x2-3b) FAILS: on trial, a probe run that passes but never shows it honours STUDIO_LAND_PROBE (no "[land-probe] honoured", landProbe unset) is a failed probe run: turned off, auto, kind failed, why says it was not shown honoured (fails before)', () => [
      sm.pOn.status === 0 && m.rec?.revoked === true && m.rec?.auto === true && /^failed\b/.test(m.rec?.why || '') && /honour/.test(m.rec?.why || '') && autoOff()[0]?.meta?.kind === 'failed', J({ rec: m.rec, qt: m.qt })]);
  }
  {
    const sc = scene({ mode: 'hang', extra: { queueCompileMaxMin: 0.05 } });
    const h = handIn();
    const rec = h.rec || {}; const ev = autoOff(); const d = decisions().find((x) => x.action === 'engine probe auto-off');
    blame.hung = noBlame();
    await guard('3.40 (x2-4) HANGS: on trial, a probe run that outlives its time limit (a few seconds here: queueCompileMaxMin 0.05) is ended and turns the probe off: revoked, auto, why naming "hung" with the limit in minutes, the armed block; the event (kind hung) and the decision record; the lane is still queued with its tests not judged (fails before)', () => [
      sc.pOn.status === 0 && rec.revoked === true && rec.auto === true && /^hung\b/.test(rec.why || '') && /\d min/.test(rec.why || '') && rec.armed?.by === 'pat'
        && ev.length === 1 && ev[0].meta?.kind === 'hung' && ev[0].to === 'overseer' && d?.by === 'unity-train' && /^hung\b/.test(d?.why || '') && h.r.ok === true && h.qt?.verdict !== 'pass',
      J({ rec, ev, d, qt: h.qt, r: h.r.message?.slice(0, 200) || h.r._raw })]);
  }
  await guard('3.40 (x2-i3) ADVERSARIAL: the turn-off blames nobody: after x2-3 and x2-4 no task hold file, no attempt (breaker) record, no flake record, no hold/ownRed/waitTarget/verified field on the queue entry, and no hand-back, hold, breaker, flaky or blame event', () => [
    ['failed', 'hung'].every((k) => blame[k] && !blame[k].holds && !blame[k].attempts && !blame[k].flakes && !blame[k].queue.length && !blame[k].events.length), J(blame)]);

  // ================= x2-5 TRIAL ENDS =================
  {
    const res = {};
    for (const mode of ['green', 'red']) {
      const sc = scene({ mode });
      const h = handIn();
      res[mode] = { on: sc.pOn.status, rec: h.rec, auto: autoOff().length, verdict: h.qt?.verdict, ran: h.qt?.ran, ok: h.r.ok };
    }
    await guard('3.40 (x2-5) TRIAL ENDS: a clean probe run ends the trial (armed.passedAt) and leaves the probe on: green ("Play Mode probe" judged it), and red with a named test (the lane is refused as its own red, the probe WORKING); neither turns it off, no probe_auto_off (fails before: no armed record)', () => [
      ['green', 'red'].every((m) => res[m].on === 0 && res[m].rec && !res[m].rec.revoked && Boolean(res[m].rec.armed?.passedAt) && res[m].auto === 0)
        && (res.green.ran || []).includes('Play Mode probe') && res.red.verdict === 'own-red' && res.red.ok === false,
      J(res)]);
  }

  // ================= x2-6 AFTER THE TRIAL =================
  {
    const sc = scene({ mode: 'green', extra: { play: { probeOffAfter: 2 } } });
    const steps = [];
    const step = (mode) => { sc.mode(mode); const h = handIn(); steps.push({ mode, revoked: Boolean(h.rec?.revoked), auto: Boolean(h.rec?.auto), passed: Boolean(h.rec?.armed?.passedAt), inRow: h.rec?.armed?.inRow ?? null, offs: autoOff().length }); };
    for (const m of ['green', 'fail', 'green', 'fail', 'fail']) step(m);
    const last = readJ(probeRec) || {};
    await guard('3.40 (x2-6) AFTER THE TRIAL (engines.unity.play.probeOffAfter 2): green ends the trial; one failed run leaves it on (1 in a row); a clean run resets the count; two failed runs in a row turn it off with the same record (auto, kind failed, the armed block) and one probe_auto_off event (fails before)', () => [
      J(steps.map((s) => [s.mode, s.revoked ? 'off' : s.inRow || 0])) === J([['green', 0], ['fail', 1], ['green', 0], ['fail', 1], ['fail', 'off']])
        && steps.slice(0, 4).every((s) => s.passed && s.offs === 0) && steps[4].auto && steps[4].offs === 1 && /^failed\b/.test(last.why || '') && last.armed?.by === 'pat' && /2 .*in a row|in a row/.test(last.why || ''),
      J({ steps, last })]);
  }

  // ================= x2-7 NO SIGNATURE =================
  {
    const pick = () => { const rec = readJ(probeRec) || {}; const d = decisions().find((x) => x.action === 'engine probe on') || {}; return { rec: { ...rec, at: 0, armed: rec.armed ? { ...rec.armed, at: 0 } : null }, d: { action: d.action, by: d.by, why: d.why, as: d.as, evidence: d.evidence } }; };
    reset(); putRevoked(); fs.rmSync(KEY, { force: true });
    const a = probeOn('pat', 'no key here'); const pa = pick();
    reset(); putRevoked();
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(KEY, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const b = probeOn('pat', 'no key here'); const pb = pick();
    fs.rmSync(KEY, { force: true });
    const strip = (t) => t.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T');
    await guard('3.40 (x2-7) NO SIGNATURE: with no owner key anywhere a person\'s probe on works; with an owner key present it works the same and asks for nothing: same exit, same words, same probe record and decision apart from times', () => [
      a.status === 0 && b.status === 0 && strip(out(a)) === strip(out(b)) && J(pa) === J(pb) && !/sign|owner key|permission/i.test(out(b)) && pa.rec.armed?.by === 'pat',
      J({ a: out(a).slice(0, 200), b: out(b).slice(0, 200), pa, pb })]);
  }

  // ================= x2-off =================
  {
    const offRun = (mode, extra = {}) => {
      reset();
      const E = repo(); const ctl = path.join(T, `ctl-${rn}`); fs.writeFileSync(ctl, mode);
      setEngines({ unity: cfgOf(E, ctl, { landProbe: false, ...extra }) });
      write(S, '.studio/train/unity-probe.json', JSON.stringify({ honoured: true, train: 'U-3', at: '2026-12-06T10:00:00.000Z' }));
      const before = raw(probeRec);
      const h = handIn({ STUDIO_DOOR_V2: 'off' });
      return { raw: h.r._raw || null, same: raw(probeRec) === before, types: [...new Set(evs().map((e) => e.type))].filter((t) => /probe/.test(t)), dec: decisions().length, ok: h.r.ok, verdict: h.qt?.verdict, why: (h.qt?.notJudged || []).map((m) => `${m.runner}: ${m.why}`) };
    };
    reset(); putRevoked();
    const verb = cli(['probe', 'on', '--engine', 'unity', '--by', 'pat', '--why', 'x'], { STUDIO_DOOR_V2: 'off' });
    const still = raw(probeRec) !== null && readJ(probeRec)?.revoked === true;
    const fail = offRun('fail'); const hang = offRun('hang', { queueCompileMaxMin: 0.05 });
    await guard('3.40 (x2-off) STUDIO_DOOR_V2 off: "probe on" is no verb (the revoke stays); a failing and a hanging probe run at the hand-in leave the probe record byte for byte as it was, write no probe event and no decision, and say what they said before (not judged: exited 4, or "the land script gave no result")', () => [
      !/Refused|cleared/.test(out(verb)) && still && [fail, hang].every((x) => x.same && !x.types.length && x.dec === 0 && x.ok === true && x.verdict === 'not-run')
        && /Play Mode probe: .*exited 4/.test(fail.why.join(' | ')) && /Play Mode probe: the land script gave no result \(exit SIGTERM\)/.test(hang.why.join(' | ')),
      J({ verb: [verb.status, out(verb).slice(0, 160)], fail, hang })]);
  }

  // ================= x2-t: the train's by-name step is a probe run too =================
  {
    const sc = scene({ mode: 'fail' });
    const E = sc.E;
    for (const [br, f, t] of [['feat/a', 'a.txt', 'a\n'], ['feat/b', 'b.txt', '// RED-TEST\n']]) { g(E.R, 'checkout', '-q', '-B', br, 'port/main'); write(E.R, f, t); g(E.R, 'add', '-A'); g(E.R, 'commit', '-qm', br); }
    g(E.R, 'checkout', '-q', 'dev');
    const tip0 = E.tip();
    write(S, '.studio/train/unity-queue.json', JSON.stringify(['feat/a', 'feat/b'].map((branch, i) => ({ task: `T-60${i + 1}`, agent: `porter-${i}`, branch, head: g(E.R, 'rev-parse', branch).stdout.trim(), at: new Date(Date.now() + i).toISOString() }))));
    const tr = child(`import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: () => {} } });
console.log(JSON.stringify({ landed: r.landed, logs: logs.filter((l) => /turned itself off/.test(l)) }));`);
    const runs = runsOf(sc.ctl); const rec = readJ(probeRec) || {}; const ev = autoOff();
    const alone = runs.filter((x) => x.probe && x.named && x.srcs.every((b) => /-target$/.test(b)));
    const onLanes = runs.filter((x) => x.probe && !x.srcs.every((b) => /-target$/.test(b)));
    await guard('3.40 (x2-t) the train\'s by-name runs are probe runs: on trial, its by-name run of the target alone (the check before blame) gives no verdict and turns the probe off (auto, kind failed, the train named in the record and the event), one line in the train log says so, no by-name step on lanes runs after it (complete runs judge them), and the red lane does not land (fails before)', () => [
      sc.pOn.status === 0 && alone.length === 1 && !onLanes.length && rec.revoked === true && rec.auto === true && /^failed\b/.test(rec.why || '') && Boolean(rec.train) && ev.length === 1 && ev[0].meta?.train === rec.train
        && (tr.logs || []).length === 1 && !(tr.landed || []).includes('T-602') && g(E.R, 'merge-base', '--is-ancestor', 'feat/b', 'port/main').status !== 0 && E.tip() !== tip0,
      J({ rec: { ...rec, why: String(rec.why || '').slice(0, 60) }, ev: ev.map((e) => e.meta?.train), landed: tr.landed, logs: (tr.logs || []).length, runs, raw: tr._raw?.slice(-300) })]);
  }

  // ================= adversarial =================
  // x2-i1: the lane's own test is red, the probe on trial hangs: the turn-off lets nothing through; the train's own run refuses it.
  {
    const sc = scene({ mode: 'hang', marker: 'RED-TEST', extra: { queueCompileMaxMin: 0.05 } });
    const tip0 = sc.E.tip();
    const h = handIn();
    const q = (readJ(path.join(S, '.studio', 'train', 'unity-queue.json')) || []).find((e) => e.task === 'T-501') || {};
    const door = (readJ(path.join(S, '.studio', 'engine', 'unity-queue-tests.json')) || []).pop() || {};
    sc.mode('green');
    const tr = child(`import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }) } });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, held: (r.held || []).map((x) => x.task), dropped: (r.dropped || []).map((d) => d.task), handed }));`);
    const runs = runsOf(sc.ctl);
    await guard('3.40 (x2-i1) ADVERSARIAL: a lane whose own test is red hands in while the probe is on trial and the probe hangs: the probe turns itself off (auto, hung), the hand-in does not say its tests passed (not judged, judged empty), the queue entry is not marked verified, and the train\'s own complete run judges it red and refuses it: nothing lands, the target does not move, no by-name run on a lane follows the turn-off (a run of the target alone may)', () => [
      h.rec?.revoked === true && h.rec?.auto === true && /^hung\b/.test(h.rec?.why || '') && h.r.ok === true && h.qt?.verdict !== 'pass' && !(h.qt?.judged || []).length && door.verdict !== 'pass'
        && !Object.keys(q).some((k) => /verified|judged/i.test(k)) && !(tr.landed || []).length && sc.E.tip() === tip0
        && runs.some((x) => !x.probe && x.srcs.length) && !runs.slice(1).some((x) => x.probe && !x.srcs.every((b) => /-target$/.test(b))),
      J({ rec: h.rec, qt: h.qt, q, door, tr: { ...tr, _out: undefined, _raw: tr._raw }, runs })]);
  }
  // x2-i2: an agent cannot get the probe turned on through the guard; only probe on by a person or the overseer clears an auto revoke.
  {
    const sc = scene({ mode: 'fail' });
    handIn();
    const off = raw(probeRec);
    const agents = Object.entries(ROWS).filter(([, r]) => !r[2]).map(([n, [env, by]]) => { const r = probeOn(by, 'agent wants it back', env); return { n, code: r.status, same: raw(probeRec) === off }; });
    sc.mode('green'); const again = handIn();
    const src = fs.readFileSync(path.join(dir, 'harness', 'unity-train.mjs'), 'utf8').split('\n');
    const writers = src.map((l, i) => [l, i]).filter(([l]) => /(writeJson|rmSync|writeFileSync|renameSync)\(probeFile\(/.test(l)).map(([, i]) => { for (let k = i; k >= 0; k -= 1) { const m = /^(?:export )?(?:const|function|async function) (\w+)/.exec(src[k]); if (m) return m[1]; } return '?'; });
    const others = fs.readdirSync(path.join(dir, 'harness')).filter((f) => f.endsWith('.mjs') && f !== 'unity-train.mjs' && /(?<!state)-probe\.json/.test(fs.readFileSync(path.join(dir, 'harness', f), 'utf8')));
    const person = probeOn('pat', 'looked at the hang: fixed');
    await guard('3.40 (x2-i2) ADVERSARIAL: after an automatic turn-off every agent-shell row of x2-1 is still refused and leaves the auto revoke as it is; a later clean hand-in does not bring it back (the probe is not run); the only code that writes the probe record is the record helper (which never clears a revoke), the trial count (which stops at a revoke), the turn-off and probe on; a person\'s probe on then arms it again', () => [
      Boolean(off) && readJ(probeRec) && agents.length === 3 && agents.every((a) => a.code === 1 && a.same) && again.rec?.revoked === true && again.rec?.auto === true
        && !(again.qt?.ran || []).includes('Play Mode probe') && writers.length >= 1 && writers.every((w) => ['noteProbe', 'probeOn', 'probeAutoOff', 'probeRan'].includes(w)) && writers.includes('probeAutoOff') && !others.length
        && person.status === 0 && readJ(probeRec)?.armed?.why === 'looked at the hang: fixed' && !readJ(probeRec)?.revoked,
      J({ agents, again: again.rec, writers, others, person: out(person).slice(0, 200) })]);
  }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the runner's sweep */ }
  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the runner's sweep */ }
}
