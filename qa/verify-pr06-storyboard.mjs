#!/usr/bin/env node
/**
 * qa/verify-pr06-storyboard.mjs — Wave 4 PR-06 (NGS-3 storyboards & style lock) regression suite.
 * Uses only the offline deterministic mock adapter (zero paid or network calls).
 * INV-3.1 lookRubricId resolves to existing style-lock files before art/visual tasks start;
 * INV-3.2 every storyboard frame records provider, model, promptHash, seed, outputHash, approvalStatus.
 * Run: node qa/verify-pr06-storyboard.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr06-'));
const results = [];
const rec = (id, ok, detail = '') => results.push({ id, ok: Boolean(ok), detail: ok ? '' : String(detail).slice(0, 1400) });
async function check(id, fn) {
  try { const r = await fn(); rec(id, r?.ok, r?.detail); } catch (e) { rec(id, false, `THREW: ${e?.stack || e}`); }
}
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);

const baseDeps = {
  autostartOn: () => true, readWinddown: () => null, budgetStatus: () => [],
  exhaustedUntil: () => null, spendBreaker: () => ({ action: 'normal', deny: false }),
  queuedRefusal: () => null, launchGuard: () => ({ ok: true }), diskGuard: () => ({ ok: true }),
  bibleGuard: () => ({ ok: true }),
};

await check('PR06-01 art/visual/scene/renderer task start fails closed before style lock', async () => {
  const { startGate } = await imp('harness/start-gate.mjs');
  const root = path.join(TMP, 'prelock');
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({ visual: { lookRubricId: null } }));
  const artDenied = startGate({
    role: 'builder', tool: 'claude', root, task: { id: 'T-10', tags: ['art'] },
    env: { STUDIO_MACHINE_SCAN: 'off' }, deps: baseDeps,
  });
  const sceneDenied = startGate({
    role: 'builder', tool: 'claude', root, task: { id: 'T-11', tags: ['scene'] },
    env: { STUDIO_MACHINE_SCAN: 'off' }, deps: baseDeps,
  });
  const rendererDenied = startGate({
    role: 'builder', tool: 'claude', root, task: { id: 'T-12', part: 'renderer' },
    env: { STUDIO_MACHINE_SCAN: 'off' }, deps: baseDeps,
  });
  const simAllowed = startGate({
    role: 'builder', tool: 'claude', root, task: { id: 'T-13', tags: ['sim'] },
    env: { STUDIO_MACHINE_SCAN: 'off' }, deps: baseDeps,
  });
  return {
    ok: artDenied.allow === false && artDenied.reasons.some((r) => /style_lock_missing/.test(r))
      && sceneDenied.allow === false && rendererDenied.allow === false && simAllowed.allow === true,
    detail: JSON.stringify({ artDenied, sceneDenied, rendererDenied, simAllowed }),
  };
});

await check('PR06-02 mock image-gen adapter generates deterministic 5-shot pack with full provenance', async () => {
  const { storyboardGenerate, STORYBOARD_SHOTS } = await imp('harness/storyboard.mjs');
  const { DEFAULT_MODEL } = await imp('harness/image-gen-adapter.mjs');
  const rootA = path.join(TMP, 'det-a');
  const rootB = path.join(TMP, 'det-b');
  const rA = await storyboardGenerate({ root: rootA, round: 'round-1', provider: 'mock', seed: 42 });
  const rB = await storyboardGenerate({ root: rootB, round: 'round-1', provider: 'mock', seed: 42 });
  const fA = rA.manifest.frames;
  const fB = rB.manifest.frames;
  const fieldsOk = fA.every((f) => f.provider === 'mock' && f.model === DEFAULT_MODEL
    && /^[0-9a-f]{64}$/.test(f.promptHash) && /^[0-9a-f]{64}$/.test(f.outputHash)
    && Number.isInteger(f.seed) && f.approvalStatus === 'pending' && fs.existsSync(path.join(rootA, f.file)));
  const sameHashes = fA.every((f, i) => f.promptHash === fB[i].promptHash && f.outputHash === fB[i].outputHash);
  return {
    ok: rA.ok && fA.length === STORYBOARD_SHOTS.length && fieldsOk && sameHashes,
    detail: JSON.stringify({ count: fA.length, fieldsOk, sameHashes, first: fA[0] }),
  };
});

await check('PR06-03 storyboard approve/reject/lock copies frames, sets lookRubricId, and unblocks art tasks', async () => {
  const { storyboardGenerate, storyboardDecide, storyboardLock } = await imp('harness/storyboard.mjs');
  const { startGate } = await imp('harness/start-gate.mjs');
  const root = path.join(TMP, 'workflow');
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({ visual: { lookRubricId: null } }));
  await storyboardGenerate({ root, round: 'round-1', provider: 'mock', seed: 77 });
  const lockBefore = storyboardLock({ root, round: 'round-1', by: 'Hatch' });
  const rej = storyboardDecide({ root, round: 'round-1', shot: 'hud-framing', status: 'rejected', by: 'Hatch', note: 'too dense' });
  const appAll = storyboardDecide({ root, round: 'round-1', shot: 'all', status: 'approved', by: 'Hatch' });
  const locked = storyboardLock({ root, round: 'round-1', by: 'Hatch' });
  const locked2 = storyboardLock({ root, round: 'round-1', by: 'Hatch' });
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'studio', 'game.json'), 'utf8'));
  const unblocked = startGate({
    role: 'builder', tool: 'claude', root, task: { id: 'T-20', tags: ['art'] },
    env: { STUDIO_MACHINE_SCAN: 'off' }, deps: baseDeps,
  });
  // Deleting a locked frame must re-block art tasks (INV-3.1)
  fs.rmSync(path.join(root, locked.lockManifest.frames[0].file));
  const reblocked = startGate({
    role: 'builder', tool: 'claude', root, task: { id: 'T-20', tags: ['art'] },
    env: { STUDIO_MACHINE_SCAN: 'off' }, deps: baseDeps,
  });
  return {
    ok: lockBefore.ok === false && rej.ok === true && appAll.ok === true
      && locked.ok === true && /^style-lock-[0-9a-f]{12}$/.test(locked.lookRubricId)
      && locked.lookRubricId === locked2.lookRubricId
      && cfg.visual.lookRubricId === locked.lookRubricId
      && unblocked.allow === true && reblocked.allow === false,
    detail: JSON.stringify({ lockBefore, locked: locked.lookRubricId, unblocked, reblocked }),
  };
});

await check('PR06-04 visual-post and land-judge consume locked lookRubricId and style-lock reference frames', async () => {
  const { storyboardGenerate, storyboardDecide, storyboardLock } = await imp('harness/storyboard.mjs');
  const { visualConfig } = await imp('harness/visual-post.mjs');
  const { judgePictures } = await imp('harness/land-judge.mjs');
  const root = path.join(TMP, 'consume');
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(root, 'studio', 'rubric.md'), 'Check framing and lighting consistency.\n');
  await storyboardGenerate({ root, round: 'round-1', provider: 'mock', seed: 99 });
  storyboardDecide({ root, round: 'round-1', shot: 'all', status: 'approved', by: 'Hatch' });
  const locked = storyboardLock({ root, round: 'round-1', by: 'Hatch' });
  const vcfg = visualConfig(root);

  const shotOut = path.join(root, 'shots');
  fs.mkdirSync(shotOut, { recursive: true });
  fs.copyFileSync(path.join(root, 'assets', 'approved', 'style-lock', 'hero-closeup.png'), path.join(shotOut, 'hero-closeup.png'));
  let seenRef = null;
  const resFile = path.join(root, 'judge-results.json');
  const jr = await judgePictures({
    root, engine: 'unity',
    step: {
      name: 'tour', files: ['*.png'],
      judge: { tool: 'claude:mock', rubric: 'studio/rubric.md', reference: '', views: ['hero-closeup'], min: 7, maxViews: 4 },
    },
    out: shotOut, resFile,
    globFiles: (d) => [{ abs: path.join(d, 'hero-closeup.png') }],
    env: { STUDIO_BUDGET_STOP: 'off' },
    deps: {
      ask: async ({ messages }) => {
        const imgs = (messages[1]?.content || []).filter((p) => p.type === 'image').map((p) => p.path);
        seenRef = imgs[1] || null;
        return { ok: true, text: JSON.stringify({ score: 9, regressions: [], note: 'Matches style lock.' }) };
      },
    },
  });
  const saved = JSON.parse(fs.readFileSync(resFile, 'utf8'));
  return {
    ok: vcfg.lookRubricId === locked.lookRubricId && vcfg.styleLockFrames.length === 5
      && jr.judged === 1 && Boolean(seenRef) && /style-lock[\\/]hero-closeup\.png$/.test(seenRef)
      && saved.lookRubricId === locked.lookRubricId,
    detail: JSON.stringify({ vcfg, jr, seenRef, saved }),
  };
});

fs.rmSync(TMP, { recursive: true, force: true });
let fail = 0;
for (const r of results) { console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.id}${r.detail ? ` — ${r.detail}` : ''}`); if (!r.ok) fail += 1; }
console.log(`\nPR-06 verify summary: ${results.length - fail}/${results.length} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
