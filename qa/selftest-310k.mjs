/**
 * qa/selftest-310k.mjs — 3.10 (k): a hung engine run is noticed and ended without a person. Stand-in commands: a child
 * that sleeps silently (once, or always), one that prints, one that burns CPU. The hang watch (engines.<x>.hang, here a
 * few seconds, samples every 0.3 s) dumps, ends and retries a hung rules run once; a second hang is "not judged", nobody
 * blamed; working runs are never ended; npm run engine -- kill-hung ends only an idle run the harness started.
 * Scaffolding as qa/selftest-298c.mjs: a studio copy, a made-up engine repo, a rulesGate probe.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest310K({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s310k-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_TEST_FREEMEM_MB: '64000',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-310k-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `310k-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (p) => !/[\\/](\.git|\.lanes|node_modules)$/.test(p) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setGame = (unity) => write(S, 'studio/game.json', `${JSON.stringify({ machine: { sampleSec: 0.3 }, engines: { unity } }, null, 2)}\n`);
  setGame({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-310k.jsonl');
  const envOf = () => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S });
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probeFile = (code) => { const f = path.join(S, `.probe-310k-${++pn}.mjs`); fs.writeFileSync(f, code); return f; };
  const probe = (code, env = {}) => {
    const f = probeFile(code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...envOf(), ...env }, encoding: 'utf8', timeout: 240000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const lines = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const events = (type) => lines(evFile).filter((e) => e.type === type);
  const resetState = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); fs.writeFileSync(evFile, ''); };
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const started = [];
  const nap = (ms) => new Promise((r) => { setTimeout(r, ms); });

  // The stand-in: "hang <n>" sleeps silently on its first n runs (counted in <ctl>-n), then passes; "print" prints for
  // 4 s; "burn" burns CPU silently for 4 s; "say" prints one line, then sleeps silently.
  const stub = path.join(T, 'stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs';
const [mode, ctl, n] = process.argv.slice(2);
const read = () => { try { return Number(fs.readFileSync(ctl + '-n', 'utf8')); } catch { return 0; } };
if (mode === 'hang') { const k = read(); fs.writeFileSync(ctl + '-n', String(k + 1)); if (k < Number(n)) setTimeout(() => {}, 600000); else console.log('  Passed Game.Tests.Works [1 ms]'); }
if (mode === 'print') { let i = 0; const t = setInterval(() => { console.log('working ' + i); if (++i > 13) clearInterval(t); }, 300); }
if (mode === 'burn') { const end = Date.now() + 4000; while (Date.now() < end) { /* busy */ } console.log('done'); }
if (mode === 'say') { console.log('hi-k6 before the hang'); setTimeout(() => {}, 600000); }
`);
  const cmd = (mode, ctl = path.join(T, 'ctl'), n = 0) => `node "${fwd(stub)}" ${mode} "${fwd(ctl)}" ${n}`;

  // The engine repo: one lane, so the gate has a batch to keep queued.
  const R = path.join(T, 'repo');
  fs.mkdirSync(R, { recursive: true });
  g(R, 'init', '-q', '-b', 'port/main');
  write(R, 'Sim/Fees/Fees.cs', 'class Fees { }\n');
  g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
  const tip = g(R, 'rev-parse', 'port/main').stdout.trim();
  g(R, 'checkout', '-q', '-b', 'feat/a'); write(R, 'Sim/Fees/Fees.cs', 'class Fees { int a; }\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'a');
  const headA = g(R, 'rev-parse', 'feat/a').stdout.trim();
  g(R, 'checkout', '-q', 'port/main');
  const GATE = `import { rulesConfig, rulesGate } from ${u('harness/engine-rules.mjs')};
