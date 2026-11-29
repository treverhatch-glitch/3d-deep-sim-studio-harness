/**
 * qa/selftest-310o.mjs — 3.10 (o): one door for every heavy job, with a measured need per kind.
 * studio/game.json machine.kinds names a studio's job kinds; `heavy run --kind <kind>` waits until the job fits (memory,
 * `max` of the kind, disk, the engine train's land run first), records the peak of each run, and `heavy jobs` lists
 * what runs and what waits. Scaffolding: a made-up studio root with a game.json; memory is faked (STUDIO_TEST_FREEMEM_MB);
 * the jobs are small node scripts that allocate and sleep.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { guardCap3000Of, out } from './kit.mjs';

export async function selftest310O({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const R = path.join(tmpRoot, `310o-root-${process.pid}`);
  const heavy = path.join(dir, 'harness', 'heavy.mjs');
  const base = { ...clean, STUDIO_MAIN_ROOT: R, AGENT_EVENTS_FILE: path.join(R, '.studio', 'events-310o.jsonl'), STUDIO_RAM_FLOOR_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_SLOTS: '5', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_CPU_PROBE: 'off', CI: '', NODE_OPTIONS: '' };
  const job = path.join(R, 'job.js');
  const marker = (n) => path.join(R, `ran-${n}`);
  // job.js <ms to run> [marker file] [stop file]: holds about 150 MB (kept referenced) for the time given, or until the
  // stop file appears. A job that must end with its peak recorded is ended by the stop file, not by a signal: on Windows
  // a signal ends the door's own process at once, and a run ended that way records nothing.
  const jobText = 'const fs = require("fs"); const b = Buffer.alloc(150e6, 1); fs.writeFileSync(process.argv[3] || "ignored.txt", String(b.length)); setTimeout(() => b.length, Number(process.argv[2])); if (process.argv[4]) setInterval(() => { if (fs.existsSync(process.argv[4])) process.exit(0); }, 100);';
  const game = (machine, extra = {}) => { fs.mkdirSync(path.join(R, 'studio'), { recursive: true }); fs.writeFileSync(path.join(R, 'studio', 'game.json'), JSON.stringify({ machine: { sampleSec: 0.2, ...machine }, ...extra })); };
  const peaks = path.join(R, '.studio', 'heavy-peaks.json');
  const kids = [];
  const start = (args, env = {}) => {
    const c = spawn(process.execPath, [heavy, ...args], { windowsHide: true, cwd: R, env: { ...base, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    c.stdout.on('data', (d) => { text += d; });
    c.stderr.on('data', (d) => { text += d; });
    const done = new Promise((resolve) => c.on('close', (code) => resolve({ code, text })));
    kids.push(c);
    return { c, done, text: () => text };
  };
  const run = (args, env = {}) => { const r = spawnSync(process.execPath, [heavy, ...args], { windowsHide: true, cwd: R, env: { ...base, ...env }, encoding: 'utf8', timeout: 120000 }); return { code: r.status, text: out(r) }; };
  const jobs = () => { try { return JSON.parse(run(['jobs', '--json']).text); } catch { return []; } };
  const until = async (fn, ms = 30000) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
  const stopAll = async () => { for (const c of kids.splice(0)) { if (c.exitCode === null) { try { c.kill('SIGTERM'); } catch { /* gone */ } await new Promise((r) => { c.once('close', r); setTimeout(r, 8000); }); } } };
  const cmd = (ms, n = 0) => ['--', 'node', `"${job}"`, String(ms), `"${marker(n)}"`];

  try {
    fs.mkdirSync(R, { recursive: true });
    fs.writeFileSync(job, jobText);
    // ---- o1: waits under its need, starts when it fits ----
    game({ kinds: { render: { ramGb: 6 } } });
    const low = run(['run', '--kind', 'render', '--label', 'r-low', '--wait-min', '0.03', ...cmd(200, 1)], { STUDIO_TEST_FREEMEM_MB: '2048' });
    const fit = run(['run', '--kind', 'render', '--label', 'r-fit', ...cmd(200, 2)], { STUDIO_TEST_FREEMEM_MB: '8192' });
    await guard('3.10 (o1) a studio kind with ramGb 6 waits while 2 GB are free (exit 3, nothing started) and runs when 8 GB are free (fails before this fix: the kind was unknown and the door refused it)', () => [
      low.code === 3 && /2 GB/.test(low.text) && /6 GB/.test(low.text) && /need of render/.test(low.text) && !fs.existsSync(marker(1)) && fit.code === 0 && fs.existsSync(marker(2)), `${low.code} ${low.text.slice(-600)} | ${fit.code} ${fit.text.slice(-300)}`]);

    // ---- o2 and o5 and o6: max holds the third job; the jobs list says why; --wait-min ends with exit 3 and the reason ----
    game({ kinds: { cap: { ramGb: 0.1, max: 2 } } });
    const env20 = { STUDIO_TEST_FREEMEM_MB: '20000' };
    const A = start(['run', '--kind', 'cap', '--label', 'cap-a', ...cmd(40000, 3)], env20);
    const B = start(['run', '--kind', 'cap', '--label', 'cap-b', ...cmd(40000, 4)], env20);
    const two = await until(() => jobs().filter((j) => j.state === 'running' && j.kind === 'cap').length === 2);
    const C = start(['run', '--kind', 'cap', '--label', 'cap-c', '--wait-min', '0.15', ...cmd(200, 5)], env20);
    const listed = await until(() => jobs().some((j) => j.state === 'waiting' && /max 2/.test(j.waitsFor || '')));
    const list = jobs();
    const textList = run(['jobs']).text;
    const cr = await C.done;
    await guard('3.10 (o2) with max 2 a third job of the kind is held back and never starts (fails before this fix: no kind, no cap)', () => [
      two && cr.code === 3 && !fs.existsSync(marker(5)) && /2 cap job/.test(cr.text) && /max 2/.test(cr.text), `${two} ${cr.code} ${cr.text.slice(-500)}`]);
    const runs = list.filter((j) => j.state === 'running'); const wait = list.find((j) => j.state === 'waiting');
    await guard('3.10 (o5) `heavy jobs` lists the two running jobs (kind, label, pid, since, need) and the waiting one with what it waits for, as text and as JSON (fails before this fix: no jobs command)', () => [
      listed && runs.length === 2 && runs.every((j) => j.kind === 'cap' && j.pid > 0 && j.since > 0 && j.need?.ramGb === 0.1 && /^cap-[ab]$/.test(j.label)) && wait?.label === 'cap-c' && /max 2/.test(wait.waitsFor) && /waiting cap "cap-c"/.test(textList) && /waits for: .*max 2/.test(textList), JSON.stringify(list).slice(0, 800) + textList.slice(0, 600)]);
    await guard('3.10 (o6) a job that waits past --wait-min ends with exit 3 and says what it waited for and who holds it (fails before this fix: no kind to wait with)', () => [
      cr.code === 3 && /cap-a|cap-b/.test(cr.text) && /did not run|NOT RUN/.test(cr.text), cr.text.slice(-700)]);
    await stopAll();
    await A.done; await B.done;

    // ---- o3: a job that would starve a waiting land run waits ----
    game({ kinds: { render: { ramGb: 4 } } }, { engines: { unity: { target: 'main' } } });
    fs.mkdirSync(path.join(R, '.studio', 'train'), { recursive: true });
    const queueFile = path.join(R, '.studio', 'train', 'unity-queue.json');
    fs.writeFileSync(queueFile, JSON.stringify([{ task: 'T-1', branch: 'lane/T-1' }]));
    const envLand = { STUDIO_UNITY_MIN_FREE_GB: '10' };
    const starve = run(['run', '--kind', 'render', '--label', 'r-starve', '--wait-min', '0.03', ...cmd(200, 6)], { ...envLand, STUDIO_TEST_FREEMEM_MB: '12000' });
    const roomy = run(['run', '--kind', 'render', '--label', 'r-roomy', ...cmd(200, 7)], { ...envLand, STUDIO_TEST_FREEMEM_MB: '20000' });
    fs.rmSync(queueFile, { force: true });
    const free = run(['run', '--kind', 'render', '--label', 'r-free', ...cmd(200, 8)], { ...envLand, STUDIO_TEST_FREEMEM_MB: '12000' });
    await guard('3.10 (o3) with a lane waiting for the engine train (its land run needs 10 GB free), a 4 GB job at 12 GB free waits ("the unity train goes first"); at 20 GB free, or once no lane waits, it runs (fails before this fix: a studio job took any memory)', () => [
      starve.code === 3 && /unity train goes first/.test(starve.text) && !fs.existsSync(marker(6)) && roomy.code === 0 && fs.existsSync(marker(7)) && free.code === 0 && fs.existsSync(marker(8)), `${starve.code} ${starve.text.slice(-500)} | ${roomy.code} | ${free.code}`]);

    // ---- o4: the recorded peak replaces a lower ramGb; a first run is alone of its kind and measured ----
    game({ kinds: { render: { ramGb: 2 }, fresh: {} } });
    fs.mkdirSync(path.dirname(peaks), { recursive: true });
    fs.writeFileSync(peaks, JSON.stringify({ render: [{ gb: 1, at: 1, code: 0 }, { gb: 7.5, at: 2, code: 0 }, { gb: 3, at: 3, code: 0 }] }));
    const peak = run(['run', '--kind', 'render', '--label', 'r-peak', '--wait-min', '0.03', ...cmd(200, 9)], { STUDIO_TEST_FREEMEM_MB: '5000' });
    const f1Stop = path.join(R, 'stop-fresh-1');
    const F1 = start(['run', '--kind', 'fresh', '--label', 'fresh-1', ...cmd(120000, 10), `"${f1Stop}"`], env20);
    const f1Up = await until(() => jobs().some((j) => j.kind === 'fresh' && j.state === 'running'));
    const F2 = start(['run', '--kind', 'fresh', '--label', 'fresh-2', '--wait-min', '0.03', ...cmd(200, 11)], env20);
    const f2 = await F2.done;
    const measuredSoFar = await until(() => { try { return JSON.parse(fs.readFileSync(peaks, 'utf8')).fresh?.length > 0; } catch { return false; } }, 1000);
    fs.writeFileSync(f1Stop, '');
    const f1 = await F1.done;
    await stopAll();
    const kept = await until(() => { try { return JSON.parse(fs.readFileSync(peaks, 'utf8')).fresh?.[0]?.gb > 0.1; } catch { return false; } }, 10000);
    const second = run(['run', '--kind', 'fresh', '--label', 'fresh-3', ...cmd(200, 12)], env20);
    await guard('3.10 (o4) a recorded peak of 7.5 GB replaces ramGb 2 (5 GB free: it waits and says "measured"); a first run of a kind with no need runs alone of its kind, its peak is recorded, and the next run says "measured" (fails before this fix: ramGb was all it knew)', () => [
      peak.code === 3 && /7\.5 GB/.test(peak.text) && /measured/.test(peak.text) && f1Up && f2.code === 3 && /max 1/.test(f2.text) && !measuredSoFar && f1.code === 0 && kept && second.code === 0 && /measured/.test(second.text), `${peak.code} ${peak.text.slice(-400)} | ${f1Up} ${f2.code} ${f2.text.slice(-300)} | ${measuredSoFar} ${f1.code} ${kept} ${second.code} ${second.text.slice(-300)}`]);

    // ---- o7: the harness's own kinds and a studio with no machine.kinds behave as before ----
    fs.rmSync(path.join(R, 'studio'), { recursive: true, force: true });
    const own = run(['run', '--kind', 'heavy', '--label', 'own', '--', 'node', '-e', '"process.exit(5)"'], env20);
    const refused = run(['run', '--kind', 'nonesuch', '--label', 'x', ...cmd(100, 13)], env20);
    const given = run(['run', '--kind', 'nonesuch', '--ram-gb', '0.1', '--label', 'x', ...cmd(100, 14)], env20);
    game({ kinds: { unity: { ramGb: 99 } } });
    const same = run(['run', '--kind', 'unity', '--label', 'u', '--wait-min', '0.03', ...cmd(100, 15)], { STUDIO_TEST_FREEMEM_MB: '4096', STUDIO_UNITY_MIN_FREE_GB: '3' });
    await guard('3.10 (o7) with no machine.kinds a harness kind runs and passes its exit code on (5), an unknown kind with no need still runs as a plain heavy job and is told the list of kinds, with --ram-gb it runs without the notice, and a machine.kinds entry named like a harness kind changes nothing (fails before this fix: the unknown kind was run as "heavy" without a word)', () => [
      own.code === 5 && refused.code === 0 && /Harness kinds: verify, unity/.test(refused.text) && fs.existsSync(marker(13)) && given.code === 0 && !/is not known/.test(given.text) && fs.existsSync(marker(14)) && same.code === 0 && fs.existsSync(marker(15)), `${own.code} | ${refused.code} ${refused.text.slice(-300)} | ${given.code} | ${same.code} ${same.text.slice(-300)}`]);
  } finally {
    await stopAll();
    try { fs.rmSync(R, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* swept later */ }
  }
}
