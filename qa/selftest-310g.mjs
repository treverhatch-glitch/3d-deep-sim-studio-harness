/**
 * qa/selftest-310g.mjs — 3.10 (g): the disk line measures engine worktrees (it worked them out from tracked files: a third of
 * the real size), and the short-disk prune and `janitor --lanes --yes` may remove the idle, clean work copy of a PAUSED
 * (open) task: HEAD at its branch's tip, nothing uncommitted, nobody on it; the branch stays and a new launch adds the copy
 * back. Real git repos in temp folders; scaffolding as qa/selftest-300c.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest310G({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s310g-${process.pid}`);
  fs.mkdirSync(path.join(T, 'jtmp'), { recursive: true });
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_LANE_LIVE_MIN: '0', STUDIO_JANITOR_TMPDIR: path.join(T, 'jtmp'), STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-310g-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };

  const S = path.join(tmpRoot, `310g-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json', 'studio/delegation.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio', 'engine'), { recursive: true });
  const R = path.join(T, 'engine-repo');
  const setGame = (o = {}) => write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { target: 'port/main', cwd: R.split(path.sep).join('/') } }, ...o }, null, 2)}\n`);
  setGame();
  const OLD = { ...process.env, ...ident, GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z', GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z' };
  const old = (cwd, ...a) => spawnSync('git', a, { cwd, windowsHide: true, env: OLD, encoding: 'utf8' });
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); old(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-310g.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const events = eventsFileOf(evFile);
  const evs = eventTypesOf(events);
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code) => {
    const f = path.join(S, `.probe-310g-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 240000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const cli = (args, env = {}) => spawnSync(process.execPath, ['harness/janitor.mjs', ...args], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 240000 });
  const wt = (t) => path.join(S, '.lanes', 'engine', t);
  const ago = (h) => new Date(Date.now() - h * 3600000);
  const DRY = `import { runJanitor } from ${u('harness/janitor.mjs')}; const r = await runJanitor({ yes: false, lanes: true, by: 't', root: process.cwd() });
console.log(JSON.stringify({ lanes: r.lanes.map((l) => ({ a: l.agent, stale: l.stale, why: l.why, paused: Boolean(l.paused) })), text: r.text }));`;
  const of = (r, a) => (r.lanes || []).find((l) => l.a === a) || {};
  const SHORT = (start, step) => `import { pruneWhenShort } from ${u('harness/janitor.mjs')}; import { emitEvent } from ${u('harness/event.mjs')};
let free = ${start}; const emit = (e) => { emitEvent(e); if (e.type === 'disk.pruned') free += ${step}; };
const r = await pruneWhenShort({ root: process.cwd(), freeGb: () => free, emit });
console.log(JSON.stringify({ off: Boolean(r.off), short: r.short, removed: r.removed.map((x) => x.what), kept: r.kept }));`;
  const keptWhy = (r, t) => ((r.kept || []).find((k) => k.what === `.lanes/engine/${t}`) || {}).why || '';
  const tips = {};

  try {
    // ---- a made-up engine repo; each task has its own branch and a work copy on it ----
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'base.txt', Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
    g(R, 'add', '-A'); old(R, 'commit', '-qm', 'start');
    const ids = ['T-901', 'T-902', 'T-903', 'T-904', 'T-905', 'T-906', 'T-907', 'T-909'];
    const br = (t) => `unity/${t.toLowerCase()}`;
    // A copy on the task's branch with one commit of its own, unused for `hours`.
    const copy = (t, hours, { young = false } = {}) => {
      g(R, 'worktree', 'add', '-q', '-b', br(t), wt(t), 'port/main');
      write(wt(t), `work-${t}.txt`, 'work\n');
      g(wt(t), 'add', '-A'); (young ? g : old)(wt(t), 'commit', '-qm', `${t} work`);
      tips[t] = g(wt(t), 'rev-parse', 'HEAD').stdout.trim();
      fs.utimesSync(wt(t), ago(hours), ago(hours));
    };
    copy('T-901', 100);                         // paused, clean, idle: goes
    copy('T-902', 50); write(wt('T-902'), 'base.txt', 'edited\n');
    copy('T-903', 50); write(wt('T-903'), 'scratch.txt', 'new\n');
    copy('T-904', 50); copy('T-905', 50); copy('T-906', 0, { young: true });
    copy('T-907', 50); g(wt('T-907'), 'checkout', '-q', '--detach');
    for (const t of ['T-902', 'T-903', 'T-904', 'T-905', 'T-907']) fs.utimesSync(wt(t), ago(50), ago(50));
    copy('T-909', 60); g(R, 'merge', '-q', '--ff-only', br('T-909')); // landed: its task is done
    write(S, 'studio/DONE.md', '# Done\n- [x] **T-909** done\n');
    write(S, 'studio/NEXT.md', `# Next\n${ids.filter((t) => t !== 'T-909').map((t) => `- [ ] **${t}** paused\n`).join('')}`);
    const rec = Object.fromEntries(ids.map((t) => [t, { engine: 'unity', track: 'engine:unity', branch: br(t) }]));
    write(S, '.studio/engine/tasks.json', JSON.stringify(rec));
    write(S, '.studio/agents/sess-310g.json', JSON.stringify({ agent: 'sess-310g', task: 'T-904', status: 'running', pid: process.pid }));
    write(S, '.studio/locks/unity-train.lock', JSON.stringify({ pid: process.pid, lanes: ['T-905'] }));
    const alive = () => ids.every((t) => fs.existsSync(wt(t)));

    // ================= g1. the size of an engine worktree is measured =================
    const L = path.join(T, 'sz');
    write(L, 'studio/game.json', JSON.stringify({ engines: { unity: { target: 'port/main', cwd: R.split(path.sep).join('/') } } }));
    write(L, '.lanes/engine/big/.git', 'gitdir: nowhere\n'); write(L, '.lanes/engine/big/small.txt', 'x\n');
    const GIB = 1024 ** 3;
    const fd = fs.openSync(path.join(L, '.lanes', 'engine', 'big', 'Library.bin'), 'w'); fs.ftruncateSync(fd, GIB); fs.closeSync(fd);
    const du = probe(`import { diskUsers } from ${u('harness/engine-clean.mjs')}; const r = diskUsers({ root: ${JSON.stringify(L)} }); console.log(JSON.stringify({ items: r.items, line: r.line }));`);
    const eng = (du.items || []).find((i) => /engine worktrees/.test(i.what)) || {};
    await guard('3.10 (g1) the size of an engine worktree holding one 1 GB file that git does not track is reported within 5% (fails before this fix: the figure came from the tracked files, about 0 GB here)', () => [
      Math.abs(eng.gb - 1) <= 0.05 && eng.atLeast === false && /engine worktrees \(1: 1 full, 0 sparse\) ~1(\.\d)? GB/.test(du.line || ''), JSON.stringify(du)]);

    // ================= g6. off: no pruneUnderGb, or no engine =================
    const offDry = probe(DRY);
    const offShort = probe(SHORT(40, 30));
    setGame({ engines: {}, disk: { pruneUnderGb: 60 } });
    const noEng = probe(SHORT(40, 30));
    const noEngDry = probe(DRY);
    await guard('3.10 (g6) with no disk.pruneUnderGb, or with no engine configured, no paused copy is offered and nothing is removed (fails before this fix: n/a, the rule is new)', () => [
      offShort.off === true && !(offDry.lanes || []).some((l) => l.paused) && !(noEng.removed || []).length && !(noEngDry.lanes || []).some((l) => l.paused) && alive(), JSON.stringify({ offShort, noEng: noEng.removed, dry: noEngDry.lanes })]);

    // ================= g2 (dry run), g5, g3 =================
    setGame({ disk: { pruneUnderGb: 60 } });
    const dry = probe(DRY);
    await guard('3.10 (g2) the dry run offers the paused task\'s idle clean copy, says the branch is kept and that the copy is added back, and names what it would free; it removes nothing and offers none of the others (fails before this fix: it said nothing of paused copies)', () => [
      of(dry, 'engine/T-901').stale === true && of(dry, 'engine/T-901').paused === true && /branch is kept; the copy is added back when the task starts again/.test(of(dry, 'engine/T-901').why)
        && /1 of them paused tasks' work copies, .*would be freed/.test(dry.text || '') && ['T-902', 'T-903', 'T-904', 'T-905', 'T-906', 'T-907'].every((t) => !of(dry, `engine/${t}`).stale) && alive(), JSON.stringify(dry)]);

    // `janitor --lanes --yes` shares the removal function; here: no grant, no removal.
    const noGrant = cli(['--lanes', '--yes', '--by', 'nobody'], { CLAUDECODE: '1' });
    await guard('3.10 (g2c) `janitor --lanes --yes` without the owner\'s grant removes no paused copy', () => [noGrant.status === 1 && ['T-902', 'T-903', 'T-904', 'T-905', 'T-906', 'T-907'].every((t) => fs.existsSync(wt(t))), out(noGrant).slice(-400)]);

    const first = probe(SHORT(40, 30));
    await guard('3.10 (g5) landed copies go first even when a paused copy is older, and pruning stops when free disk is back over the line (the paused copy is kept: "free disk is back over")', () => [
      first.short === true && first.removed?.join() === '.lanes/engine/T-909' && !fs.existsSync(wt('T-909')) && fs.existsSync(wt('T-901')) && /back over 60 GB/.test(keptWhy(first, 'T-901')), JSON.stringify(first)]);
    await guard('3.10 (g3) kept, each with its reason: an uncommitted change, an untracked file, a session on the task, a running train, a copy younger than disk.idleHours, a HEAD that is not its branch\'s tip', () => [
      /uncommitted work is never removed/.test(keptWhy(first, 'T-902')) && /uncommitted work is never removed/.test(keptWhy(first, 'T-903')) && /a session is on its task/.test(keptWhy(first, 'T-904'))
        && /train that is running/.test(keptWhy(first, 'T-905')) && /under the idle limit/.test(keptWhy(first, 'T-906')) && /not the tip of the task's branch/.test(keptWhy(first, 'T-907')), JSON.stringify(first.kept)]);

    const second = probe(SHORT(40, 30));
    const msg = (evs(/^disk\.pruned$/).filter((e) => /T-901/.test(e.msg)).pop() || {}).msg || '';
    await guard('3.10 (g2b) the short-disk prune removes the paused task\'s idle clean copy, keeps its branch at the same commit, and the event says the branch is kept and the copy is added back (fails before this fix: a paused task\'s copy was kept for good)', () => [
      second.removed?.join() === '.lanes/engine/T-901' && !fs.existsSync(wt('T-901')) && g(R, 'rev-parse', br('T-901')).stdout.trim() === tips['T-901'] && /the branch is kept; the copy is added back when the task starts again/.test(msg)
        && ['T-902', 'T-903', 'T-904', 'T-905', 'T-906', 'T-907'].every((t) => fs.existsSync(wt(t))), JSON.stringify({ second, msg })]);

    // ================= g4. the way back =================
    const treeBefore = fs.readFileSync(path.join(S, '.studio', 'engine', 'tasks.json'), 'utf8');
    const back = probe(`import { engineLaunch } from ${u('harness/engine-tracks.mjs')}; const r = engineLaunch({ task: 'T-901', agent: 'a-310g', role: 'engine-porter', root: process.cwd() }); console.log(JSON.stringify({ dir: r.dir, branch: r.branch, created: r.created, error: r.error || null }));`);
    const head = fs.existsSync(wt('T-901')) ? g(wt('T-901'), 'rev-parse', 'HEAD').stdout.trim() : '';
    const onBranch = fs.existsSync(wt('T-901')) ? g(wt('T-901'), 'symbolic-ref', '--short', 'HEAD').stdout.trim() : '';
    await guard('3.10 (g4) launching the task again adds the copy back at the branch tip, on the same branch, with the task\'s record unchanged (fails before this fix: n/a, the road already worked; this is the proof)', () => [
      !back.error && back.created === false && head === tips['T-901'] && onBranch === br('T-901') && fs.existsSync(path.join(wt('T-901'), 'work-T-901.txt')) && fs.readFileSync(path.join(S, '.studio', 'engine', 'tasks.json'), 'utf8') === treeBefore, JSON.stringify({ back, head, onBranch })]);
    // ================= the road with the owner's grant =================
    write(S, 'studio/delegation.json', JSON.stringify({ agent: 'opus-x', actions: ['janitor-lanes'], until: new Date(Date.now() + 6 * 3600000).toISOString(), by: 'owner', at: new Date(Date.now() - 60000).toISOString(), why: 'tidy lanes' }, null, 2));
    g(S, 'add', 'studio/delegation.json'); g(S, 'commit', '-qm', 'owner: delegation', '--no-verify');
    fs.utimesSync(wt('T-901'), ago(5), ago(5));
    const yes = cli(['--lanes', '--yes', '--by', 'opus-x'], { CLAUDECODE: '1' });
    await guard('3.10 (g2d) with the owner\'s janitor-lanes grant, `janitor --lanes --yes --by` removes the paused copy (idle over disk.idleHours, 1 h), keeps the branch, and keeps the copies that fail a test', () => [
      yes.status === 0 && !fs.existsSync(wt('T-901')) && g(R, 'rev-parse', '--verify', br('T-901')).status === 0 && ['T-902', 'T-903', 'T-904', 'T-905', 'T-906', 'T-907'].every((t) => fs.existsSync(wt(t))) && /branch is kept; the copy is added back/.test(out(yes)), out(yes).slice(-900)]);
  } finally {
    for (const t of ['T-901', 'T-902', 'T-903', 'T-904', 'T-905', 'T-906', 'T-907', 'T-909']) { try { g(R, 'worktree', 'remove', '--force', wt(t)); } catch { /* gone */ } }
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
