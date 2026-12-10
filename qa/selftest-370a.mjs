/**
 * qa/selftest-370a.mjs — 3.70 (a): an engine lane's work copy is light by default. It holds every file except the heavy
 * binary ones (art, models, audio), plus the task's own lane folders in full; its measured size is shown and stored.
 * a1 the light copy holds the code, every .meta and a big .cs, not a 2 MB .png or a 1 MB .fbx; under a tenth of full.
 * a2 a task whose lane names the art folder gets its heavy files; another task does not.
 * a3 a commit from a light copy changes only what it touched: the left-out files are in its tree, byte for byte.
 * a4 widening by one file brings that file and nothing else; the brief line names the command.
 * a5 sparse.light false: a full copy; a role in sparse.roles gets exactly the old include list.
 * a6 `npm run engine -- lanes`, `npm run lanes` and the engine.lane event show the size and "light"; the total adds up.
 * a7 the automatic janitor run removes a landed task's copy and keeps one with a commit not on the target.
 * a8 a second copy of the same target tree takes the heavy list from the cache (no second ls-tree walk). Throwaway repos.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

const KB = 1024;

export async function selftest370A({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s370a-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const quiet = { STUDIO_REFILL_WAKE: 'off', STUDIO_WATCHDOG: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_HOOKS_CHECK: 'off', CI: '', NODE_OPTIONS: '' };
  const base = { ...clean, ...ident, ...quiet };

  // ---- a studio copy with its own git and events file ----
  const S = path.join(tmpRoot, `370a-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', '.lanes']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const evFile = path.join(S, '.studio', 'events-370a.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const events = eventsFileOf(evFile);
  const href = (f) => JSON.stringify(pathToFileURL(path.join(S, 'harness', f)).href);
  let pn = 0;
  const probe = (code, extra = {}) => {
    const f = path.join(S, `.probe-370a-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(extra), encoding: 'utf8', timeout: 240000 });
    try { fs.rmSync(f, { force: true }); } catch { /* swept later */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const cli = (args, extra = {}) => spawnSync(process.execPath, args.map((a, i) => (i === 0 ? path.join(S, a) : a)), { windowsHide: true, cwd: S, env: envOf(extra), encoding: 'utf8', timeout: 240000 });

  // ---- a made-up engine repo: code with .meta files, a big .cs, a 2 MB picture and a 1 MB model ----
  const R = path.join(T, 'repo');
  const GW = path.join(T, 'gate');
  fs.mkdirSync(R, { recursive: true });
  g(R, 'init', '-q', '-b', 'port/main');
  g(R, 'config', 'core.autocrlf', 'false');
  write(R, '.gitignore', 'scratch.tmp\n');
  write(R, 'Game.sln', 'sln\n');
  write(R, 'Code/A.cs', 'class A {}\n'); write(R, 'Code/A.cs.meta', 'guid: a\n');
  write(R, 'Code/Big.cs', '// generated table\n'.repeat(Math.ceil((300 * KB) / 19))); write(R, 'Code/Big.cs.meta', 'guid: big\n');
  write(R, 'Art/hero.png', 'P'.repeat(2 * KB * KB)); write(R, 'Art/hero.png.meta', 'guid: hero\n');
  write(R, 'Art/icon.png', 'i'.repeat(KB)); write(R, 'Art/icon.png.meta', 'guid: icon\n');
  write(R, 'Models/hero.fbx', 'F'.repeat(KB * KB)); write(R, 'Models/hero.fbx.meta', 'guid: model\n');
  write(R, 'docs/a.md', 'doc\n');
  g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
  g(R, 'checkout', '-q', '-b', 'dev');
  g(R, 'worktree', 'add', '-q', GW, 'port/main');
  const writeCfg = (extra = {}) => fs.writeFileSync(path.join(S, 'studio', 'game.json'), `${JSON.stringify({ engines: { unity: { land: 'echo {branch}', target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), ...extra } } }, null, 2)}\n`);
  writeCfg();
  const ids = [21, 22, 23, 24, 25, 26, 27, 28, 29];
  const next = fs.readFileSync(path.join(S, 'studio', 'NEXT.md'), 'utf8').replace('## BACKLOG\n', `## BACKLOG\n${ids.map((n) => `- [ ] **T-${n}** [P2] (\`builder\`) — Port part ${n}\n`).join('')}`);
  fs.writeFileSync(path.join(S, 'studio', 'NEXT.md'), next);
  // T-22's lane on the board names the art folder.
  fs.appendFileSync(evFile, `${JSON.stringify({ ts: new Date().toISOString(), type: 'task.added', task: 'T-22', agent: 'prod', msg: 'Queued T-22 [P2] (builder): art', meta: { lane: 'Art', track: 'engine:unity', role: 'builder' } })}\n`);
  g(S, 'init', '-q', '-b', 'main'); g(S, 'config', 'core.autocrlf', 'false'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const laneDir = (t) => path.join(S, '.lanes', 'engine', t);
  const files = (d) => { const o = []; const walk = (q, rel) => { for (const e of fs.readdirSync(q, { withFileTypes: true })) { if (e.name === '.git') continue; const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(q, e.name), r); else o.push(r); } }; walk(d, ''); return o.sort(); };
  const has = (t, f) => fs.existsSync(path.join(laneDir(t), f));
  const launch = (task, role = 'builder') => probe(`import { engineLaunch, setEngineTask } from ${href('engine-tracks.mjs')};
