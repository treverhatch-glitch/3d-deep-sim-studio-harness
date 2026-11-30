/**
 * qa/selftest-320a.mjs — 3.20 (a): heavy jobs that outlive their shell, the door counts a land run going on, and
 * staged outside deliveries become integration tasks. Scaffolding: a made-up studio root (STUDIO_MAIN_ROOT) with a
 * game.json; memory is faked (STUDIO_TEST_FREEMEM_MB); a land run is a stand-in: a sample file whose process is a small
 * node script; jobs are node scripts that end by themselves or on a stop file (no signal from the test).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { guardCap3000Of, out } from './kit.mjs';

export async function selftest320A({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const clean = {};
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const R = path.join(tmpRoot, `320a-root-${process.pid}`);
  const heavy = path.join(dir, 'harness', 'heavy.mjs');
  const base = { ...clean, STUDIO_MAIN_ROOT: R, AGENT_EVENTS_FILE: path.join(R, '.studio', 'events-320a.jsonl'), STUDIO_RAM_FLOOR_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_SLOTS: '5', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_TEST_FREEMEM_MB: '20000', CI: '', NODE_OPTIONS: '' };
  // job.js <exit code> <marker> [stop file] [child pid file]: writes the marker, prints a line, optionally starts a
  // grandchild (its pid in the file), then ends with the code at once, or once the stop file appears.
  const job = path.join(R, 'job.js');
  const jobText = 'const fs = require("fs"); const cp = require("child_process"); const [code, mark, stop, kid] = process.argv.slice(2); fs.writeFileSync(mark, "ran"); console.log("job says hello"); if (kid && kid !== "-") { const c = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); fs.writeFileSync(kid, String(c.pid)); } if (stop && stop !== "-") setInterval(() => { if (fs.existsSync(stop)) process.exit(Number(code)); }, 100); else process.exit(Number(code));';
  const game = (o) => { fs.mkdirSync(path.join(R, 'studio'), { recursive: true }); fs.writeFileSync(path.join(R, 'studio', 'game.json'), JSON.stringify(o)); };
  const run = (args, env = {}) => { const r = spawnSync(process.execPath, [heavy, ...args], { windowsHide: true, cwd: R, env: { ...base, ...env }, encoding: 'utf8', timeout: 120000 }); return { code: r.status, text: out(r) }; };
  const jobs = () => { try { return JSON.parse(run(['jobs', '--json']).text); } catch { return []; } };
  const until = async (fn, ms = 30000) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (fn()) return true; await new Promise((r) => setTimeout(r, 150)); } return false; };
  const f = (n) => path.join(R, n);
  const q = (p) => `"${p}"`;
  const startJob = (kind, label, args, env = {}) => { const r = run(['start', '--kind', kind, '--label', label, '--', 'node', q(job), ...args], env); return { ...r, id: (r.text.match(/started job (hj-[a-z0-9]+)/) || [])[1] || null }; };
  const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
  const kids = [];
  try {
    fs.mkdirSync(R, { recursive: true });
    fs.writeFileSync(job, jobText);
    game({ machine: { sampleSec: 0.2, kinds: { tool: { ramGb: 0.1, max: 1 } } } });

    // ---- a1/a2: a detached job outlives `start`, keeps its log and exit code; a waiter whose starter is gone gets its turn ----
    const a = startJob('tool', 'first', ['7', q(f('m1')), q(f('stop1'))]);
    const aRunning = await until(() => jobs().some((j) => j.id === a.id && j.state === 'running'));
    const b = startJob('tool', 'second', ['0', q(f('m2')), '-']);
    const bWaits = await until(() => jobs().some((j) => j.id === b.id && j.state === 'waiting' && /max 1/.test(j.waitsFor || '')));
    const listed = run(['jobs']).text;
    fs.writeFileSync(f('stop1'), '');
    const wa = run(['wait', a.id, '--timeout-min', '1']);
    const wb = run(['wait', b.id, '--timeout-min', '1']);
    const logA = (() => { try { return fs.readFileSync(path.join(R, '.studio', 'heavy', 'logs', `${a.id}.log`), 'utf8'); } catch { return ''; } })();
    await guard('3.20 (a1) `heavy start` returns at once with an id; the job runs detached after the starter has exited, its output is in .studio/heavy/logs/<id>.log, and `heavy wait <id>` exits with its code (7) (fails before this fix: no start, no wait by id)', () => [
      a.code === 0 && Boolean(a.id) && aRunning && wa.code === 7 && /job says hello/.test(logA) && fs.existsSync(f('m1')) && /exit 7/.test(wa.text), `${a.code} ${a.text.slice(-300)} | ${aRunning} | ${wa.code} ${wa.text.slice(-300)} | ${logA.slice(-300)}`]);
    await guard('3.20 (a2) a detached job that waits at the door (max 1 of its kind) is listed with its id, log and what it waits for, and gets its turn though the `start` that queued it ended long ago (fails before this fix: a waiter died with its shell)', () => [
      b.code === 0 && bWaits && new RegExp(`waiting tool "second" ${b.id}`).test(listed) && /log \.studio\/heavy\/logs\//.test(listed) && wb.code === 0 && fs.existsSync(f('m2')), `${bWaits} ${listed.slice(0, 600)} | ${wb.code} ${wb.text.slice(-300)}`]);

    // ---- a3: stop ends the tree (the job and its grandchild) ----
    const c = startJob('tool', 'third', ['0', q(f('m3')), q(f('stop3-never')), q(f('kid3'))]);
    const cUp = await until(() => fs.existsSync(f('kid3')) && jobs().some((j) => j.id === c.id && j.state === 'running'));
    const kid = cUp ? fs.readFileSync(f('kid3'), 'utf8').trim() : '0';
    const st = run(['stop', c.id, '--by', 'tester']);
    const kidGone = await until(() => !alive(kid), 15000);
    const wc = run(['wait', c.id, '--timeout-min', '1']);
    const ended = jobs().find((j) => j.id === c.id);
    await guard('3.20 (a3) `heavy stop <id> --by <who>` ends the job and the process it started; the job is listed as ended and `wait` returns (fails before this fix: no stop by id)', () => [
      cUp && st.code === 0 && kidGone && ended?.state === 'ended' && wc.code !== 0 && wc.code !== 124, `${cUp} ${st.code} ${st.text.slice(-400)} | ${kidGone} | ${wc.code} ${wc.text} | ${JSON.stringify(ended)}`]);

    // ---- a4: a land run going on holds a whileLand "wait" job back until it ends; a "run" kind starts beside it ----
    game({ machine: { sampleSec: 0.2, kinds: { big: { ramGb: 4, whileLand: 'wait' }, small: { ramGb: 4, whileLand: 'run' } } }, engines: { unity: { target: 'main' } } });
    fs.mkdirSync(path.join(R, '.studio', 'engine', 'unity-samples'), { recursive: true });
    fs.writeFileSync(path.join(R, '.studio', 'engine-ram.json'), JSON.stringify({ unity: { kinds: { 'land with-rules': [{ id: 'old', at: Date.now() - 86400000, gb: 8, cpu: 50, minutes: 20, when: 'end', code: 0 }] }, seen: ['old'], pairs: {} } }));
    const standIn = spawn(process.execPath, ['-e', `const fs = require("fs"); setInterval(() => { if (fs.existsSync(${JSON.stringify(f('land-done'))})) process.exit(0); }, 100);`], { stdio: 'ignore', windowsHide: true });
    kids.push(standIn);
    const sample = path.join(R, '.studio', 'engine', 'unity-samples', `${Date.now()}-${standIn.pid}-1-land.csv`);
    const t = Date.now();
    fs.writeFileSync(sample, `# ${JSON.stringify({ v: 1, kind: 'land with-rules', engine: 'unity', pid: standIn.pid, at: t - 60000, everyMs: 600000 })}\nt,availGb,commitUsedGb,commitLimitGb,cpuPct,treeGb,treeCpuPct,procs,outB\n${t},12,,,40,2,40,3,\n`);
    const landEnv = { STUDIO_TEST_FREEMEM_MB: '12000', STUDIO_HEAVY_RAM_FLOOR_GB: '3' };
    const small = run(['run', '--kind', 'small', '--label', 'small-one', '--', 'node', q(job), '0', q(f('m5')), '-'], landEnv);
    const d = startJob('big', 'big-one', ['0', q(f('m4')), '-'], landEnv);
    const dWaits = await until(() => jobs().some((j) => j.id === d.id && j.state === 'waiting' && /the unity land run, about \d+ min/.test(j.waitsFor || '')));
    const dText = run(['jobs']).text;
    const notYet = !fs.existsSync(f('m4'));
    fs.writeFileSync(f('land-done'), '');
    fs.appendFileSync(sample, `# end ${JSON.stringify({ code: 0, at: Date.now() })}\n`);
    const wd = run(['wait', d.id, '--timeout-min', '1']);
    await guard('3.20 (a4) while a land run holds 2 GB of its measured 8 GB peak, a 4 GB whileLand "wait" job at 12 GB free (floor 3 GB) waits, `heavy jobs` says "the unity land run, about N min", and it starts once the run ends; a whileLand "run" kind started beside it first (fails before this fix: a running land run was counted as having all its memory)', () => [
      d.code === 0 && dWaits && notYet && /waits for: the unity land run, about \d+ min/.test(dText) && small.code === 0 && fs.existsSync(f('m5')) && wd.code === 0 && fs.existsSync(f('m4')), `${dWaits} ${notYet} ${dText.slice(0, 500)} | ${small.code} ${small.text.slice(-300)} | ${wd.code} ${wd.text}`]);
  } finally {
    for (const k of kids) { if (k.exitCode === null) { try { fs.writeFileSync(f('land-done'), ''); } catch { /* gone */ } await new Promise((r) => { k.once('exit', r); setTimeout(r, 5000); }); } }
    for (const n of ['stop1', 'stop3-never']) { try { fs.writeFileSync(f(n), ''); } catch { /* gone */ } }
    await new Promise((r) => setTimeout(r, 500));
    try { fs.rmSync(R, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* swept later */ }
  }
}
