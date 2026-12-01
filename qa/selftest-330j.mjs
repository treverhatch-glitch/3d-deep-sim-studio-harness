/**
 * qa/selftest-330j.mjs — 3.30 (j): `task start` of an engine task makes its engine worktree (a task filed for a red target
 * included); the disk-low warning on `task start` ends the command with exit 0; under the disk floor the default janitor
 * run removes the engine lane copies that are provably safe, oldest first, and keeps one with unsaved work.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, pinnedMachine, writeIn as write } from './kit.mjs';

export async function selftest330J({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s330j-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_LANE_LIVE_MIN: '0', STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-330j-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `330j-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json', 'studio/delegation.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio', 'engine'), { recursive: true });
  const R = path.join(T, 'engine-repo');
  write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { target: 'port/main', cwd: R.split(path.sep).join('/') } }, disk: { pruneUnderGb: 60 } }, null, 2)}\n`);
  const OLD = { ...process.env, ...ident, GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z', GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z' };
  const old = (cwd, ...a) => spawnSync('git', a, { cwd, windowsHide: true, env: OLD, encoding: 'utf8' });
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); old(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-330j.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlOf(S);
  let pn = 0;
  const probe = (code, extra = {}) => {
    const f = path.join(S, `.probe-330j-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(extra), encoding: 'utf8', timeout: 240000 });
    try { fs.rmSync(f, { force: true }); } catch { /* swept */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const task = (args, extra = {}) => spawnSync(process.execPath, ['harness/task.mjs', ...args], { windowsHide: true, cwd: S, env: envOf({ STUDIO_LOCK_OWNER: 'j-outside', ...extra }), encoding: 'utf8', timeout: 240000 });
  const wt = (t) => path.join(S, '.lanes', 'engine', t);
  const ago = (h) => new Date(Date.now() - h * 3600000);
  const head = (cwd, ref = 'HEAD') => g(cwd, 'rev-parse', ref).stdout.trim();

  try {
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'base.txt', 'line\n');
    g(R, 'add', '-A'); old(R, 'commit', '-qm', 'start');
    fs.appendFileSync(path.join(R, '.git', 'info', 'exclude'), '*.bin\n');

    // ================= j1. a started target-red fix task has its engine worktree on the target's tip =================
    const filed = probe(`import { targetRedTask } from ${u('harness/engine-target-red.mjs')}; const r = targetRedTask(process.cwd(), { engine: 'unity', target: 'port/main', source: 'blame', tests: ['Game.Tests.Seam.Answers'], train: 't1' }); console.log(JSON.stringify(r || {}));`);
    const id = filed.task;
    const s1 = id ? task(['start', id, '--agent', 'j-outside']) : { status: -1, stdout: '', stderr: JSON.stringify(filed) };
    const dir1 = id ? wt(id) : path.join(S, 'none');
    await guard('3.30 (j1) a fix task the harness filed for a red target, started with `task start`, has its engine worktree on the target\'s tip (fails before: the worktree was made only when a session was launched, so there was none)', () => [
      Boolean(id) && s1.status === 0 && fs.existsSync(path.join(dir1, '.git')) && head(dir1) === head(R, 'port/main') && g(dir1, 'symbolic-ref', '--short', 'HEAD').stdout.trim() === `unity/${id.toLowerCase()}`,
      JSON.stringify({ filed, status: s1.status, folder: fs.existsSync(dir1), out: out(s1).slice(-600) })]);

    // ================= j2. the disk-low warning on `task start` does not end the command =================
    const copy = (t, hours, { done = false, dirty = false, big = false } = {}) => {
      g(R, 'worktree', 'add', '-q', '-b', `unity/${t.toLowerCase()}`, wt(t), 'port/main');
      write(wt(t), `work-${t}.txt`, 'work\n');
      g(wt(t), 'add', '-A'); old(wt(t), 'commit', '-qm', `${t} work`);
      if (done) g(R, 'merge', '-q', '--ff-only', `unity/${t.toLowerCase()}`);
      if (big) { const fd = fs.openSync(path.join(wt(t), 'big.bin'), 'w'); fs.ftruncateSync(fd, 1024 ** 3); fs.closeSync(fd); }
      if (dirty) write(wt(t), 'unsaved.txt', 'not committed\n');
      fs.utimesSync(wt(t), ago(hours), ago(hours));
    };
    copy('T-901', 50);
    write(S, 'studio/NEXT.md', `# Next\n- [ ] **T-901** paused\n`);
    const added = JSON.parse(task(['add', 'plain task', '--role', 'builder', '--lane', 'all', '--agent', 'j-outside']).stdout.replace(/^[^{]*/, '') || '{}');
    const s2 = task(['start', added.id, '--agent', 'j-outside'], { STUDIO_MACHINE_SCAN: 'on', STUDIO_DISK_MIN_FREE_GB: '999999999' });
    await guard('3.30 (j2) `task start` with the disk under its floor prints the warning and exits 0 (fails before: exit 13, "unsettled top-level await": the janitor\'s size estimate imported the launcher, which waits on task.mjs)', () => [
      s2.status === 0 && /Warning: disk low/.test(out(s2)), JSON.stringify({ status: s2.status, signal: s2.signal, out: out(s2).slice(-500) })]);
    const lanes = () => fs.readdirSync(path.join(S, '.lanes', 'engine')).filter((n) => fs.existsSync(path.join(S, '.lanes', 'engine', n, '.git')));
    for (const t of lanes()) { g(R, 'worktree', 'remove', '--force', wt(t)); }
    g(R, 'worktree', 'prune');

    // ================= j3/j4. the default janitor run under the floor =================
    // T-911 (oldest), T-912, T-913: done, clean, idle. T-914: done with an uncommitted file. T-915: open task, unlanded work.
    copy('T-911', 90, { done: true, big: true }); copy('T-912', 80, { done: true }); copy('T-913', 70, { done: true });
    copy('T-914', 95, { done: true, dirty: true }); copy('T-915', 85);
    write(S, 'studio/DONE.md', '# Done\n- [x] **T-911** a\n- [x] **T-912** b\n- [x] **T-913** c\n- [x] **T-914** d\n');
    write(S, 'studio/NEXT.md', '# Next\n- [ ] **T-915** open\n');
    const rec = Object.fromEntries(['T-911', 'T-912', 'T-913', 'T-914', 'T-915'].map((t) => [t, { engine: 'unity', track: 'engine:unity', branch: `unity/${t.toLowerCase()}` }]));
    write(S, '.studio/engine/tasks.json', JSON.stringify(rec));
    const RUN = (yes, extra = '', statfsGb = null) => `import { runJanitor } from ${u('harness/janitor.mjs')};
const statfs = ${statfsGb === null ? 'undefined' : `() => ({ bavail: ${statfsGb} * 1024, bsize: 1024 ** 2, blocks: 1000 * 1024 })`};
const r = await runJanitor({ yes: ${yes}, by: 't', root: process.cwd(), ${statfsGb === null ? '' : 'statfs, '}${extra} });
console.log(JSON.stringify({ text: r.text }));`;
    const up = (t) => fs.existsSync(wt(t));
    const over = probe(RUN(true), { STUDIO_DISK_MIN_FREE_GB: '0.001' });
    const aboveKept = ['T-911', 'T-912', 'T-913', 'T-914', 'T-915'].every(up) && evs(/^engine\.lane\.removed$/).length === 0;
    const dry = probe(RUN(false), { STUDIO_DISK_MIN_FREE_GB: '999999999' });
    const dryKept = ['T-911', 'T-912', 'T-913'].every(up);
    const low = probe(RUN(true), { STUDIO_DISK_MIN_FREE_GB: '999999999' });
    const removedEv = evs(/^engine\.lane\.removed$/);
    await guard('3.30 (j3) under the disk floor the default janitor run removes the clean idle engine copies of done tasks (a dry run only says so), keeps one with an uncommitted file and one with unlanded work, each with its reason, and above the floor changes nothing (fails before: the default run proposed none)', () => [
      aboveKept && dryKept && /T-911/.test(dry.text || '') && !['T-911', 'T-912', 'T-913'].some(up) && up('T-914') && up('T-915') && removedEv.length === 3
        && /T-914[^\n]*uncommitted/.test(low.text || '') && /T-915[^\n]*not on port\/main/.test(low.text || ''),
      JSON.stringify({ aboveKept, dryKept, left: fs.readdirSync(path.join(S, '.lanes', 'engine')), removed: removedEv.length, dry: String(dry.text || dry._raw).slice(0, 500), low: String(low.text || low._raw).slice(0, 900), over: String(over.text || over._raw).slice(0, 300) })]);

    // Oldest first, and only as many as bring the disk back over the floor plus the margin (0.5 GB here: the 1 GiB copy alone does).
    for (const t of ['T-921', 'T-922']) copy(t, t === 'T-921' ? 99 : 98, { done: true, big: t === 'T-921' });
    write(S, 'studio/DONE.md', `${fs.readFileSync(path.join(S, 'studio/DONE.md'), 'utf8')}- [x] **T-921** e\n- [x] **T-922** f\n`);
    write(S, '.studio/engine/tasks.json', JSON.stringify({ ...rec, ...Object.fromEntries(['T-921', 'T-922'].map((t) => [t, { engine: 'unity', track: 'engine:unity', branch: `unity/${t.toLowerCase()}` }])) }));
    const some = probe(RUN(true, 'marginGb: 0.5', 99.9), { STUDIO_DISK_MIN_FREE_GB: '100' });
    await guard('3.30 (j3b) the floor pass removes the oldest copy first and stops once the freed space brings the disk back over the floor plus the margin (the newer copy stays, with that said)', () => [
      !up('T-921') && up('T-922') && /T-922[^\n]*back over/.test(some.text || ''), JSON.stringify({ left: fs.readdirSync(path.join(S, '.lanes', 'engine')), text: String(some.text || some._raw).slice(0, 700) })]);

    // An open task's copy whose branch is pushed goes too; one whose branch is not pushed stays (T-915 above).
    const B = path.join(T, 'remote.git'); g(T, 'init', '-q', '--bare', B); g(R, 'remote', 'add', 'origin', B);
    copy('T-916', 97); g(R, 'push', '-q', 'origin', 'unity/t-916');
    write(S, 'studio/NEXT.md', '# Next\n- [ ] **T-915** open\n- [ ] **T-916** open, pushed\n');
    write(S, '.studio/engine/tasks.json', JSON.stringify({ ...rec, 'T-916': { engine: 'unity', track: 'engine:unity', branch: 'unity/t-916' } }));
    const pushed = probe(RUN(true), { STUDIO_DISK_MIN_FREE_GB: '999999999' });
    await guard('3.30 (j3c) under the floor an open task\'s clean copy whose branch is pushed goes, and the one whose branch is not pushed stays', () => [
      !up('T-916') && up('T-915') && /T-916[^\n]*pushed/.test(pushed.text || ''), JSON.stringify({ text: String(pushed.text || pushed._raw).slice(0, 600) })]);

    // ================= j4. the refusal of unsaved work is as strict as before =================
    copy('T-931', 90, { done: true }); fs.writeFileSync(path.join(wt('T-931'), 'work-T-931.txt'), 'edited after the commit\n'); fs.utimesSync(wt('T-931'), ago(90), ago(90));
    copy('T-932', 90, { done: true }); write(wt('T-932'), 'new-untracked.txt', 'x\n'); fs.utimesSync(wt('T-932'), ago(90), ago(90));
    write(S, 'studio/DONE.md', `${fs.readFileSync(path.join(S, 'studio/DONE.md'), 'utf8')}- [x] **T-931** g\n- [x] **T-932** h\n`);
    const strict = probe(`import { laneRemoval } from ${u('harness/engine-clean.mjs')}; console.log(JSON.stringify({ a: laneRemoval({ dirty: [' M a.txt'], status: 'done', onTarget: true }), b: laneRemoval({ dirty: ['?? b.txt'], status: 'dropped' }), c: laneRemoval({ merging: true, status: 'done' }) }));`);
    probe(RUN(true), { STUDIO_DISK_MIN_FREE_GB: '999999999' });
    await guard('3.30 (j4) a copy with an edited tracked file or an untracked file is never removed under the floor, and laneRemoval still refuses unsaved work and a merge in progress', () => [
      up('T-931') && up('T-932') && fs.readFileSync(path.join(wt('T-931'), 'work-T-931.txt'), 'utf8').startsWith('edited') && !strict.a?.safe && !strict.b?.safe && !strict.c?.safe && /uncommitted work is never removed/.test(strict.a?.why || ''),
      JSON.stringify(strict)]);
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* swept */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* swept */ }
  }
}
