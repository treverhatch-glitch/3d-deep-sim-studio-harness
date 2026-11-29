/**
 * qa/selftest-310j.mjs — 3.10 (j): a queued lane's idle clean work copy may go (the train reads its commit by sha), the
 * copies have a budget (disk.copiesMaxGb) and a start gate (free disk minus a new copy's estimate stays over the floor), copy
 * sizes are measured once and cached, and disk.sweep removes the owner's known temp leaks. Real git repos in temp folders;
 * scaffolding as qa/selftest-310g.mjs and qa/selftest-295a.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest310J({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s310j-${process.pid}`);
  fs.mkdirSync(path.join(T, 'jtmp'), { recursive: true });
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_TEST_FREEMEM_MB: '64000',
    STUDIO_LANE_LIVE_MIN: '0', STUDIO_JANITOR_TMPDIR: path.join(T, 'jtmp'), STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-310j-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };

  const S = path.join(tmpRoot, `310j-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json', 'studio/delegation.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio', 'engine'), { recursive: true });
  const R = path.join(T, 'engine-repo');
  const GW = path.join(T, 'gate');
  const ctl = path.join(T, 'ctl');
  const setGame = (o = {}, eng = {}) => write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { target: 'port/main', cwd: fwd(R), ...eng } }, ...o }, null, 2)}\n`);
  setGame();
  const OLD = { ...process.env, ...ident, GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z', GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z' };
  const old = (cwd, ...a) => spawnSync('git', a, { cwd, windowsHide: true, env: OLD, encoding: 'utf8' });
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); old(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-310j.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code, env = {}) => {
    const f = path.join(S, `.probe-310j-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...envOf(), ...env }, encoding: 'utf8', timeout: 240000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const cli = (args, env = {}) => spawnSync(process.execPath, ['harness/janitor.mjs', ...args], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 240000 });
  const wt = (t) => path.join(S, '.lanes', 'engine', t);
  const ago = (h) => new Date(Date.now() - h * 3600000);
  const SHORT = (start, step = 30) => `import { pruneWhenShort } from ${u('harness/janitor.mjs')}; import { emitEvent } from ${u('harness/event.mjs')};
let free = ${start}; const emit = (e) => { emitEvent(e); if (e.type === 'disk.pruned') free += ${step}; };
const r = await pruneWhenShort({ root: process.cwd(), freeGb: () => free, emit });
console.log(JSON.stringify({ off: Boolean(r.off), short: r.short, over: r.over, removed: r.removed.map((x) => x.what), kept: r.kept, swept: r.swept }));`;
  const keptWhy = (r, t) => ((r.kept || []).find((k) => k.what === `.lanes/engine/${t}`) || {}).why || '';
  const tips = {};
  const ids = ['B-1', 'B-2', 'B-3', 'B-4', 'T-801', 'T-802', 'T-803', 'T-804', 'T-806', 'T-807'];
  const br = (t) => `unity/${t.toLowerCase()}`;

  try {
    // ---- a made-up engine repo (with the land script's own worktree); each task has a branch and a work copy ----
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'base.txt', 'line\n'); write(R, '.gitignore', '*.bin\n');
    g(R, 'add', '-A'); old(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', GW, 'port/main');
    const copy = (t, hours, { young = false, bigGb = 0 } = {}) => {
      g(R, 'worktree', 'add', '-q', '-b', br(t), wt(t), 'port/main');
      write(wt(t), `work-${t}.txt`, 'work\n');
      g(wt(t), 'add', '-A'); (young ? g : old)(wt(t), 'commit', '-qm', `${t} work`);
      tips[t] = g(wt(t), 'rev-parse', 'HEAD').stdout.trim();
      if (bigGb) { const fd = fs.openSync(path.join(wt(t), 'big.bin'), 'w'); fs.ftruncateSync(fd, bigGb * 1024 ** 3); fs.closeSync(fd); }
      fs.utimesSync(wt(t), ago(hours), ago(hours));
    };
    const board = (open) => write(S, 'studio/NEXT.md', `# Next\n${open.map((t) => `- [ ] **${t}** open\n`).join('')}`);
    const queueOf = (tasks) => write(S, '.studio/train/unity-queue.json', JSON.stringify(tasks.map((t, i) => ({ task: t, agent: `porter-${i}`, branch: br(t), head: tips[t], at: new Date(Date.now() + i).toISOString() }))));
    write(S, '.studio/engine/tasks.json', JSON.stringify(Object.fromEntries(ids.map((t) => [t, { engine: 'unity', track: 'engine:unity', branch: br(t) }]))));

    // ================= j3. over disk.copiesMaxGb the pass prunes until under, and stops =================
    // Four paused copies of 1 GiB each (a git-ignored file): 4 GB over a 2.5 GB budget.
    for (const [t, h] of [['B-1', 90], ['B-2', 80], ['B-3', 70], ['B-4', 60]]) copy(t, h, { bigGb: 1 });
    board(['B-1', 'B-2', 'B-3', 'B-4']);
    setGame({ disk: { copiesMaxGb: 2.5 } });
    const bud = probe(SHORT(500));
    const bud2 = probe(SHORT(500));
    await guard('3.10 (j3) over disk.copiesMaxGb (4 GB held, 2.5 GB allowed) the pass removes the oldest paused copies until under it and stops, says so once, and keeps the branches (fails before this fix: n/a, the budget is new)', () => [
      bud.removed?.join() === '.lanes/engine/B-1,.lanes/engine/B-2' && /under 2.5 GB/.test(keptWhy(bud, 'B-3')) && fs.existsSync(wt('B-3')) && fs.existsSync(wt('B-4'))
        && g(R, 'rev-parse', '--verify', br('B-1')).status === 0 && evs(/^disk\.budget$/).length === 1 && !bud2.removed?.length && evs(/^disk\.pruned$/).length === 2, JSON.stringify({ bud, bud2, n: evs(/^disk\.budget$/).length })]);
    for (const t of ['B-3', 'B-4']) g(R, 'worktree', 'remove', '--force', wt(t));

    // ================= j4. a start that would cross the floor is refused, with the numbers =================
    copy('T-899', 5, { bigGb: 3 });
    const GB = 1024 ** 3;
    const st = fs.statfsSync(S); const freeNow = (Number(st.bavail) * Number(st.bsize)) / GB;
    const gate = (floor) => probe(`import { newCopyRefusal } from ${u('harness/lane-disk.mjs')}; const r = await newCopyRefusal({ root: process.cwd(), task: 'T-899', role: 'engine-porter', env: process.env }); console.log(JSON.stringify(r || {}));`, { STUDIO_MACHINE_SCAN: '', STUDIO_DISK_MIN_FREE_GB: String(floor) });
    const tight = gate(Math.floor(freeNow) - 1); const loose = gate(Math.max(1, Math.floor(freeNow) - 40));
    await guard('3.10 (j4) a new engine copy is refused when free disk minus the size of the newest copy (3 GB) would fall under STUDIO_DISK_MIN_FREE_GB: the message names the estimate, the free disk, the floor and what the janitor could free; with room it starts (fails before this fix: only a disk already under the floor refused)', () => [
      Boolean(tight.why) && /needs about 3 GB \(the newest unity work copy/.test(tight.why) && /GB free on/.test(tight.why) && /under \d+ GB \(STUDIO_DISK_MIN_FREE_GB\)/.test(tight.why) && /the janitor could free/.test(tight.why) && !loose.why && loose.gb >= 2.9, JSON.stringify({ tight, loose, freeNow })]);
    g(R, 'worktree', 'remove', '--force', wt('T-899'));

    // ================= the queued lanes =================
    copy('T-801', 100); copy('T-802', 50); copy('T-803', 50); write(wt('T-803'), 'scratch.txt', 'new\n');
    copy('T-804', 0, { young: true }); copy('T-806', 40); copy('T-807', 20);
    for (const t of ['T-801', 'T-802', 'T-803', 'T-806', 'T-807']) fs.utimesSync(wt(t), ago(t === 'T-801' ? 100 : t === 'T-806' ? 40 : t === 'T-807' ? 20 : 50), ago(t === 'T-801' ? 100 : t === 'T-806' ? 40 : t === 'T-807' ? 20 : 50));
    fs.utimesSync(wt('T-804'), new Date(), new Date());
    board(['T-801', 'T-802', 'T-803', 'T-804', 'T-806', 'T-807']);
    queueOf(['T-801', 'T-802', 'T-803', 'T-804', 'T-806']);
    write(S, '.studio/locks/unity-train.lock', JSON.stringify({ pid: process.pid, lanes: ['T-802'] }));
    const queuedAlive = () => ['T-801', 'T-802', 'T-803', 'T-804', 'T-806', 'T-807'].every((t) => fs.existsSync(wt(t)));

    // ================= j7. a studio with none of the new settings: nothing changes =================
    setGame();
    const none = probe(SHORT(10));
    const noneDry = cli([]);
    await guard('3.10 (j7) with none of the new settings (no pruneUnderGb, copiesMaxGb, dropQueued or sweep) the pass is off, the dry run offers nothing, and every copy stays even with free disk at 10 GB (fails before this fix: n/a, nothing may change)', () => [
      none.off === true && queuedAlive() && !/sweep|queued/.test(out(noneDry)) && noneDry.status === 0, JSON.stringify({ none, dry: out(noneDry).slice(-300) })]);

    // ================= j1 (short disk): paused copies go before queued ones; the queued one is removed, branch and queue kept =================
    setGame({ disk: { pruneUnderGb: 60, idleHours: 1, queuedIdleMin: 30 } });
    const queueBefore = fs.readFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), 'utf8');
    const s1 = probe(SHORT(40, 30));
    const s2 = probe(SHORT(40, 30));
    const msg = (evs(/^disk\.pruned$/).filter((e) => /T-801/.test(e.msg)).pop() || {}).msg || '';
    await guard('3.10 (j1) short disk: the paused copy goes first (even though a queued one is older), then the queued lane\'s idle clean copy; its branch stays at the same commit, its queue entry is unchanged, and the event says the train reads the commit by sha (fails before this fix: a queued lane\'s copy was kept as "queued")', () => [
      s1.removed?.join() === '.lanes/engine/T-807' && s2.removed?.join() === '.lanes/engine/T-801' && !fs.existsSync(wt('T-801')) && g(R, 'rev-parse', br('T-801')).stdout.trim() === tips['T-801']
        && fs.readFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), 'utf8') === queueBefore && /the train reads the commit by sha/.test(msg), JSON.stringify({ s1: s1.removed, s2: s2.removed, msg })]);

    // ================= j2 (kept) and j1 (dropQueued: at once, free disk is fine) =================
    setGame({ disk: { queuedIdleMin: 30 } }, { dropQueued: true });
    const dq = probe(SHORT(500));
    await guard('3.10 (j1b) with engines.<x>.dropQueued the pass removes a queued lane\'s idle clean copy at once, with free disk at 500 GB (fails before this fix: n/a, the road is new)', () => [
      dq.removed?.join() === '.lanes/engine/T-806' && !fs.existsSync(wt('T-806')) && g(R, 'rev-parse', br('T-806')).stdout.trim() === tips['T-806'], JSON.stringify(dq)]);
    await guard('3.10 (j2) kept, each with its reason: a lane on a running train, a copy with an untracked file, a copy younger than disk.queuedIdleMin', () => [
      /train that is running/.test(keptWhy(dq, 'T-802')) && /uncommitted work is never removed/.test(keptWhy(dq, 'T-803')) && /under the idle limit/.test(keptWhy(dq, 'T-804'))
        && ['T-802', 'T-803', 'T-804'].every((t) => fs.existsSync(wt(t))), JSON.stringify(dq.kept)]);

    // ================= the way back (a hand-back leaves the queue) and the train landing a lane whose copy is gone =================
    const tasksBefore = fs.readFileSync(path.join(S, '.studio', 'engine', 'tasks.json'), 'utf8');
    queueOf(['T-802', 'T-803', 'T-804', 'T-806']);
    const back = probe(`import { engineLaunch } from ${u('harness/engine-tracks.mjs')}; const r = engineLaunch({ task: 'T-801', agent: 'a-310j', role: 'engine-porter', root: process.cwd() }); console.log(JSON.stringify({ created: r.created, error: r.error || null }));`);
    const head = fs.existsSync(wt('T-801')) ? g(wt('T-801'), 'rev-parse', 'HEAD').stdout.trim() : '';
    await guard('3.10 (j1c) after a hand-back (the lane left the queue) the next start gives the builder the copy back at the branch tip with its work in it, the task\'s record unchanged (fails before this fix: n/a, the road already worked; this is the proof)', () => [
      !back.error && head === tips['T-801'] && fs.existsSync(path.join(wt('T-801'), 'work-T-801.txt')) && fs.readFileSync(path.join(S, '.studio', 'engine', 'tasks.json'), 'utf8') === tasksBefore, JSON.stringify({ back, head })]);

    fs.rmSync(path.join(S, '.studio', 'locks', 'unity-train.lock'), { force: true });
    queueOf(['T-806']);
    const land = path.join(T, 'land-stub.mjs');
    fs.writeFileSync(land, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ...srcs] = process.argv.slice(2);
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
for (const s of srcs) { const m = git('merge', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s); if (m.status !== 0) { git('merge', '--abort'); process.exit(2); } }
fs.appendFileSync(${JSON.stringify(ctl)} + '-runs.txt', srcs.join(' ') + '\\n'); console.log('landed ' + srcs.join(' '));
`);
    setGame({}, { land: `node "${fwd(land)}" "${fwd(GW)}" {branch}`, gateWorktree: fwd(GW), timeoutMin: 5, batchMax: 1, rules: false });
    const tr = probe(`import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const logs = []; const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: () => {} } });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, dropped: r.dropped, logs: logs.slice(-6) }));`);
    const landed = g(R, 'show', 'port/main:work-T-806.txt').stdout.trim();
    await guard('3.10 (j1d) the train lands a queued lane whose work copy was removed (it reads the commit by sha): its work is on the target and the lane is not dropped (fails before this fix: n/a, the copy was never removed; this is the proof)', () => [
      !fs.existsSync(wt('T-806')) && landed === 'work' && !(tr.dropped || []).length, JSON.stringify(tr)]);

    // ================= j5. the size cache =================
    const L = path.join(T, 'sz');
    write(L, '.lanes/a/one.bin', 'x'.repeat(4096)); write(L, '.lanes/a/d1/d2/d3/seed.txt', 's'); write(L, '.lanes/engine/e1/.git', 'gitdir: nowhere\n'); write(L, '.lanes/engine/e1/f.bin', 'y'.repeat(8192));
    write(L, 'studio/game.json', JSON.stringify({ engines: { unity: { target: 'port/main', cwd: fwd(R) } } }));
    const SZ = (extra = '') => probe(`import { copySizes } from ${u('harness/lane-disk.mjs')}; import { diskUsers } from ${u('harness/engine-clean.mjs')};
const r = copySizes({ root: ${JSON.stringify(L)}${extra} }); console.log(JSON.stringify({ bytes: r.bytes, n: r.n, unmeasured: r.unmeasured }));`);
    const DU = (extra = '') => probe(`import { diskUsers } from ${u('harness/engine-clean.mjs')}; const r = diskUsers({ root: ${JSON.stringify(L)}${extra} }); console.log(JSON.stringify({ line: r.line, items: r.items }));`);
    const none0 = SZ(', capMs: 0');
    const duCut = DU(', capMs: 0');
    const first = SZ();
    write(L, '.lanes/a/d1/d2/d3/deep.bin', 'z'.repeat(100000));
    const reused = SZ();
    write(L, '.lanes/a/two.txt', 't');
    const again = SZ();
    const duFull = DU(', now: Date.now() + 1');
    await guard('3.10 (j5) a copy\'s size is measured once and reused while its newest change time is the same (a file added three folders down is not seen), measured again after a change at its top, and "at least" with the count is said only while copies are unmeasured (fails before this fix: every call walked again, and 15 s cut it short)', () => [
      none0.unmeasured === 2 && none0.bytes === 0 && first.unmeasured === 0 && first.bytes > 12000 && reused.bytes === first.bytes && again.bytes > first.bytes + 99000
        && /at least .*\(1 copies not measured yet\)/.test(duCut.line || '') && !/at least|not measured/.test(duFull.line || '') && fs.existsSync(path.join(L, '.studio', 'lanes', 'copy-sizes.json')), JSON.stringify({ none0, first, reused, again, duCut: duCut.line, duFull: duFull.line })]);

    // ================= j6. the sweeper =================
    const J = path.join(T, 'jtmp'); const work = path.join(T, 'people-work');
    const mk = (d, name, hours, file = 'f.txt') => { const p = path.join(d, name); write(p, file, 'data data'); for (const x of [path.join(p, file), p]) fs.utimesSync(x, ago(hours), ago(hours)); return p; };
    const oldE = mk(J, 'leak-old-1', 10); const youngE = mk(J, 'leak-young-1', 1); const otherE = mk(J, 'other-old', 10); const nowE = mk(work, 'leak-old-2', 10);
    const mixed = mk(J, 'leak-mixed', 10); write(mixed, 'fresh.txt', 'new');
    const outside = path.join(T, 'outside'); fs.mkdirSync(outside, { recursive: true }); write(outside, 'precious.txt', 'keep');
    let linked = false; try { fs.symlinkSync(outside, path.join(J, 'leak-link'), 'dir'); linked = true; } catch { /* no link right on this machine */ }
    setGame({ disk: { sweep: [{ dir: '{temp}', match: 'leak-*', olderThanHours: 6 }, { dir: fwd(work), match: 'leak-*', olderThanHours: 6 }, { dir: '{temp}', match: 'l*', olderThanHours: 6 }] } });
    const dry = cli([]);
    const dryOk = [oldE, youngE, otherE, nowE, mixed].every((p) => fs.existsSync(p));
    await guard('3.10 (j6) the dry run lists the old matching entry with its size, names the refused dir (outside {temp} and .studio) and the too-short match, and removes nothing', () => [
      dry.status === 0 && /would delete .*leak-old-1 \(\d+ KB\)/.test(out(dry)) && !/would delete .*(leak-young-1|other-old|leak-mixed|leak-link|people-work)/.test(out(dry)) && /disk\.sweep refused it: .*not \{temp\}, under \{temp\}/.test(out(dry)) && /at least 3 literal/.test(out(dry)) && dryOk, out(dry).slice(-900)]);
    const sw = probe(SHORT(500));
    await guard('3.10 (j6b) the pass removes the old matching entry under {temp} with one disk.swept event (count and bytes), keeps the young one, the non-matching one, the one with a fresh file inside, the link and what it points to, and the folder outside the allowed places', () => [
      sw.swept === 1 && !fs.existsSync(oldE) && [youngE, otherE, nowE, mixed, path.join(outside, 'precious.txt')].every((p) => fs.existsSync(p)) && (!linked || fs.lstatSync(path.join(J, 'leak-link')).isSymbolicLink())
        && evs(/^disk\.swept$/).length === 1 && evs(/^disk\.swept$/)[0].meta?.count === 1 && evs(/^disk\.swept$/)[0].meta?.bytes > 0, JSON.stringify({ sw, ev: evs(/^disk\.swept$/) })]);
  } finally {
    for (const t of [...ids, 'T-899']) { try { g(R, 'worktree', 'remove', '--force', wt(t)); } catch { /* gone */ } }
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
