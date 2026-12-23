#!/usr/bin/env node
/**
 * qa/verify-pr15-warm-cache.mjs — Wave 4 PR-15 (UT-1 Steps 2, 4-7 winners: warm persistent worktree reuse,
 * no shared Library/, -noUpm rejection, Step 5 noise flags omitted, STUDIO_UNITY_ONE_EDITOR off, rollback switches).
 * Run: node qa/verify-pr15-warm-cache.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr15-'));
const results = [];
const rec = (id, ok, detail = '') => results.push({ id, ok: Boolean(ok), detail: ok ? '' : String(detail).slice(0, 1400) });
async function check(id, fn) {
  try { const r = await fn(); rec(id, r?.ok, r?.detail); } catch (e) { rec(id, false, `THREW: ${e?.stack || e}`); }
}
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);

await check('PR15-01 flag builder rejects -noUpm (INV-UT1.2) and never emits Step 5 noise flags', async () => {
  const { buildUnityBatchArgs, assertSafeUnityArgs, DROPPED_STEP5_FLAGS } = await imp('harness/engines/unity/warm-cache.mjs');
  const args = buildUnityBatchArgs({ projectPath: '/proj', platform: 'PlayMode', resultsFile: '/out.xml' });
  let threw = false;
  try { buildUnityBatchArgs({ projectPath: '/proj', extraArgs: ['-noUpm'] }); } catch (e) { threw = e.code === 'EFORBIDDEN_UNITY_FLAG'; }
  let threwDirect = false;
  try { assertSafeUnityArgs(['-batchmode', '-NoUPM']); } catch (e) { threwDirect = e.code === 'EFORBIDDEN_UNITY_FLAG'; }
  const hasNoise = DROPPED_STEP5_FLAGS.some((f) => args.includes(f));
  const hasNoUpm = args.some((a) => /noupm/i.test(a));
  return {
    ok: threw && threwDirect && !hasNoise && !hasNoUpm && args.includes('-batchmode') && args.includes('-runTests'),
    detail: JSON.stringify({ threw, threwDirect, hasNoise, hasNoUpm, args }),
  };
});

const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x.invalid', ...a], { cwd, encoding: 'utf8', windowsHide: true });
/** A studio with an engine repo of two commits and one work copy at the first, with a warm Library/ (ignored by git). */
function studio(name) {
  const root = path.join(TMP, name);
  const repo = path.join(TMP, `${name}-engine`);
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { cwd: repo, target: 'main' } } }));
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'Library/\nLibrary\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'one');
  const dir = path.join(root, '.lanes', 'engine', 'T-5');
  git(repo, 'worktree', 'add', '-q', '--detach', dir, 'main');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'two\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'two');
  fs.mkdirSync(path.join(dir, 'Library'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Library', 'x.bin'), 'warm');
  return { root, repo, dir, tip: git(repo, 'rev-parse', 'main').stdout.trim(), head: () => git(dir, 'rev-parse', 'HEAD').stdout.trim() };
}

await check('PR15-02 no function shares a Library folder between copies; removing a copy never follows a link into the shared cache', async () => {
  const m = await imp('harness/engines/unity/warm-cache.mjs');
  const { reconcileCopies } = await imp('harness/janitor-copies.mjs');
  const s = studio('links');
  const cache = path.join(TMP, 'shared-cache');
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, 'keep.bin'), 'k');
  const stray = path.join(TMP, 'stray');
  git(s.repo, 'worktree', 'add', '-q', '--detach', stray, 'main');
  fs.mkdirSync(path.join(stray, 'Library'));
  fs.symlinkSync(cache, path.join(stray, 'Library', 'PackageCache'), 'junction');
  const r = reconcileCopies({ root: s.root, alive: () => false });
  return {
    ok: !Object.keys(m).some((k) => /link/i.test(k)) && !fs.existsSync(stray) && fs.existsSync(path.join(cache, 'keep.bin')),
    detail: JSON.stringify({ names: Object.keys(m), r }),
  };
});

await check('PR15-05 a warm copy moves to another commit only when it is clean and nobody holds it, and a git failure is said', async () => {
  const { prepareWarmWorktree: prep } = await imp('harness/engines/unity/warm-cache.mjs');
  const s = studio('move');
  const go = (o = {}) => prep({ root: s.root, dir: s.dir, targetRef: s.tip, ...o });
  const first = s.head();
  fs.writeFileSync(path.join(s.dir, 'unsaved.txt'), 'x');
  const dirty = go();
  fs.rmSync(path.join(s.dir, 'unsaved.txt'));
  const locks = path.join(s.root, '.studio', 'locks');
  fs.mkdirSync(locks, { recursive: true });
  fs.writeFileSync(path.join(locks, 'task_T-5.lock'), JSON.stringify({ key: 'task:T-5', owner: 'claude-a' }));
  const claimed = go();
  fs.rmSync(path.join(locks, 'task_T-5.lock'));
  const noRoot = go({ root: null });
  const badRef = go({ targetRef: 'no-such-ref' });
  const still = s.head() === first;
  const ok = go();
  return {
    ok: !dirty.ok && !claimed.ok && /claude-a/.test(claimed.why) && !noRoot.ok && !badRef.ok && still && ok.reused === true && s.head() === s.tip
      && fs.existsSync(path.join(s.dir, 'Library', 'x.bin')) && go().ok,
    detail: JSON.stringify({ dirty, claimed, noRoot, badRef, still, ok }),
  };
});

