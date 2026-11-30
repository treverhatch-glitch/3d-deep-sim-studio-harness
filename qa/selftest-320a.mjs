/**
 * qa/selftest-320a.mjs — 3.20 (a): heavy jobs that outlive their shell, the door counts a land run going on, and
 * staged outside deliveries become integration tasks. Scaffolding: a made-up studio root (STUDIO_MAIN_ROOT) with a
 * game.json; memory is faked (STUDIO_TEST_FREEMEM_MB); a land run is a stand-in: a sample file whose process is a small
 * node script; jobs are node scripts that end by themselves or on a stop file (no signal from the test).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileUrlIn as u, gEnvOf, gitArgsOf, guardCap3000Of, nextLine as line, out, readJsonl as events, readText } from './kit.mjs';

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

  // ---- a5-a8: staged deliveries -> one integration task per batch, in order; landing marks them in game; the report ----
  const stagedPart = async () => {
    const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
    const g = gitArgsOf(gEnvOf(ident));
    const T = path.join(tmpRoot, `320a-s-${process.pid}`);
    const S = path.join(T, 'S');
    const ev = path.join(S, '.studio', 'events-320a.jsonl');
    const env = (x = {}) => ({ ...process.env, ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_QUOTA_PROBE: 'off', STUDIO_MODEL_ROUTING: 'off', STUDIO_LANELESS: 'shared', STUDIO_LANE_INFER: 'off', STUDIO_REACHABILITY: 'off', STUDIO_TRAIN_AUTO: 'off', STUDIO_PRODUCER_NAME: 'prod-1', STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-320a-${process.pid}.pem`), AGENT_EVENTS_FILE: ev, npm_lifecycle_event: '', NODE_OPTIONS: '', ...x });
    const task = (args, x = {}) => { const r = spawnSync(process.execPath, ['harness/task.mjs', ...args], { windowsHide: true, cwd: S, encoding: 'utf8', env: env(x), timeout: 180000 }); return { code: r.status, text: out(r) }; };
    const probe = (code) => { const pf = path.join(S, '.probe-320a.mjs'); fs.writeFileSync(pf, code); const r = spawnSync(process.execPath, [pf], { windowsHide: true, cwd: S, encoding: 'utf8', env: env(), timeout: 180000 }); const t = String(r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop(); try { return JSON.parse(t); } catch { return { _err: out(r).slice(-1500) }; } };
    const W = (rel, text) => { const p = path.join(T, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
    const idOf = (r) => (r.text.match(/(?:Queued|Filed) (T-\d+)/) || [])[1] || null;
    const holds = () => JSON.parse(readText(path.join(S, 'studio', 'task-holds.json')) || '{}').tasks || {};
    const gf = path.join(S, 'studio', 'game.json');
    const setKind = (extra = {}) => { let gm = {}; try { gm = JSON.parse(fs.readFileSync(gf, 'utf8')); } catch { gm = {}; } fs.writeFileSync(gf, `${JSON.stringify({ ...gm, outside: { kinds: { model: { stage: true, stageDir: 'Game/Staged', integrate: { title: 'Integrate {n} staged {kind} file(s)', lane: 'Game/Art', after: ['{for}'], ...extra } } } } }, null, 2)}\n`); };
    const deliverApprove = (id, folder, files) => { for (const [n, t] of Object.entries(files)) W(`${folder}/${n}`, t); const d = task(['outside', 'deliver', id, '--from', path.join(T, folder), '--by', 'overseer']); const a = task(['outside', 'approve', id, '--by', 'pat']); return { d, a }; };
    try {
      fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
      for (const x of ['.studio', '.env', 'studio/beta.json', 'studio/task-holds.json', 'studio/policy.json', 'studio/handoffs']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
      fs.mkdirSync(path.dirname(ev), { recursive: true });
      fs.writeFileSync(path.join(S, 'studio', 'NEXT.md'), `# Studio Task Queue (\`studio/NEXT.md\`)\n\n## IN_PROGRESS\n\n## BACKLOG\n${line({ id: 'T-001', title: 'Work T-001' })}\n\n## DONE\n`);
      setKind();
      g(S, ['init', '-q', '-b', 'main']); g(S, ['config', 'core.autocrlf', 'false']); g(S, ['add', '-A']); g(S, ['commit', '-qm', 'studio', '--no-verify']);
      const A = idOf(task(['add', 'Crate family', '--kind', 'outside', '--runner', '3d-tool', '--manifest', 'model', '--for', 'T-001', '--agent', 'prod-1']));
      const B = idOf(task(['add', 'Barrel family', '--kind', 'outside', '--runner', '3d-tool', '--manifest', 'model', '--for', 'T-001', '--agent', 'prod-1']));
      const da = deliverApprove(A, 'del-a', { 'crate.obj': 'v 0 0 0\n', 'crate-lid.obj': 'v 0 1 0\n' });
      const staged = JSON.parse(readText(path.join(S, '.studio', 'outside', `${A}.json`)) || '{}').state;
      const i1 = task(['outside', 'integrate', '--kind', 'model', '--by', 'prod-1']);
      const t1 = idOf(i1);
      const db = deliverApprove(B, 'del-b', { 'barrel.obj': 'v 1 0 0\n' });
      const i2 = task(['outside', 'integrate', '--kind', 'model', '--by', 'prod-1']);
      const t2 = idOf(i2);
      const hand1 = readText(path.join(S, 'studio', 'handoffs', `${t1}.md`));
      const board = readText(path.join(S, 'studio', 'NEXT.md'));
      await guard('3.20 (a5) with outside.kinds.model.stage, an approved delivery is copied into the stageDir and the item is "staged"; `outside integrate --kind model` files ONE task listing the staged files (lane, after {for}), and the next batch waits for the previous one (fails before this fix: staging and per-batch tasks with their order were made by hand)', () => [
        da.a.code === 0 && staged === 'staged' && readText(path.join(S, 'Game', 'Staged', 'crate.obj')) === 'v 0 0 0\n' && i1.code === 0 && t1 && /crate\.obj/.test(hand1) && /crate-lid\.obj/.test(hand1) && !/barrel/.test(hand1)
          && new RegExp(`\\*\\*${t1}\\*\\* .*Integrate 2 staged model file`).test(board) && JSON.stringify(holds()[t1]?.after) === '["T-001"]' && db.a.code === 0 && t2 && JSON.stringify(holds()[t2]?.after) === `["T-001","${t1}"]`,
        JSON.stringify({ A, B, da: da.a.text.slice(-300), staged, i1: i1.text, i2: i2.text, h: holds(), hand1: hand1.slice(0, 400) })]);
      const before = task(['outside', 'report', '--kind', 'model']).text;
      const landed = probe(`const t = await import(${u(S, 'harness/task.mjs')}); t.closeOutsideTask(${JSON.stringify(t1)}, 'landed', 'tester'); const o = await import(${u(S, 'harness/outside.mjs')}); console.log(JSON.stringify({ ledger: o.ledgerLines({ root: process.cwd() }) }));`);
      const after = task(['outside', 'report', '--kind', 'model']).text;
      await guard('3.20 (a6) `outside report` shows staged vs in game, the oldest waiting and each waiting file with the task that integrates it; when that task lands its files count as in game and the owner page\'s outside block shows the two counts (fails before this fix: nobody could see staged-vs-in-game)', () => [
        /model: 3 staged, 0 in game, 3 waiting \(oldest/.test(before) && new RegExp(`crate\\.obj \\(${A}\\), staged .* integrated by ${t1}`).test(before) && /model: 3 staged, 2 in game, 1 waiting/.test(after) && new RegExp(`barrel\\.obj \\(${B}\\).*integrated by ${t2}`).test(after) && !/crate\.obj/.test(after)
          && (landed.ledger || []).some((l) => /model: 1 staged, 2 in game/.test(l)) && events(ev).some((e) => e.type === 'outside.in_game' && e.task === t1),
        JSON.stringify({ before, after, landed })]);
      setKind({ auto: { count: 2 } });
      const C = idOf(task(['add', 'Lamp family', '--kind', 'outside', '--runner', '3d-tool', '--manifest', 'model', '--agent', 'prod-1']));
      const dc = deliverApprove(C, 'del-c', { 'lamp.obj': 'v 2 0 0\n', 'lamp-shade.obj': 'v 2 1 0\n' });
      const t3 = (dc.a.text.match(/filed (T-\d+) on its own/) || [])[1];
      const none = task(['outside', 'integrate', '--kind', 'model', '--by', 'prod-1']);
      await guard('3.20 (a7) integrate.auto { count: 2 }: the approval that stages a second waiting file files the integration task by itself, after the previous open batch; a manual integrate then finds nothing waiting (fails before this fix: no auto filing)', () => [
        dc.a.code === 0 && t3 && JSON.stringify(holds()[t3]?.after) === `["${t2}"]` && none.code === 0 && /nothing staged for model waits/.test(none.text), JSON.stringify({ dc: dc.a.text, h: holds()[t3], none: none.text })]);
      const worker = task(['outside', 'integrate', '--kind', 'model', '--by', 'builder-s1'], { STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-s1' });
      const off = task(['outside', 'integrate', '--kind', 'note', '--by', 'prod-1']);
      await guard('3.20 (a8) a worker session may not file the integration task, and a kind without stage: true says so (exit 1) (fails before this fix: no integrate command)', () => [
        worker.code === 3 && off.code === 1 && /stage is not true/.test(off.text), JSON.stringify({ worker, off })]);
    } finally {
      try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* swept later */ }
    }
  };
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
    await stagedPart();
  } finally {
    for (const k of kids) { if (k.exitCode === null) { try { fs.writeFileSync(f('land-done'), ''); } catch { /* gone */ } await new Promise((r) => { k.once('exit', r); setTimeout(r, 5000); }); } }
    for (const n of ['stop1', 'stop3-never']) { try { fs.writeFileSync(f(n), ''); } catch { /* gone */ } }
    await new Promise((r) => setTimeout(r, 500));
    try { fs.rmSync(R, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* swept later */ }
  }
}