import { chainOnTarget } from ${u('harness/unity-train.mjs')};
import { hangLines } from ${u('harness/hang.mjs')};
const cfg = rulesConfig('unity', { root: process.cwd() }); const logs = []; const t0 = Date.now();
const repo = ${J(fwd(R))};
const r = rulesGate({ engine: 'unity', repo, tip: ${J(tip)}, lanes: [{ task: 'T-1', branch: 'feat/a', head: ${J(headA)} }], cfg, from: [repo], root: process.cwd(), id: 'k', owe: true, useCache: false, log: (m) => logs.push(String(m)), chain: (t, ls) => chainOnTarget(repo, t, ls, 'g310k', 'unity') });
console.log(JSON.stringify({ ms: Date.now() - t0, green: r.green || null, kept: r.kept.map((l) => l.task), dropped: r.dropped.length, notJudged: r.notJudged || null, why: r.why, hang: hangLines(process.cwd(), 'unity') }));`;

  // k1: a silent idle rules run is dumped, ended and run once more; the retry's green is used.
  await guard('3.10 (k1) a silent idle rules run is dumped, ended and retried once, and the retry\'s green is used (fails before this fix: it ran to the timeout)', async () => {
    resetState();
    const ctl = path.join(T, 'k1');
    setGame({ hang: { min: 0.05 }, rules: { test: cmd('hang', ctl, 1), timeoutMin: 1.5 } });
    const r = probe(GATE);
    const ev = events('engine.hang');
    const dump = ev[0] ? path.join(S, ev[0].meta.dump) : '';
    const ok = r.green && r.ms < 60000 && r.kept.join() === 'T-1' && ev.length === 1 && ev[0].meta.result === 'retried' && dump && fs.existsSync(dump) && r.hang?.[0]?.includes('hung, ended and retried');
    return [ok, J({ r, ev })];
  });

  // k1b: the same in the parallel parts runner (rules-parts.mjs): a hung part runs once more alone and passes.
  await guard('3.10 (k1b) a hung rules part in the parallel runner is ended and runs once more alone, then passes (fails before this fix: it ran to the timeout)', async () => {
    resetState();
    const ctl = path.join(T, 'k1b');
    setGame({ hang: { min: 0.05 } });
    const job = { parts: [{ filter: 'Cat=Fees', command: cmd('hang', ctl, 1) }], root: S, engine: 'unity', train: 'kb', cwd: T, env: envOf(), timeoutMs: 60000, infra: [], max: 2, gb: 0, floorGb: 0, freeGb: 100, pollMs: 100 };
    const w = spawnSync(process.execPath, [path.join(S, 'harness', 'rules-parts.mjs')], { input: JSON.stringify(job), cwd: S, env: envOf(), encoding: 'utf8', windowsHide: true, timeout: 120000 });
    let res = null; try { res = JSON.parse(String(w.stdout).trim().split('\n').pop()); } catch { res = { raw: out(w).slice(-1500) }; }
    const ok = res?.results?.[0]?.status === 'pass' && (res.decisions || []).some((d) => /hung, and was ended/.test(d)) && events('engine.hang').length === 1;
    return [ok, J(res)];
  });

  // k2: hung twice: not judged, nobody blamed, the lane kept; one notice.
  await guard('3.10 (k2) a rules run that hangs twice ends "not judged": nobody blamed, the lane stays queued, one notice (fails before this fix: it ran to the timeout and ended in a time-out error)', async () => {
    resetState();
    const ctl = path.join(T, 'k2');
    setGame({ hang: { min: 0.05 }, rules: { test: cmd('hang', ctl, 9), timeoutMin: 1.5 } });
    const r = probe(GATE);
    const ev = events('engine.hang');
    const notes = lines(path.join(S, '.studio', 'comm', 'notices.jsonl')).filter((n) => /^hang:/.test(n.key));
    const ok = /hung twice/.test(r.notJudged || '') && /a hang, not a test result/.test(r.why) && r.dropped === 0 && r.kept.join() === 'T-1' && ev.map((e) => e.meta.result).join() === 'retried,not-run' && notes.length === 1 && r.hang?.[0]?.includes('not run');
    return [ok, J({ r, ev, notes })];
  });

  // k3 / k5 / k6: runs through runLimitedSync with the kind's own sample, as the harness starts them.
  const RUN = `import { runLimitedSync } from ${u('harness/run-limited.mjs')};
