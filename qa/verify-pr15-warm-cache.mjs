#!/usr/bin/env node
/**
 * qa/verify-pr15-warm-cache.mjs — Wave 4 PR-15 (UT-1 Steps 2, 4-7 winners: warm persistent worktree reuse,
 * Library/ subdir linking, -noUpm rejection, Step 5 noise flags omitted, STUDIO_UNITY_ONE_EDITOR off, rollback switches).
 * Run: node qa/verify-pr15-warm-cache.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  const { buildUnityBatchArgs, assertSafeUnityArgs, DROPPED_STEP5_FLAGS } = await imp('harness/unity-warm-cache.mjs');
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

await check('PR15-02 Library subdir link mode links PackageCache/ShaderCache without copying, rejects bare Library, never deletes source', async () => {
  const { linkUnityLibrarySubdirs, safeRemoveWorktreeLinks } = await imp('harness/unity-warm-cache.mjs');
  const src = path.join(TMP, 'src-proj');
  const dst = path.join(TMP, 'dst-proj');
  fs.mkdirSync(path.join(src, 'Library', 'PackageCache', 'pkg-a'), { recursive: true });
  fs.mkdirSync(path.join(src, 'Library', 'ShaderCache'), { recursive: true });
  fs.writeFileSync(path.join(src, 'Library', 'PackageCache', 'pkg-a', 'package.json'), '{"name":"pkg-a"}');
  fs.writeFileSync(path.join(src, 'Library', 'ShaderCache', 'shader.bin'), 'abc');
  fs.mkdirSync(dst, { recursive: true });

  // Attempt linking bare writable Library root alongside valid subdirs
  const r = linkUnityLibrarySubdirs({
    sourceProject: src, targetProject: dst,
    subdirs: ['Library', 'Library/PackageCache', 'Library/ShaderCache'],
  });
  const pkgLink = path.join(dst, 'Library', 'PackageCache');
  const shdLink = path.join(dst, 'Library', 'ShaderCache');
  const pkgIsLink = fs.lstatSync(pkgLink).isSymbolicLink();
  const shdIsLink = fs.lstatSync(shdLink).isSymbolicLink();

  // Existing non-empty folder must be skipped safely
  const dst2 = path.join(TMP, 'dst-nonempty');
  fs.mkdirSync(path.join(dst2, 'Library', 'ShaderCache'), { recursive: true });
  fs.writeFileSync(path.join(dst2, 'Library', 'ShaderCache', 'local.bin'), 'keep');
  const r2 = linkUnityLibrarySubdirs({ sourceProject: src, targetProject: dst2 });

  // Unlinking target links must NEVER delete files in the shared source
  const unlinked = safeRemoveWorktreeLinks(dst);
  const srcIntact = fs.existsSync(path.join(src, 'Library', 'PackageCache', 'pkg-a', 'package.json'))
    && fs.existsSync(path.join(src, 'Library', 'ShaderCache', 'shader.bin'));
  return {
    ok: r.linked.length === 2 && r.copied.length === 0
      && r.skipped.some((s) => s.path === 'Library')
      && pkgIsLink && shdIsLink
      && r2.skipped.some((s) => s.path === 'Library/ShaderCache' && /non-empty/.test(s.why))
      && unlinked.length === 2 && !fs.existsSync(pkgLink) && srcIntact,
    detail: JSON.stringify({ r, pkgIsLink, shdIsLink, r2, unlinked, srcIntact }),
  };
});

await check('PR15-03 warm persistent worktree reuses Library/ in place and survives PR-02 post-land / janitor cleanup', async () => {
  const { prepareWarmWorktree, unmarkWarmWorktree, WARM_MARKER } = await imp('harness/unity-warm-cache.mjs');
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
  const { unityTrimConfig } = await imp('harness/unity-warm-cache.mjs');
  const root = path.join(TMP, 'trim-cfg');
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  const def = unityTrimConfig(root);
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({
    engines: { unity: { trim: { warmWorktree: false, enterPlayModeFast: false, linkLibrarySubdirs: false } } },
  }));
  const off = unityTrimConfig(root);
  const plugins = JSON.parse(fs.readFileSync(path.join(REPO, 'studio', 'plugins.json'), 'utf8')).plugins || [];
  const mcp = plugins.find((p) => p.id === 'unity-mcp');
  const unitySrc = fs.readFileSync(path.join(REPO, 'harness', 'unity.mjs'), 'utf8');
  const oneEditorOptInOnly = /const oneEditor = isOn\(env\.STUDIO_UNITY_ONE_EDITOR\)/.test(unitySrc);
  return {
    ok: def.warmWorktree === true && def.linkLibrarySubdirs.length === 2 && def.oneEditorDefault === false
      && off.warmWorktree === false && off.enterPlayModeFast === false && off.linkLibrarySubdirs.length === 0
      && mcp?.enabled === false && oneEditorOptInOnly,
    detail: JSON.stringify({ def, off, mcpEnabled: mcp?.enabled, oneEditorOptInOnly }),
  };
});

fs.rmSync(TMP, { recursive: true, force: true });
let fail = 0;
for (const r of results) { console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.id}${r.detail ? ` — ${r.detail}` : ''}`); if (!r.ok) fail += 1; }
console.log(`\nPR-15 verify summary: ${results.length - fail}/${results.length} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
