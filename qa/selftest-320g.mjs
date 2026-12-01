/**
 * qa/selftest-320g.mjs — 3.20 (g): the hang watch looks at each shard of a split by itself. Two stand-in shards run at once
 * under the parallel runner: one prints and works, one is silent and idle. The idle one is ended at the (short) limit
 * while the busy one finishes, runs once more at once (not after its sibling), a second hang is "not judged", engine.hang
 * names the shard, `runs` lists each shard with its own idle minutes and `kill-hung --shard` ends only that shard.
 * Stand-ins end by a stop file or by themselves (no signals); scaffolding as qa/selftest-310k.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest320G({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s320g-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  // Windows: the helpers get a cut-down environment; PowerShell needs Windows' own system variables.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_TEST_FREEMEM_MB: '64000',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-320g-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `320g-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (p) => !/[\\/](\.git|\.lanes|node_modules)$/.test(p) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setGame = (min) => write(S, 'studio/game.json', `${JSON.stringify({ machine: { sampleSec: 0.3 }, engines: { unity: { hang: { min } } } }, null, 2)}\n`);
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-320g.jsonl');
  const envOf = () => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S });
  const lines = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
  const events = (type) => lines(evFile).map((l) => JSON.parse(l)).filter((e) => e.type === type);
  const times = (f) => lines(f).map(Number);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const nap = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const resetState = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); fs.writeFileSync(evFile, ''); };

  // The stand-in: "hang" is silent and idle until its stop file exists; "busy <n> [file]" prints every 0.3 s, n times at
  // most, and ends earlier once [file] holds two lines (the sibling's second start: it waits for the retry itself, not
  // for a time a loaded machine may overrun). Each start (and each busy end) is stamped in <ctl>-starts / <ctl>-end.
  const stub = path.join(T, 'stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs';
const [mode, ctl, n, until] = process.argv.slice(2);
const seen = () => { try { return fs.readFileSync(until, 'utf8').trim().split('\\n').length >= 2; } catch { return false; } };
const stamp = (f) => fs.appendFileSync(ctl + f, Date.now() + '\\n');
const stopped = () => fs.existsSync(ctl + '-stop');
stamp('-starts');
if (mode === 'hang') { const t = setInterval(() => { if (stopped()) clearInterval(t); }, 500); }
if (mode === 'busy') { let i = 0; const t = setInterval(() => { console.log('working ' + i); if (++i > Number(n) || stopped() || (until && seen())) { clearInterval(t); stamp('-end'); console.log('  Passed Game.Tests.Works [1 ms]'); } }, 300); }
`);
  const cmd = (mode, ctl, n = 0, until = '') => `node "${fwd(stub)}" ${mode} "${fwd(ctl)}" ${n}${until ? ` "${fwd(until)}"` : ''}`;
  const A = 'Cat=Idle'; const B = 'Cat=Busy';
  const split = (ctl, busyN, untilRetry = false) => ({ parts: [{ filter: A, command: cmd('hang', `${ctl}-a`) }, { filter: B, command: cmd('busy', `${ctl}-b`, busyN, untilRetry ? `${ctl}-a-starts` : '') }], root: S, engine: 'unity', train: 'g', cwd: T, env: envOf(), timeoutMs: 120000, infra: [], max: 2, gb: 0, floorGb: 0, freeGb: 100, pollMs: 100 });
  const started = [];
  // The parallel runner in the background: { out() (its result line), done }.
  const bg = (job) => {
    const p = spawn(process.execPath, [path.join(S, 'harness', 'rules-parts.mjs')], { cwd: S, env: envOf(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    started.push(p);
    let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; });
    p.stdin.end(JSON.stringify(job));
    return { out: () => { try { return JSON.parse(o.trim().split('\n').pop()); } catch { return { raw: o.slice(-1500) }; } }, done: new Promise((r) => { p.on('close', r); }) };
  };
  const verb = (...a) => spawnSync(process.execPath, [path.join(S, 'harness', 'engine.mjs'), ...a], { cwd: S, env: envOf(), encoding: 'utf8', windowsHide: true, timeout: 60000 });
  // The idle minutes `runs` says for one shard ("rules <filter>" in its line), or null when it is not listed.
  const idleOf = (text, filter) => { const l = text.split('\n').find((x) => x.includes(`rules ${filter}:`)); const m = l && l.match(/idle ([\d.]+) min/); return m ? Number(m[1]) : null; };

  await guard('3.20 (g1) a silent idle shard is ended at the limit and runs once more at once while its busy sibling finishes; a second hang is not judged; engine.hang names the shard (fails before this change: the retry waited for the sibling and engine.hang named no shard)', async () => {
    resetState();
    const ctl = path.join(T, 'g1');
    setGame(0.1);
    // The busy sibling works until the idle shard's retry has started (200 ticks, a minute, at most): were the retry to
    // wait for the sibling, as before this change, the sibling would end first and the check below would fail.
    const run = bg(split(ctl, 200, true));
    // Both shards listed with their own idle minutes while the busy one still works.
    let snap = '';
    for (let i = 0; i < 200 && !((idleOf(snap, A) ?? 0) >= 0.1 && idleOf(snap, B) !== null); i += 1) { snap = out(verb('runs')); await nap(300); }
    await run.done;
    const res = run.out();
    const hangs = events('engine.hang');
    const starts = times(`${ctl}-a-starts`); const bEnd = times(`${ctl}-b-end`)[0];
    const ok = res.results?.[1]?.status === 'pass' && /hung twice/.test(res.results?.[0]?.notJudged || '') && bEnd
      && hangs.length === 2 && hangs.every((e) => e.meta.shard === A) && hangs.map((e) => e.meta.result).join() === 'retried,not-run'
      && starts.length === 2 && starts[1] < bEnd
      && (idleOf(snap, A) ?? 0) >= 0.1 && idleOf(snap, B) !== null && idleOf(snap, B) < idleOf(snap, A);
    return [ok, J({ res, snap, starts, bEnd, hangs: hangs.map((e) => e.meta) })];
  });

  await guard('3.20 (g2) kill-hung --shard ends only the named idle shard, refuses a busy one and an unknown name (fails before this change: no --shard)', async () => {
    resetState();
    const ctl = path.join(T, 'g2');
    setGame(0.15);
    const run = bg(split(ctl, 60));
    let idleR = null; let busyR = null; let nameR = null;
    for (let i = 0; i < 100; i += 1) {
      idleR = verb('kill-hung', '--shard', A, '--by', 'overseer-g', '--why', 'stuck shard');
      if (idleR.status === 0) break;
      await nap(500);
    }
    busyR = verb('kill-hung', '--shard', B, '--by', 'overseer-g');
    nameR = verb('kill-hung', '--shard', 'Cat=None', '--by', 'overseer-g');
    fs.writeFileSync(`${ctl}-a-stop`, 'stop');
    await run.done;
    const res = run.out();
    const hangs = events('engine.hang');
    const ok = idleR?.status === 0 && busyR.status === 3 && /not idle enough/.test(out(busyR)) && nameR.status === 3 && /no running shard/.test(out(nameR))
      && hangs[0]?.meta.shard === A && /overseer-g \(kill-hung\)/.test(hangs[0]?.meta.by || '') && res.results?.[1]?.status === 'pass' && res.results?.[0]?.status === 'pass';
    return [ok, J({ idleR: out(idleR || {}).slice(-300), busyR: out(busyR).slice(-300), nameR: out(nameR).slice(-300), res, hangs: hangs.map((e) => e.meta) })];
  });

  for (const c of ['g1-a', 'g1-b', 'g2-a', 'g2-b']) try { fs.writeFileSync(path.join(T, `${c}-stop`), 'stop'); } catch { /* gone */ }
  await Promise.all(started.map((p) => (p.exitCode === null ? new Promise((r) => { p.on('close', r); setTimeout(r, 15000); }) : null)));
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
  fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
}
