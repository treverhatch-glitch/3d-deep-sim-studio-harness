/**
 * qa/selftest-300c.mjs — 3.00 (c): the janitor knows engine work that landed. A lane copy of a done engine task is freed when
 * its engine branch is on the engine's target (not only when it is on main); a done task's engine worktree with a small
 * leftover edit is saved as a patch and then offered, on the roads that exist (janitor --lanes --yes --by, the short-disk
 * prune); the status line counts the lane copies and the engine worktrees. Real git repos in temp folders.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest300C({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s300c-${process.pid}`);
  fs.mkdirSync(path.join(T, 'jtmp'), { recursive: true });
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_LANE_LIVE_MIN: '0', STUDIO_JANITOR_TMPDIR: path.join(T, 'jtmp'), STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-300c-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };

  const S = path.join(tmpRoot, `300c-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json', 'studio/delegation.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio', 'engine'), { recursive: true });
  const R = path.join(T, 'engine-repo');
  const setGame = (o = {}) => write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { target: 'port/main', cwd: R.split(path.sep).join('/') } }, ...o }, null, 2)}\n`);
  setGame();
  const OLD = { ...process.env, ...ident, GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z', GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z' };
  const old = (cwd, ...a) => spawnSync('git', a, { cwd, windowsHide: true, env: OLD, encoding: 'utf8' });
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); old(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-300c.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code, env = {}) => {
    const f = path.join(S, `.probe-300c-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...envOf(), ...env }, encoding: 'utf8', timeout: 240000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const cli = (args, env = {}) => spawnSync(process.execPath, ['harness/janitor.mjs', ...args], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 240000 });
  const lane = (a) => path.join(S, '.lanes', a);
  const wt = (t) => path.join(S, '.lanes', 'engine', t);
  const ago = (h) => new Date(Date.now() - h * 3600000);
  const DRY = `import { runJanitor } from ${u('harness/janitor.mjs')}; const r = await runJanitor({ yes: false, lanes: true, by: 't', root: process.cwd() });
console.log(JSON.stringify({ lanes: r.lanes.map((l) => ({ a: l.agent, stale: l.stale, why: l.why, patch: l.patch || null })), text: r.text }));`;
  const of = (r, a) => (r.lanes || []).find((l) => l.a === a) || {};
  const SHORT = (start, step) => `import { pruneWhenShort } from ${u('harness/janitor.mjs')}; import { emitEvent } from ${u('harness/event.mjs')};
let free = ${start}; const emit = (e) => { emitEvent(e); if (e.type === 'disk.pruned') free += ${step}; };
const r = await pruneWhenShort({ root: process.cwd(), freeGb: () => free, emit });
console.log(JSON.stringify({ short: r.short, removed: r.removed.map((x) => x.what), why: r.removed.map((x) => x.why), kept: r.kept }));`;

  try {
    // ---- a made-up engine repo: port/main, a branch merged into it, a branch that is not ----
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'base.txt', Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
    g(R, 'add', '-A'); old(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'feat/land'); write(R, 'land.txt', 'landed\n'); g(R, 'add', '-A'); old(R, 'commit', '-qm', 'feat/land work');
    g(R, 'checkout', '-q', 'port/main'); g(R, 'merge', '-q', '--ff-only', 'feat/land');
    g(R, 'checkout', '-q', '-b', 'feat/open'); write(R, 'open.txt', 'not landed\n'); g(R, 'add', '-A'); old(R, 'commit', '-qm', 'feat/open work');
    g(R, 'checkout', '-q', 'port/main');
    write(S, 'studio/DONE.md', `# Done\n${['T-801', 'T-802', 'T-804', 'T-810', 'T-811', 'T-812', 'T-814', 'T-815'].map((t) => `- [x] **${t}** done\n`).join('')}`);
    write(S, 'studio/NEXT.md', '# Next\n- [ ] **T-803** open\n- [ ] **T-813** open\n');
    write(S, '.studio/engine/tasks.json', JSON.stringify({
      'T-801': { engine: 'unity', track: 'engine:unity', branch: 'feat/land' }, 'T-802': { engine: 'unity', track: 'engine:unity', branch: 'feat/open' },
      'T-803': { engine: 'unity', track: 'engine:unity', branch: 'feat/land' } }));
    // Lane copies in the studio repo: each has one commit of its own (so "commits not on main"), dated long ago.
    const copy = (a, task) => {
      probe(`import { createLaneCopy } from ${u('harness/worktree.mjs')}; createLaneCopy(${JSON.stringify(a)}, { task: null }); console.log('{}');`);
      write(lane(a), `work-${a}.txt`, 'x\n'); g(lane(a), 'add', '-A'); old(lane(a), 'commit', '-qm', 'lane work', '--no-verify');
      fs.utimesSync(lane(a), ago(20), ago(20));
      write(S, `.studio/agents/${a}.json`, JSON.stringify({ agent: a, role: 'builder', task, status: 'done' }));
    };
    copy('eng-a', 'T-801'); copy('eng-b', 'T-802'); copy('eng-c', 'T-803'); copy('eng-d', 'T-804');

    // ================= 1. a lane copy is landed where its task lands =================
    const p1 = probe(DRY);
    await guard('3.00 (c1) a done engine task whose engine branch is on the engine target has its lane copy proposed, with "landed on port/main (engine unity)" (fails before this fix: "1 commit(s) not on main", so the copy was never freed)', () => [
      of(p1, 'eng-a').stale === true && /landed on port\/main \(engine unity\)/.test(of(p1, 'eng-a').why), JSON.stringify(of(p1, 'eng-a'))]);
    await guard('3.00 (c2) a copy whose engine branch is not on the target, whose task is not done, or with no engine record is kept as before ("commit(s) not on main")', () => [
      ['eng-b', 'eng-c', 'eng-d'].every((a) => of(p1, a).stale === false && /1 commit\(s\) not on main/.test(of(p1, a).why)), JSON.stringify({ b: of(p1, 'eng-b'), c: of(p1, 'eng-c'), d: of(p1, 'eng-d') })]);

    // ================= 2. engine worktrees with a leftover edit =================
    const eng = (task, { lines = 1, hours = 30, fileHours = hours, extra = null } = {}) => {
      g(R, 'worktree', 'add', '-q', '--detach', wt(task), 'port/main');
      const f = path.join(wt(task), 'base.txt');
      write(wt(task), 'base.txt', Array.from({ length: 40 }, (_, i) => (i < lines ? `edited ${i + 1}` : `line ${i + 1}`)).join('\n') + '\n');
      if (extra) write(wt(task), extra.name, extra.text);
      fs.utimesSync(f, ago(fileHours), ago(fileHours));
      if (extra) fs.utimesSync(path.join(wt(task), extra.name), ago(fileHours), ago(fileHours));
      fs.utimesSync(wt(task), ago(hours), ago(hours));
    };
    eng('T-810', { hours: 30, extra: { name: 'note.txt', text: 'a small new file\n' } }); // small, idle, done: saved and offered
    eng('T-811', { lines: 30 });                  // too large
    eng('T-812', { fileHours: 0 });               // edited just now
    eng('T-813');                                 // its task is not done
    eng('T-814');                                 // as T-810 (the patch cannot be written at first)
    eng('T-815', { hours: 60 });                  // for the short-disk prune
    const patches = path.join(S, '.studio', 'lane-leftovers');
    const patchFiles = () => { try { return fs.readdirSync(patches); } catch { return []; } };
    const pe = probe(DRY);
    await guard('3.00 (c3) a dry run offers the done, landed worktrees saying it "would save its N-line change as a patch, then remove it", and writes no patch and no patch folder (fails before this fix: the dry run wrote the patch files)', () => [
      ['T-810', 'T-814', 'T-815'].every((t) => of(pe, `engine/${t}`).stale === true && /would save its \d+-line change as a patch, then remove it/.test(of(pe, `engine/${t}`).why)) && !fs.existsSync(patches) && fs.existsSync(wt('T-810')), JSON.stringify(pe.lanes?.filter((l) => /engine/.test(l.a)))]);

    const p2 = pe;
    const pf = patchFiles();
    await guard('3.00 (c5) a large leftover (30 lines edited) and a recent one (edited just now) are kept and named, with no patch written for them; a task that is not done is never listed (fails before this fix: they were kept as "uncommitted changes" with no reason that said what to do)', () => [
      of(p2, 'engine/T-811').stale === false && /too large to save/.test(of(p2, 'engine/T-811').why) && of(p2, 'engine/T-812').stale === false && /0 h old \(under disk\.leftoverHours, 24 h\)/.test(of(p2, 'engine/T-812').why)
        && !pf.some((n) => /T-811|T-812|T-813/.test(n)) && !(p2.lanes || []).some((l) => l.a === 'engine/T-813'), JSON.stringify({ lanes: p2.lanes?.filter((l) => /engine/.test(l.a)), pf })]);

    // ================= 3. the roads: a dry run, no grant, the idle prune, the short-disk prune, the grant =================
    const all = () => ['T-810', 'T-811', 'T-812', 'T-813', 'T-814', 'T-815'].every((t) => fs.existsSync(wt(t))) && ['eng-a', 'eng-b', 'eng-c', 'eng-d'].every((a) => fs.existsSync(lane(a)));
    const dry = cli(['--lanes']);
    const noGrant = cli(['--lanes', '--yes', '--by', 'nobody'], { CLAUDECODE: '1' });
    const idle = cli(['--yes', '--auto']);
    await guard('3.00 (c6) nothing is removed by a dry run, by --yes with no grant (refused, exit 1), or by the automatic --yes --auto run (its idle prune does not take the new "landed on the target" cases: they ride only --lanes --yes --by and the short-disk prune)', () => [
      dry.status === 0 && noGrant.status === 1 && /Refused|Say who|worker|permission|delegat/i.test(out(noGrant)) && idle.status === 0 && all() && !evs(/^lanes\.pruned$/).length, `${out(dry).slice(-600)}\n--\n${out(noGrant).slice(-600)}\n--\n${out(idle).slice(-300)}`]);

    setGame({ disk: { pruneUnderGb: 60 } });
    // The patch folder is a file: nothing can be written, so the road that removes keeps every worktree and says why.
    write(S, '.studio/lane-leftovers', 'in the way');
    const blocked = probe(SHORT(40, 30));
    await guard('3.00 (c3b) when the patch cannot be written the short-disk prune removes no engine worktree and keeps them with the reason (fails before this fix: the dry run was where the patch was written)', () => [
      !(blocked.removed || []).some((x) => /engine\//.test(x)) && ['T-810', 'T-814', 'T-815'].every((t) => fs.existsSync(wt(t))) && (blocked.kept || []).some((k) => k.what === '.lanes/engine/T-815' && /could not be saved as a patch/.test(k.why)), JSON.stringify({ removed: blocked.removed, kept: (blocked.kept || []).map((k) => k.what), have: ['T-810', 'T-814', 'T-815'].map((t) => fs.existsSync(wt(t))) })]);
    fs.rmSync(patches, { force: true });
    const sh = probe(SHORT(40, 30));
    await guard('3.00 (c7) the short-disk prune removes the oldest offered worktree (its patch saved first), stops once free disk is over the line, and keeps the large, the recent and the not-done ones (fails before this fix: a worktree with any edit was never a candidate)', () => [
      sh.short === true && sh.removed?.join() === '.lanes/engine/T-815' && !fs.existsSync(wt('T-815')) && patchFiles().some((n) => n.startsWith('T-815')) && /lane-leftovers\/T-815/.test((sh.why || [''])[0])
        && ['T-810', 'T-811', 'T-812', 'T-813'].every((t) => fs.existsSync(wt(t))) && (sh.kept || []).some((k) => k.what === '.lanes/engine/T-811' && /too large/.test(k.why)), JSON.stringify(sh)]);
    setGame();

    const deleg = (actions) => {
      write(S, 'studio/delegation.json', JSON.stringify({ agent: 'opus-x', actions, until: new Date(Date.now() + 6 * 3600000).toISOString(), by: 'owner', at: new Date(Date.now() - 60000).toISOString(), why: 'tidy lanes' }, null, 2));
      g(S, 'add', 'studio/delegation.json'); g(S, 'commit', '-qm', 'owner: delegation', '--no-verify');
    };
    deleg(['janitor-lanes']);
    const yes = cli(['--lanes', '--yes', '--by', 'opus-x'], { CLAUDECODE: '1' });
    const branchKept = g(R, 'rev-parse', '--verify', 'feat/land').status === 0;
    await guard('3.00 (c8) with the owner\'s janitor-lanes grant, --lanes --yes --by removes the landed engine lane copy and the worktrees with a saved patch (T-810, T-814), keeps the patches and the branch, and keeps every large, recent, not-done and unlanded one (fails before this fix: neither was ever offered)', () => [
      yes.status === 0 && !fs.existsSync(lane('eng-a')) && !fs.existsSync(wt('T-810')) && !fs.existsSync(wt('T-814')) && patchFiles().some((n) => n.startsWith('T-810')) && patchFiles().some((n) => n.startsWith('T-814')) && branchKept
        && ['eng-b', 'eng-c', 'eng-d'].every((a) => fs.existsSync(lane(a))) && ['T-811', 'T-812', 'T-813'].every((t) => fs.existsSync(wt(t))), out(yes).slice(-900)]);
    const pt = patchFiles().find((n) => n.startsWith('T-810'));
    const patchText = pt ? fs.readFileSync(path.join(patches, pt), 'utf8') : '';
    await guard('3.00 (c4) the removing road saved the 1-line edit and the new file in .studio/lane-leftovers/T-810-<date>.patch, non-empty, before it removed the worktree, and the list names the patch (fails before this fix: the dry run wrote it)', () => [
      /^T-810-\d{4}-\d\d-\d\d\.patch$/.test(pt || '') && /edited 1/.test(patchText) && /a small new file/.test(patchText) && /note\.txt/.test(patchText) && /lane-leftovers\/T-810/.test(out(yes)), JSON.stringify({ pt, patchText: patchText.slice(0, 300) })]);
    let cache = {}; try { cache = JSON.parse(fs.readFileSync(path.join(S, '.studio', 'lanes', 'disk.json'), 'utf8')); } catch { /* none */ }
    await guard('3.00 (c9) the janitor\'s own run writes the full size (lane copies and engine worktrees, not cut) to the cache (fails before this fix: the cache held what the last 2 s walk saw, lane copies only)', () => [
      cache.sizedAtLeast === false && cache.sizedBytes > 0 && cache.sizedEngineBytes > 0 && Boolean(cache.fullAt), JSON.stringify(cache)]);

    // ================= 4. the size line =================
    const L = path.join(T, 'sz');
    write(L, '.lanes/a/one.bin', 'x'.repeat(2048)); write(L, '.lanes/engine/e1/big.bin', 'y'.repeat(8192));
    for (let i = 0; i < 3000; i++) write(L, `.lanes/a/many/f${i}.txt`, 'z'.repeat(1024));
    const t0 = Date.now() - 3 * 3600000;
    const SZ = (now, extra = '') => probe(`import { laneCopiesSize } from ${u('harness/lane-disk.mjs')}; import { machineLine } from ${u('harness/machine.mjs')};
const r = laneCopiesSize({ root: ${JSON.stringify(L)}, now: ${now}${extra} });
console.log(JSON.stringify({ ...r, line: machineLine({ ram: {}, cpu: {}, gpus: [], disk: { freeGb: 50, lanes: r }, power: {} }) }));`);
    const full = SZ(t0);
    const cutNow = SZ(Date.now(), ', maxAgeMs: 0, capMs: -1');
    await guard('3.00 (c10) the size counts the lane copies and the engine worktrees, both in the status line (fails before this fix: only the lane copies, "lane copies 41.9 GB" for 133 GB)', () => [
      full.bytes > 3000000 && full.engineBytes >= 8192 && full.atLeast === false && /lane copies [\d.]+ (KB|MB), engine worktrees [\d.]+ KB, measured 3 h ago/.test(full.line), JSON.stringify({ t: full.text, line: full.line })]);
    await guard('3.00 (c11) a walk cut short by its time cap says "at least" for both figures, and shows the last complete figure with its age (fails before this fix: a partial number replaced the full one with no hint)', () => [
      cutNow.atLeast === true && /^at least .*engine worktrees at least/.test(cutNow.text) && /last full measure .*engine worktrees .*3 h ago/.test(cutNow.text) && /lane copies at least .*3 h ago/.test(cutNow.line), JSON.stringify({ t: cutNow.text, line: cutNow.line })]);
  } finally {
    for (const t of ['T-810', 'T-811', 'T-812', 'T-813', 'T-814', 'T-815']) { try { g(R, 'worktree', 'remove', '--force', wt(t)); } catch { /* gone */ } }
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