import { runSample } from ${u('harness/run-cost.mjs')};
const smp = runSample(process.cwd(), 'unity', process.env.KIND, { label: 'k' }); const t0 = Date.now();
const r = runLimitedSync(process.env.CMD, { sample: smp, timeoutMs: Number(process.env.TMO), encoding: 'utf8' });
console.log(JSON.stringify({ ms: Date.now() - t0, status: r.status, error: r.error?.code || null, hung: r.hung || null, hang: smp?.hang || null, out: String(r.stdout || '').slice(-200) }));`;
  const runOf = (kind, c, tmo = 30000) => probe(RUN, { KIND: kind, CMD: c, TMO: String(tmo) });

  await guard('3.10 (k3) a slow but working run (output, or CPU) is never ended by the hang watch (fails before this fix: nothing watched; the check is that the watch leaves it alone)', async () => {
    resetState();
    setGame({ hang: { min: 0.03 } });
    const p = runOf('rules Cat=Fees', cmd('print'));
    const b = runOf('compile', cmd('burn'));
    const ok = p.status === 0 && !p.hung && /working 13/.test(p.out) && p.hang && b.status === 0 && !b.hung && /done/.test(b.out) && !events('engine.hang').length;
    return [ok, J({ p, b })];
  });

  await guard('3.10 (k5) "min": 0 turns the watch off, and land runs are not watched by default (fails before this fix: no setting)', async () => {
    resetState();
    setGame({ hang: { min: 0 } });
    const off = runOf('rules Cat=Fees', cmd('say'), 4000);
    setGame({});
    const land = probe(`import { runSample } from ${u('harness/run-cost.mjs')};
