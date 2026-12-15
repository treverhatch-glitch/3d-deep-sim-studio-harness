/**
 * qa/selftest-c3-lane.mjs — the engine lane check: an aider-driven builder on an engine-track task works in the
 * engine lane worktree (not the main checkout), its lane paths are given with the repo's own casing, and its
 * hand-in says --train. Pure functions only; every repository is made under tmpRoot.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

export async function selftestC3Lane({ dir, report, tmpRoot }) {
  const load = async (rel) => {
    try { return await import(pathToFileURL(path.join(dir, rel)).href); } catch (e) { return { __error: e.message }; }
  };
  const lp = await load(path.join('harness', 'lane-paths.mjs'));
  const et = await load(path.join('harness', 'engine-tracks.mjs'));
  const bad = (m) => (m && m.__error ? `import failed: ${m.__error}` : '');

  // 1. exactCasePath: segments take the casing on disk; missing segments keep the casing given.
  const root = path.join(tmpRoot, 'c3-lane-root');
  fs.mkdirSync(path.join(root, 'Assets', 'Art'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Assets', 'Art', 'Ship.txt'), 'x\n');
  const exactCasePath = lp.exactCasePath;
  const got = (rel) => (typeof exactCasePath === 'function' ? exactCasePath(root, rel) : `(no function: ${bad(lp)})`);
  report('C3 lane: exactCasePath maps assets/art/ship.txt to the casing on disk',
    got('assets/art/ship.txt') === 'Assets/Art/Ship.txt', `got ${got('assets/art/ship.txt')}; ${bad(lp)}`);
  report('C3 lane: exactCasePath keeps the given casing of segments that do not exist yet',
    got('assets/art/new/file.txt') === 'Assets/Art/new/file.txt', `got ${got('assets/art/new/file.txt')}`);
  report('C3 lane: exactCasePath leaves an exact path unchanged',
    got('Assets/Art/Ship.txt') === 'Assets/Art/Ship.txt', `got ${got('Assets/Art/Ship.txt')}`);
  report('C3 lane: exactCasePath returns a path with .. segments unchanged (refused)',
    got('assets/../assets/art/ship.txt') === 'assets/../assets/art/ship.txt', `got ${got('assets/../assets/art/ship.txt')}`);
  // Two entries that differ only by case: the exact match wins. A file system that folds case holds one entry
  // (the first made), and both spellings map to it.
  fs.mkdirSync(path.join(root, 'Clash'), { recursive: true });
  fs.mkdirSync(path.join(root, 'clash'), { recursive: true });
  report('C3 lane: exactCasePath prefers the exact match when two entries differ only by case',
    got('Clash/a.txt') === 'Clash/a.txt' && got('clash/a.txt') === (fs.readdirSync(root).includes('clash') ? 'clash/a.txt' : 'Clash/a.txt'),
    `got ${got('clash/a.txt')} / ${got('Clash/a.txt')}`);

  // 2. exactCasePaths maps a list and keeps its order.
  const list = typeof lp.exactCasePaths === 'function' ? lp.exactCasePaths(root, ['assets/art/ship.txt', 'assets/x.txt', 'Assets/Art/Ship.txt']) : null;
  report('C3 lane: exactCasePaths maps a list and keeps its order',
    Array.isArray(list) && JSON.stringify(list) === JSON.stringify(['Assets/Art/Ship.txt', 'Assets/x.txt', 'Assets/Art/Ship.txt']), `got ${JSON.stringify(list)}; ${bad(lp)}`);

  // 3. sessionDirFor: the working directory of a session. aider on an engine track: the engine lane; everything else as before.
  const sessionDirFor = lp.sessionDirFor;
  const L = path.join(tmpRoot, 'lane-engine');
  const C = path.join(tmpRoot, 'copy-agent');
  const M = path.join(tmpRoot, 'main');
  const sd = (o) => (typeof sessionDirFor === 'function' ? sessionDirFor({ mainRoot: M, ...o }) : `(no function: ${bad(lp)})`);
  report('C3 lane: an aider session on an engine track starts in the engine lane worktree',
    sd({ aider: true, track: 'engine:unity', laneDir: L, copyDir: C }) === L, `got ${sd({ aider: true, track: 'engine:unity', laneDir: L, copyDir: C })}`);
  report('C3 lane: an aider session with no track keeps its copy (or the main checkout) as before',
    sd({ aider: true, track: null, laneDir: L, copyDir: C }) === C && sd({ aider: true, track: null, laneDir: null, copyDir: null }) === M,
    `got ${sd({ aider: true, track: null, laneDir: L, copyDir: C })}`);
  report('C3 lane: a Claude session on an engine track is unchanged (copy, or the main checkout)',
    sd({ aider: false, track: 'engine:unity', laneDir: L, copyDir: C }) === C && sd({ aider: false, track: 'engine:unity', laneDir: L, copyDir: null }) === M,
    `got ${sd({ aider: false, track: 'engine:unity', laneDir: L, copyDir: C })}`);

  // 4. The hand-in an aider-driven engine-track session is given says --train (the same wording as the Claude note).
  const hand = typeof et.engineHandIn === 'function' ? et.engineHandIn('EX-1', 'claude-a') : `(no function: ${bad(et)})`;
  report('C3 lane: the hand-in for an aider-driven engine-track session says --train',
    /npm run task -- done EX-1 --agent claude-a --train/.test(hand), `got ${hand}`);

  // 5. finishAiderTask: git runs for real in temp repositories; the harness's task command is recorded, not run.
  const ap = await load(path.join('harness', 'aider-protocol.mjs'));
  const fin = ap.finishAiderTask;
  const GENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const git = (cwd, args) => spawnSync('git', args, { cwd, env: GENV, encoding: 'utf8', windowsHide: true });
  const mkRepo = (d) => { fs.mkdirSync(d, { recursive: true }); git(d, ['init', '-q', '-b', 'main']); fs.writeFileSync(path.join(d, 'a.txt'), 'one\n'); git(d, ['add', '-A']); git(d, ['commit', '-q', '-m', 'init']); return d; };
  const fakeRun = (calls) => (cmd, args, opts) => {
    if (cmd === 'git') return spawnSync(cmd, args, { ...opts, env: GENV, windowsHide: true });
    calls.push(args);
    return { status: 0, stdout: '', stderr: '' };
  };
  const hasTrain = (calls) => calls.some((a) => a.includes('--train'));
  const lastSubject = (d) => git(d, ['log', '-1', '--format=%s']).stdout.trim();
  const commits = (d) => git(d, ['rev-list', '--count', 'HEAD']).stdout.trim();
  const base = { agent: 'claude-x', task: 'EX-2', title: 'edit', tool: 'nim', model: 'm', env: GENV, exitCode: 0, queued: () => true };

  // (a) an edit in the engine worktree: committed there, handed in with --train; the copy gets no commit.
  const engA = mkRepo(path.join(tmpRoot, 'c3-finish-engine-a'));
  const copyA = mkRepo(path.join(tmpRoot, 'c3-finish-copy-a'));
  fs.writeFileSync(path.join(engA, 'a.txt'), 'two\n');
  const callsA = [];
  const ra = typeof fin === 'function' ? fin({ ...base, cwd: copyA, engineDir: engA, run: fakeRun(callsA), pause: () => {} }) : { result: 'error', line: bad(ap) };
  report('C3 lane finish: an engine-track edit is committed in the engine worktree and handed in with --train',
    !ra.cause && ra.committed && lastSubject(engA).startsWith('EX-2:') && hasTrain(callsA) && commits(copyA) === '1',
    `result ${ra.result} cause ${ra.cause} line ${ra.line} engine log ${lastSubject(engA)} copy commits ${commits(copyA)} calls ${JSON.stringify(callsA)}`);

  // (b) no edit in the engine worktree: no-change, the note names the engine lane, no hand-in.
  const engB = mkRepo(path.join(tmpRoot, 'c3-finish-engine-b'));
  const copyB = mkRepo(path.join(tmpRoot, 'c3-finish-copy-b'));
  const callsB = [];
  const pausedB = [];
  const rb = typeof fin === 'function' ? fin({ ...base, cwd: copyB, engineDir: engB, run: fakeRun(callsB), pause: (t, a, n, o) => pausedB.push({ n, o }) }) : { result: 'error' };
  report('C3 lane finish: no edit in the engine worktree is a no-change hand-back, with no hand-in',
    rb.result === 'handed' && rb.cause === 'no-change' && callsB.length === 0 && pausedB.length === 1 && pausedB[0].o?.cause === 'no-change' && pausedB[0].n.includes(`the engine lane ${engB} has no change`),
    `result ${rb.result} cause ${rb.cause} calls ${JSON.stringify(callsB)} note ${pausedB[0]?.n}`);

  // (c) the copy path (no engine worktree): commits in the copy and hands in without --train.
  const copyC = mkRepo(path.join(tmpRoot, 'c3-finish-copy-c'));
  fs.writeFileSync(path.join(copyC, 'a.txt'), 'two\n');
  const callsC = [];
  const rc = typeof fin === 'function' ? fin({ ...base, cwd: copyC, run: fakeRun(callsC), pause: () => {} }) : { result: 'error' };
  report('C3 lane finish: without an engine worktree the edit is committed in the copy and handed in without --train',
    !rc.cause && rc.committed && lastSubject(copyC).startsWith('EX-2:') && callsC.some((a) => a.includes('done')) && !hasTrain(callsC),
    `result ${rc.result} cause ${rc.cause} copy log ${lastSubject(copyC)} calls ${JSON.stringify(callsC)}`);
}