setEngineTask(${JSON.stringify(task)}, { engine: 'unity', branch: ${JSON.stringify(`feat/${task.toLowerCase()}`)} }, { root: process.cwd() });
const r = engineLaunch({ task: ${JSON.stringify(task)}, agent: 'builder-a', role: ${JSON.stringify(role)}, root: process.cwd() });
console.log(JSON.stringify(r));`);

  // ================= a1, a2 =================
  const l21 = launch('T-21');
  const l22 = launch('T-22');
  await guard('3.70 (a1) a light copy (the default for every engine lane) holds the code, every .meta file and a 300 KB .cs, not the 2 MB .png or the 1 MB .fbx; git sees nothing changed there; its measured size is under a tenth of the full copy\'s (fails before this fix: every builder got the whole tree, 8.86 GB a copy at the studio)', () => {
    const f = fs.existsSync(laneDir('T-21')) ? files(laneDir('T-21')) : [];
    const metas = ['Code/A.cs.meta', 'Code/Big.cs.meta', 'Art/hero.png.meta', 'Art/icon.png.meta', 'Models/hero.fbx.meta'];
    const c = l21.copy || {};
    const ok = f.includes('Code/A.cs') && f.includes('Code/Big.cs') && metas.every((m) => f.includes(m)) && f.includes('Art/icon.png') && f.includes('docs/a.md')
      && !f.includes('Art/hero.png') && !f.includes('Models/hero.fbx') && g(laneDir('T-21'), 'status', '--porcelain').stdout.trim() === ''
      && c.light === true && c.bytes > 0 && c.fullBytes > 0 && c.bytes * 10 < c.fullBytes && c.leftOut === 2;
    return [ok, JSON.stringify({ f, l21 })];
  });
  await guard('3.70 (a2) a task whose lane on the board names the art folder gets that folder\'s heavy files in full (and still not the model); a task with another lane does not (fails before this fix: no light copy, so no lane rule)', () => [
    has('T-22', 'Art/hero.png') && fs.readFileSync(path.join(laneDir('T-22'), 'Art/hero.png'), 'utf8').length === 2 * KB * KB && !has('T-22', 'Models/hero.fbx')
      && !has('T-21', 'Art/hero.png') && l22.copy?.light === true, JSON.stringify({ l22, f22: fs.existsSync(laneDir('T-22')) ? files(laneDir('T-22')) : [] })]);

  // ================= a3 =================
  const d21 = laneDir('T-21');
  const commits = [];
  if (fs.existsSync(d21)) {
    write(d21, 'Code/A.cs', 'class A { int x; }\n');
    g(d21, 'add', '-A'); commits.push(g(d21, 'commit', '-qm', 'A: x').status);
    write(d21, 'Code/B.cs', 'class B {}\n');
    g(d21, 'add', '.'); commits.push(g(d21, 'commit', '-qam', 'B').status);
    write(d21, 'Code/A.cs', 'class A { int y; }\n');
    commits.push(g(d21, 'commit', '-qam', 'A: y').status);
  }
  await guard('3.70 (a3) commits made in a light copy with git add -A, git add . and git commit -a change only the files touched: the branch against the target is Code/A.cs and Code/B.cs, and the left-out .png and .fbx are still in each commit\'s tree, the same blobs byte for byte (fails before this fix: the copy was not light)', () => {
    const diff = g(R, 'diff', '--name-only', 'port/main', 'feat/t-21').stdout.trim().split('\n');
    const same = ['Art/hero.png', 'Models/hero.fbx'].every((p) => ['feat/t-21', 'feat/t-21~1', 'feat/t-21~2'].every((c) => g(R, 'rev-parse', `${c}:${p}`).stdout.trim() === g(R, 'rev-parse', `port/main:${p}`).stdout.trim() && g(R, 'rev-parse', `port/main:${p}`).status === 0));
    const count = (r) => g(R, 'ls-tree', '-r', '--name-only', r).stdout.trim().split('\n').length;
    const ok = commits.length === 3 && commits.every((s) => s === 0) && diff.join() === 'Code/A.cs,Code/B.cs' && same && count('feat/t-21') === count('port/main') + 1
      && !has('T-21', 'Art/hero.png') && g(d21, 'status', '--porcelain').stdout.trim() === '';
    return [ok, JSON.stringify({ commits, diff, same })];
  });

  // ================= a4 =================
  const before = fs.existsSync(d21) ? files(d21) : [];
  const add = cli(['harness/engine.mjs', 'lane', 'T-21', '--add', 'Art/hero.png']);
  await guard('3.70 (a4) `npm run engine -- lane <ID> --add <file>` brings that one file into the light copy and nothing else (the model stays out), and the brief line says what was left out and names that command (fails before this fix: only --full, the whole tree)', () => {
    const after = fs.existsSync(d21) ? files(d21) : [];
    const added = after.filter((f) => !before.includes(f));
    return [add.status === 0 && added.join() === 'Art/hero.png' && !after.includes('Models/hero.fbx') && /left out/.test(l21.note || '') && /npm run engine -- lane T-21 --add <file or folder>/.test(l21.note || '')
      && g(d21, 'status', '--porcelain').stdout.trim() === '', JSON.stringify({ add: out(add), added, note: l21.note })];
  });

  // ================= a5 =================
  writeCfg({ sparse: { light: false } });
  const l23 = launch('T-23');
  writeCfg({ sparse: { roles: ['engine-porter'], paths: ['Code'] } });
  const l24 = launch('T-24', 'engine-porter');
  const l25 = launch('T-25');
  writeCfg();
  await guard('3.70 (a5) engines.<x>.sparse.light false gives a full copy (the .png and .fbx are there); a role in sparse.roles gets exactly the old include list (the folders and the top-level files), and another role\'s light copy keeps sparse.paths and leaves the art out (fails before this fix: no light copy to turn off)', () => {
    const f24 = fs.existsSync(laneDir('T-24')) ? files(laneDir('T-24')) : [];
    const old = ['.gitignore', 'Code/A.cs', 'Code/A.cs.meta', 'Code/Big.cs', 'Code/Big.cs.meta', 'Game.sln'];
    return [has('T-23', 'Art/hero.png') && has('T-23', 'Models/hero.fbx') && l23.copy?.light === false && f24.join() === old.join() && /This worktree is sparse: it holds only Code/.test(l24.note || '')
      && has('T-25', 'Code/Big.cs') && !has('T-25', 'Art/hero.png') && l25.copy?.light === true, JSON.stringify({ l23, f24, l24: l24.note, l25: l25.copy })];
  });

  // ================= a6 =================
  const ev = probe(`const ag = await import(${href('agent.mjs')});