const k = (x) => runSample(process.cwd(), 'unity', x)?.hang || null;
console.log(JSON.stringify({ land: k('land with-rules'), rules: k('rules'), compile: k('compile'), after: k('after-land'), quick: k('quick') }));`);
    setGame({ hang: { land: 20 } });
    const landOn = probe(`import { runSample } from ${u('harness/run-cost.mjs')}; console.log(JSON.stringify(runSample(process.cwd(), 'unity', 'land with-rules')?.hang || null));`);
    const ok = off.error === 'ETIMEDOUT' && !off.hung && !off.hang && land.land === null && land.quick === null && land.rules?.min === 15 && land.compile?.min === 15 && land.after?.min === 15 && landOn?.min === 20;
    return [ok, J({ off, land, landOn })];
  });

  await guard('3.10 (k6) the dump holds the process tree and the last output (fails before this fix: no dump)', async () => {
    resetState();
    setGame({ hang: { min: 0.05 } });
    const r = runOf('after-land', cmd('say'));
    const text = r.hung?.dump ? fs.readFileSync(r.hung.dump, 'utf8') : '';
    const ok = r.status === 125 && /Process tree \(pid/.test(text) && /\bnode\b/.test(text) && /hi-k6 before the hang/.test(text) && /Last samples/.test(text);
    return [ok, J({ r, text: text.slice(0, 1500) })];
  });

  // k4: the verb. A watched run started in the background (watch at 0.6 min; the verb agrees after a third of it).
  await guard('3.10 (k4) kill-hung ends an idle harness run, refuses a pid the harness did not start, refuses a busy run without --force, and logs each use (fails before this fix: no such verb)', async () => {
    resetState();
    setGame({ hang: { min: 0.6 } });
    const bg = (kind, c) => { const f = probeFile(RUN); const p = spawn(process.execPath, [f], { cwd: S, env: { ...envOf(), KIND: kind, CMD: c, TMO: '120000' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); started.push(p); let o = ''; p.stdout.on('data', (d) => { o += d; }); return { p, out: () => o, done: new Promise((r) => { p.on('close', r); }) }; };
    const idle = bg('rules Cat=Idle', cmd('say'));
    const busy = bg('rules Cat=Busy', `node -e "setInterval(() => console.log('tick'), 300); setTimeout(() => {}, 60000)"`);
    const verb = (...a) => spawnSync(process.execPath, [path.join(S, 'harness', 'engine.mjs'), ...a], { cwd: S, env: envOf(), encoding: 'utf8', windowsHide: true, timeout: 60000 });
    const sdir = path.join(S, '.studio', 'engine', 'unity-samples');
    const idOf = (kind) => { try { for (const f of fs.readdirSync(sdir)) if (f.endsWith('.csv') && fs.readFileSync(path.join(sdir, f), 'utf8').includes(`"kind":"${kind}"`)) return path.basename(f, '.csv'); } catch { /* not yet */ } return null; };
    for (let i = 0; i < 100 && !(idOf('rules Cat=Idle') && idOf('rules Cat=Busy')); i += 1) await nap(100);
    const idleId = idOf('rules Cat=Idle'); const busyId = idOf('rules Cat=Busy');
    // A record the harness did not write: a sleeper started here, named in a made-up samples file.
    const stray = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { windowsHide: true, stdio: 'ignore' }); started.push(stray);
    fs.writeFileSync(path.join(sdir, 'stray.csv'), `# ${JSON.stringify({ v: 1, kind: 'rules X', engine: 'unity', pid: stray.pid, root: stray.pid, at: Date.now(), everyMs: 300, cores: 2, hang: { min: 0.6, cpuPct: 1 } })}\nt,availGb,commitUsedGb,commitLimitGb,cpuPct,treeGb,treeCpuPct,procs,outB\n`);
    const noBy = verb('kill-hung', '--run', idleId || 'x');
    const strayR = verb('kill-hung', '--run', 'stray', '--by', 'overseer-k');
    await nap(4000);
    const early = verb('kill-hung', '--run', idleId || 'x', '--by', 'overseer-k');
    await nap(10000);
    const listed = verb('runs');
    const busyR = verb('kill-hung', '--run', busyId || 'x', '--by', 'overseer-k');
    const workerForce = verb('kill-hung', '--run', busyId || 'x', '--by', 'builder-k', '--force');
    const idleR = verb('kill-hung', '--run', idleId || 'x', '--by', 'overseer-k', '--why', 'stuck shard');
    const t0 = Date.now(); await Promise.race([idle.done, nap(20000)]);
    let res = null; try { res = JSON.parse(idle.out().trim().split('\n').pop()); } catch { res = { raw: idle.out() }; }
    const strayAlive = (() => { try { process.kill(stray.pid, 0); return true; } catch { return false; } })();
    const busyAlive = busy.p.exitCode === null;
    const uses = events('engine.kill_hung');
    const ok = noBy.status === 2 && strayR.status === 3 && /could not be proven|not a run/.test(out(strayR)) && strayAlive
      && early.status === 3 && /not idle enough/.test(out(early))
      && listed.status === 0 && out(listed).includes(idleId) && out(listed).includes(busyId)
      && busyR.status === 3 && /not idle enough/.test(out(busyR)) && workerForce.status === 3 && busyAlive
      && idleR.status === 0 && Date.now() - t0 < 20000 && res?.status === 125 && /overseer-k \(kill-hung\)/.test(res?.hung?.by || '') && res?.hung?.dump && fs.existsSync(res.hung.dump)
      && uses.length >= 5 && uses.some((e) => e.meta.ok && e.meta.by === 'overseer-k' && e.meta.dump);
    return [ok, J({ noBy: out(noBy).slice(-300), strayR: out(strayR).slice(-300), early: out(early).slice(-300), listed: out(listed).slice(-600), busyR: out(busyR).slice(-300), workerForce: out(workerForce).slice(-300), idleR: out(idleR).slice(-300), res, uses: uses.map((e) => e.msg) })];
  });

  // The background runs: their wrappers (named in their own samples files) end their trees when told to stop.
  const sd = path.join(S, '.studio', 'engine', 'unity-samples');
  try { for (const f of fs.readdirSync(sd).filter((x) => x.endsWith('.csv') && x !== 'stray.csv')) { const t = fs.readFileSync(path.join(sd, f), 'utf8'); if (!t.includes('# end ')) { try { process.kill(JSON.parse(t.split('\n')[0].slice(2)).pid, 'SIGTERM'); } catch { /* it ended */ } } } } catch { /* none */ }
  for (const p of started) { try { if (p.exitCode === null) p.kill(); } catch { /* it ended */ } }
  await nap(4000);
  for (const f of fs.readdirSync(S).filter((x) => x.startsWith('.probe-310k-'))) fs.rmSync(path.join(S, f), { force: true });
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
  fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
}