await check('PR15-06 the lane rules ask the same limits: maxWarmWorktrees 0 lets a landed warm lane go', async () => {
  const { laneFacts, laneRemoval } = await imp('harness/engine-clean.mjs');
  const { markWarmWorktree } = await imp('harness/engines/unity/warm-cache.mjs');
  const s = studio('limits');
  markWarmWorktree(s.dir, { root: s.root });
  const ask = () => laneFacts({ root: s.root, engine: 'unity', task: 'T-5', dir: s.dir, events: [] });
  const on = ask();
  fs.writeFileSync(path.join(s.root, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { cwd: s.repo, target: 'main', trim: { maxWarmWorktrees: 0 } } } }));
  const off = ask();
  return {
    ok: on.warm === true && !on.dirty.length && !laneRemoval({ ...on, landed: true }).safe && off.warm === false && laneRemoval({ ...off, landed: true }).safe,
    detail: JSON.stringify({ on, off }),
  };
});

await check('PR15-03 warm persistent worktree reuses Library/ in place and survives PR-02 post-land / janitor cleanup', async () => {
  const { prepareWarmWorktree, unmarkWarmWorktree, WARM_MARKER } = await imp('harness/engines/unity/warm-cache.mjs');
  const { laneRemoval } = await imp('harness/engine-clean.mjs');
  const wt = path.join(TMP, 'warm-wt');
  fs.mkdirSync(path.join(wt, 'Library', 'ScriptAssemblies'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'Library', 'ScriptAssemblies', 'Game.dll'), 'warm-dll');
  const prep = prepareWarmWorktree({ dir: wt });
  const keepWhileWarm = laneRemoval({ onTarget: true, landed: true, warm: true, target: 'main' });
  const markerExists = fs.existsSync(path.join(wt, WARM_MARKER));
  const unmarked = unmarkWarmWorktree(wt);
  const allowAfterUnmark = laneRemoval({ onTarget: true, landed: true, warm: false, target: 'main' });
  return {
    ok: prep.ok && prep.reused === true && markerExists
      && keepWhileWarm.safe === false && /warm/.test(keepWhileWarm.why)
      && unmarked === true && allowAfterUnmark.safe === true,
    detail: JSON.stringify({ prep, keepWhileWarm, markerExists, unmarked, allowAfterUnmark }),
  };
});

await check('PR15-04 STUDIO_UNITY_ONE_EDITOR stays off by default, unity-mcp disabled, and trim toggles have rollback switches', async () => {
  const { unityTrimConfig } = await imp('harness/engines/unity/warm-cache.mjs');
  const root = path.join(TMP, 'trim-cfg');
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  const def = unityTrimConfig(root);
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({
    engines: { unity: { trim: { warmWorktree: false, enterPlayModeFast: false } } },
  }));
  const off = unityTrimConfig(root);
  const plugins = JSON.parse(fs.readFileSync(path.join(REPO, 'studio', 'plugins.json'), 'utf8')).plugins || [];
  const mcp = plugins.find((p) => p.id === 'unity-mcp');
  const unitySrc = fs.readFileSync(path.join(REPO, 'harness', 'engines', 'unity', 'unity.mjs'), 'utf8');
  const oneEditorOptInOnly = /const oneEditor = isOn\(env\.STUDIO_UNITY_ONE_EDITOR\)/.test(unitySrc);
  return {
    ok: def.warmWorktree === true
      && off.warmWorktree === false && off.enterPlayModeFast === false
      && mcp?.enabled === false && oneEditorOptInOnly,
    detail: JSON.stringify({ def, off, mcpEnabled: mcp?.enabled, oneEditorOptInOnly }),
  };
});

fs.rmSync(TMP, { recursive: true, force: true });
let fail = 0;
for (const r of results) { console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id.replace(' ', ': ')}${r.detail ? ` -> ${r.detail}` : ''}`); if (!r.ok) fail += 1; }
console.log(`\nPR-15 verify summary: ${results.length - fail}/${results.length} PASS`);
process.exit(fail ? 1 : 0);