(await import(${href('engine-tracks.mjs')})).setEngineTask('T-26', { engine: 'unity', branch: 'feat/t-26' }, { root: process.cwd() });
const r = ag.launchEngineLane({ task: 'T-26', agent: 'builder-b', role: 'builder' });
console.log(JSON.stringify({ dir: r?.dir || null, note: r?.note || null, copy: r?.copy || null }));`);
  const lj = cli(['harness/engine.mjs', 'lanes', '--json']);
  const lt = cli(['harness/engine.mjs', 'lanes']);
  const ln = cli(['harness/lanes.mjs']);
  await guard('3.70 (a6) the engine.lane event carries meta.mb and meta.light; `npm run engine -- lanes` and `npm run lanes` print each copy\'s stored size with "light" or "full" and one total line that adds them up (fails before this fix: sparse/full only, no size, no total)', () => {
    let rows = []; try { rows = JSON.parse(String(lj.stdout || '').trim()); } catch { rows = []; }
    const e = events().filter((x) => x.type === 'engine.lane' && x.task === 'T-26').pop();
    const r21 = rows.find((r) => r.task === 'T-21') || {};
    const r23 = rows.find((r) => r.task === 'T-23') || {};
    const sum = Math.round(rows.reduce((n, r) => n + (r.mb || 0), 0) * 10) / 10;
    const tot = /total: (\d+) engine work cop(?:y|ies), ([\d.]+) MB/.exec(out(lt)) || [];
    const tot2 = /total: (\d+) engine work cop(?:y|ies), ([\d.]+) MB/.exec(out(ln)) || [];
    const ok = typeof e?.meta?.mb === 'number' && e.meta.light === true && r21.size === 'light' && typeof r21.mb === 'number' && r23.size === 'full' && r23.mb > r21.mb
      && /T-21\s+light\s/.test(out(lt)) && /T-23\s+full\s/.test(out(lt)) && Number(tot[1]) === rows.length && Math.abs(Number(tot[2]) - sum) < 0.15
      && /T-21 .*light/.test(out(ln)) && Number(tot2[1]) === rows.length;
    return [ok, JSON.stringify({ rows: rows.map((r) => [r.task, r.size, r.mb]), lt: out(lt).slice(-200), ln: out(ln).slice(-200), e: e?.meta, ev })];
  });

  // ================= a7 =================
  const l27 = launch('T-27'); const l28 = launch('T-28'); const l29 = launch('T-29');
  for (const t of ['T-27', 'T-28', 'T-29']) { write(laneDir(t), `Code/${t}.cs`, `// ${t}\n`); g(laneDir(t), 'add', '-A'); g(laneDir(t), 'commit', '-qm', `${t} work`); }
  for (const t of ['T-27', 'T-28']) g(GW, 'merge', '--no-ff', '-q', '-m', `land ${t}`, `refs/heads/feat/${t.toLowerCase()}`);
  // T-28 landed, then gained a commit the target does not have.
  write(laneDir('T-28'), 'Code/late.cs', '// late\n'); g(laneDir('T-28'), 'add', '-A'); g(laneDir('T-28'), 'commit', '-qm', 'late');
  fs.appendFileSync(evFile, `${JSON.stringify({ ts: new Date().toISOString(), type: 'task.train.unity.landed', agent: 'unity-train', msg: 'landed', meta: { lanes: ['T-27', 'T-28'] } })}\n`);
  const jan = probe(`import { runJanitor } from ${href('janitor.mjs')};
const r = await runJanitor({ yes: true, auto: true, root: process.cwd(), env: { STUDIO_JANITOR_TMPDIR: ${JSON.stringify(path.join(T, 'no-tmp'))} } });
console.log(JSON.stringify({ passes: r.enginePasses }));`);
  await guard('3.70 (a7) the automatic janitor run removes a landed task\'s light copy (the branch stays), and keeps a landed task\'s copy that has a commit not on the target and a copy whose task has not landed (fails before this fix: a copy with a commit after its landing was removed)', () => [
    Boolean(l27.copy && l28.copy && l29.copy) && !fs.existsSync(laneDir('T-27')) && g(R, 'rev-parse', '--verify', '--quiet', 'refs/heads/feat/t-27').status === 0
      && fs.existsSync(laneDir('T-28')) && fs.existsSync(laneDir('T-29')) && (jan.passes?.kept || []).some((k) => k.task === 'T-28' && /not on port\/main/.test(k.why)), JSON.stringify(jan)]);

  // ================= a8 =================
  const twice = probe(`import { addEngineWorktree } from ${href('engine-worktree.mjs')};
import { spawnSync } from 'node:child_process';
let walks = 0;
const run = (cwd, args) => { if (args.includes('ls-tree')) walks += 1; return spawnSync('git', args, { cwd, encoding: 'utf8' }); };
const cfg = { target: 'port/main' };
fs.rmSync(process.cwd() + '/.studio/engine/light', { recursive: true, force: true });
const one = addEngineWorktree({ repo: ${JSON.stringify(R)}, dir: ${JSON.stringify(path.join(T, 'c1'))}, branch: 'feat/c1', base: 'port/main', create: true, light: { cfg, task: 'T-31', root: process.cwd() }, run });
const w1 = walks;
const two = addEngineWorktree({ repo: ${JSON.stringify(R)}, dir: ${JSON.stringify(path.join(T, 'c2'))}, branch: 'feat/c2', base: 'port/main', create: true, light: { cfg, task: 'T-32', root: process.cwd() }, run });
console.log(JSON.stringify({ one, two, w1, w2: walks - w1 }));`.replace('import { spawnSync }', 'import fs from \'node:fs\';\nimport { spawnSync }'));
  await guard('3.70 (a8) a second light copy of the same target tree takes the heavy list from the cache in the studio\'s state folder: one ls-tree walk for the first copy, none for the second (fails before this fix: no light copy, no cache)', () => [
    twice.one?.copy?.light === true && twice.two?.copy?.light === true && twice.w1 === 1 && twice.w2 === 0 && twice.two.copy.cached === true && !fs.existsSync(path.join(T, 'c2', 'Art', 'hero.png')), JSON.stringify(twice)]);

  for (const t of ids) { try { g(R, 'worktree', 'remove', '--force', laneDir(t)); } catch { /* temp */ } }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp */ }
  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp */ }
}
