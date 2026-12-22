#!/usr/bin/env node
/**
 * qa/verify-pr02-disk-ram-gate.mjs — Wave 4 PR-02 (NGS-9 disk & RAM budget hard gate) regression suite.
 * INV-9.1 no builder starts under disk.hardFloorGb (default 10 GB) or with an unreadable disk or RAM figure; INV-9.2 landed
 * lane worktree gone immediately; INV-9.3 orphans outside .lanes/ reaped, lane copies left to the lane rules, warm copies limited.
 * Run: node qa/verify-pr02-disk-ram-gate.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr02-'));
const GB = 1024 ** 3;
const results = [];
const rec = (id, ok, detail = '') => results.push({ id, ok: Boolean(ok), detail: ok ? '' : String(detail).slice(0, 1400) });
async function check(id, fn) {
  try { const r = await fn(); rec(id, r?.ok, r?.detail); } catch (e) { rec(id, false, `THREW: ${e?.stack || e}`); }
}
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);
const mockStatfs = (freeGb, totalGb = 200) => () => ({ bavail: (freeGb * GB) / 4096, blocks: (totalGb * GB) / 4096, bsize: 4096 });
const gitEnv = {
  ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x.invalid',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x.invalid',
};
const git = (cwd, ...a) => spawnSync('git', a, { cwd, env: gitEnv, encoding: 'utf8', windowsHide: true });

const baseDeps = {
  autostartOn: () => true, readWinddown: () => null, budgetStatus: () => [],
  exhaustedUntil: () => null, spendBreaker: () => ({ action: 'normal', deny: false }),
  queuedRefusal: () => null, launchGuard: () => ({ ok: true }),
};
// PR02-02 and -03 test the disk and the land stage: this machine's own free RAM (PR02-07 tests that) must not refuse them.
const roomyDeps = { ...baseDeps, ramGuard: () => ({ ok: true }) };

await check('PR02-01 diskBudget returns hard admission { ok, freeGb, minFreeGb } (9.5 GB fails, 12 GB passes)', async () => {
  const { diskBudget } = await imp('harness/machine.mjs');
  const root = path.join(TMP, 'disk-cfg');
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  const low = diskBudget({ root, env: {}, statfs: mockStatfs(9.5) });
  const ok = diskBudget({ root, env: {}, statfs: mockStatfs(12) });
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({ disk: { hardFloorGb: 15 } }));
  const customLow = diskBudget({ root, env: {}, statfs: mockStatfs(12) });
  const customOk = diskBudget({ root, env: {}, statfs: mockStatfs(16) });
  return {
    ok: low.ok === false && low.freeGb === 9.5 && low.minFreeGb === 10 && low.reason === 'disk_below_hard_floor'
      && ok.ok === true && ok.freeGb === 12 && ok.minFreeGb === 10
      && customLow.ok === false && customLow.minFreeGb === 15 && customOk.ok === true,
    detail: JSON.stringify({ low, ok, customLow, customOk }),
  };
});

await check('PR02-02 startGate refuses builder launch at 9.5 GB with disk_below_hard_floor and allows at 12 GB', async () => {
  const { startGate } = await imp('harness/start-gate.mjs');
  const root = path.join(TMP, 'gate-root');
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  const deny = startGate({ role: 'builder', tool: 'claude', root, env: {}, deps: { ...roomyDeps, statfs: mockStatfs(9.5) } });
  const denyPool = startGate({ role: 'builder', tool: 'claude', pool: true, root, env: {}, deps: { ...roomyDeps, statfs: mockStatfs(9.5) } });
  const allow = startGate({ role: 'builder', tool: 'claude', root, env: {}, deps: { ...roomyDeps, statfs: mockStatfs(12) } });
  return {
    ok: deny.allow === false && deny.reasons.some((r) => /disk_below_hard_floor/.test(r))
      && denyPool.allow === false && denyPool.reasons.some((r) => /disk_below_hard_floor/.test(r))
      && allow.allow === true && allow.reasons.length === 0,
    detail: JSON.stringify({ deny, denyPool, allow }),
  };
});

await check('PR02-03 startGate wires stage-reserve guardLaunch as a hard RAM admission gate alongside disk floor', async () => {
  const { startGate } = await imp('harness/start-gate.mjs');
  const { guardLaunch } = await imp('harness/stage-reserve.mjs');
  const root = path.join(TMP, 'ram-root');
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  const lowRam = startGate({
    role: 'builder', tool: 'claude', root, env: {},
    deps: {
      ...roomyDeps, statfs: mockStatfs(20),
      launchGuard: () => guardLaunch({
        headroom: { availRamGb: 3, commitHeadroomGb: 3, commitApplies: true },
        stage: { stage: 'play', reserveGb: 8 }, sessionGb: 0.6, deps: { signal: () => {} },
      }),
    },
  });
  const okRam = startGate({
    role: 'builder', tool: 'claude', root, env: {},
    deps: {
      ...roomyDeps, statfs: mockStatfs(20),
      launchGuard: () => guardLaunch({
        headroom: { availRamGb: 20, commitHeadroomGb: 20, commitApplies: true },
        stage: { stage: 'play', reserveGb: 8 }, sessionGb: 0.6, deps: { signal: () => {} },
      }),
    },
  });
  return {
    ok: lowRam.allow === false && lowRam.reasons.some((r) => /free RAM|commit headroom/.test(r)) && okRam.allow === true,
    detail: JSON.stringify({ lowRam, okRam }),
  };
});

await check('PR02-04 post-land removes landed engine lane immediately (including fast-forward) and unregisters manifest', async () => {
  const { addEngineWorktree } = await imp('harness/engine-worktree.mjs');
  const { removeLandedLane } = await imp('harness/engine-clean.mjs');
  const { readCopiesManifest } = await imp('harness/janitor-copies.mjs');
  const root = path.join(TMP, 'land-studio');
  const repo = path.join(TMP, 'land-engine');
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'init\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { cwd: repo, target: 'main' } } }));
  const laneDir = path.join(root, '.lanes', 'engine', 'T-501');
  const added = addEngineWorktree({ repo, dir: laneDir, branch: 'unity/t-501', base: 'main', create: true, light: { cfg: { sparse: { light: false } }, task: 'T-501', root } });
  const beforeReg = readCopiesManifest(root).copies.length;
  // Simulate a fast-forward landing: lane commit merged into main (so lane HEAD === main tip, atTip === true).
  fs.writeFileSync(path.join(laneDir, 'feat.txt'), 'ok\n');
  git(laneDir, 'add', '-A'); git(laneDir, 'commit', '-qm', 'feat');
  git(repo, 'merge', '--ff-only', 'unity/t-501');
  const rm = removeLandedLane({ root, engine: 'unity', task: 'T-501', landed: true });
  const afterReg = readCopiesManifest(root).copies.length;
  const utSrc = fs.readFileSync(path.join(REPO, 'harness', 'unity-train.mjs'), 'utf8');
  return {
    ok: added.ok === true && beforeReg === 1 && rm.removed === true && !fs.existsSync(laneDir) && afterReg === 0
      && /removeLandedLane\(\{[^}]*landed:\s*true/.test(utSrc),
    detail: JSON.stringify({ added, beforeReg, rm, exists: fs.existsSync(laneDir), afterReg }),
  };
});

/** A clean landed copy inside .lanes/ is not the copies pass's to remove (the lane rules decide). */
function reconcileCopiesKeepsLanes(repo, root, reconcileCopies) {
  const lane = path.join(root, '.lanes', 'engine', 'T-9');
  git(repo, 'worktree', 'add', '--detach', lane, 'main');
  reconcileCopies({ root, alive: () => false });
  return fs.existsSync(lane);
}

await check('PR02-05 janitor tracks copies in .studio/janitor-copies.json and reaps orphans outside .lanes/ safely', async () => {
  const { registerCopy, readCopiesManifest, reconcileCopies } = await imp('harness/janitor-copies.mjs');
  const root = path.join(TMP, 'janitor-studio');
  const repo = path.join(TMP, 'janitor-engine');
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'init\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { cwd: repo, target: 'main' } } }));

  // 1) Unregistered orphan git worktree OUTSIDE .lanes/ (on main -> landed/clean -> reaped)
  const outsideWt = path.join(TMP, 'orphan-outside-wt');
  git(repo, 'worktree', 'add', '--detach', outsideWt, 'main');
  // 2) Dirty worktree OUTSIDE .lanes/ (must be KEPT)
  const dirtyWt = path.join(TMP, 'dirty-outside-wt');
  git(repo, 'worktree', 'add', '--detach', dirtyWt, 'main');
  fs.writeFileSync(path.join(dirtyWt, 'unsaved.txt'), 'keep me\n');
  // 3) Registered scratch copy OUTSIDE .lanes/ with dead PID (reaped)
  const scratchDir = path.join(TMP, 'scratch-outside-copy');
  fs.mkdirSync(scratchDir, { recursive: true });
  fs.writeFileSync(path.join(scratchDir, 'tmp.txt'), 'x');
  registerCopy(root, { path: scratchDir, kind: 'scratch', pid: 99999999 });
  // 4) Warm persistent worktree (marked .studio-warm-worktree -> must be KEPT for PR-15 reuse)
  const warmWt = path.join(TMP, 'warm-outside-wt');
  git(repo, 'worktree', 'add', '--detach', warmWt, 'main');
  fs.writeFileSync(path.join(warmWt, '.studio-warm-worktree'), 'warm\n');

  const res = reconcileCopies({ root, dryRun: false, alive: () => false });
  const laneKept = reconcileCopiesKeepsLanes(repo, root, reconcileCopies);
  const manifest = readCopiesManifest(root);
  return {
    ok: !fs.existsSync(outsideWt) && !fs.existsSync(scratchDir)
      && fs.existsSync(dirtyWt) && fs.existsSync(warmWt) && fs.existsSync(repo)
      && res.reaped.length === 2 && res.reaped.every((x) => x.outsideLanes === true)
      && manifest.copies.length === 2 + 1 && laneKept,
    detail: JSON.stringify({
      outsideGone: !fs.existsSync(outsideWt), scratchGone: !fs.existsSync(scratchDir),
      dirtyKept: fs.existsSync(dirtyWt), warmKept: fs.existsSync(warmWt),
      laneKept, reaped: res.reaped, kept: res.kept, manifestCount: manifest.copies.length,
    }),
  };
});

await check('PR02-06 an unreadable disk refuses, with the scan off too; a floor of 0 is off; the hard floor and the copy budget are two keys', async () => {
  const { diskFloorGuard } = await imp('harness/machine-headroom.mjs');
  const { diskBudget, diskStop } = await imp('harness/machine.mjs');
  const root = path.join(TMP, 'unknown');
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  const broken = () => { throw new Error('EIO'); };
  const set = (disk) => fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({ disk }));
  const both = (freeGb, env = {}) => [diskBudget({ root, env, statfs: mockStatfs(freeGb) }), diskStop({ root, env, statfs: mockStatfs(freeGb) })];
  const env = { STUDIO_DISK_MIN_FREE_GB: '999999' };
  const byEnv = both(83, env);
  const envUnread = diskFloorGuard({ root, env: { STUDIO_DISK_MIN_FREE_GB: '0' }, statfs: broken });
  const unread = diskFloorGuard({ root, env: {}, statfs: broken });
  const unreadOff = diskFloorGuard({ root, env: { STUDIO_MACHINE_SCAN: 'off' }, statfs: broken });
  const lowOff = diskFloorGuard({ root, env: { STUDIO_MACHINE_SCAN: 'off' }, statfs: mockStatfs(2) });
  const stopUnread = diskStop({ root, env: {}, statfs: broken });
  set({ hardFloorGb: 0 });
  const zero = diskFloorGuard({ root, env: {}, statfs: broken });
  set({ minFreeGb: 30 });
  const copies = both(29); // the copy budget stops a new copy, never a session or a job
  set({ hardFloorGb: 5, minFreeGb: 5 });
  const lower = both(6);
  set({ hardFloorGb: 30, minFreeGb: 5 });
  const hard = both(29);
  return {
    ok: !unread.ok && unread.reason === 'unknown_disk' && /EIO/.test(unread.why) && !unreadOff.ok && !lowOff.ok && stopUnread.stop && zero.ok
      && copies[0].ok && copies[0].low && copies[1].stop && byEnv[0].ok && byEnv[0].low && byEnv[1].stop && envUnread.reason === 'unknown_disk'
      && lower[0].ok && !lower[0].low && !lower[1].stop && !hard[0].ok && hard[0].reason === 'disk_below_hard_floor' && !hard[0].low && !hard[1].stop,
    detail: JSON.stringify({ unread, unreadOff, lowOff, stopUnread, zero, copies, byEnv, envUnread, lower, hard }),
  };
});

await check('PR02-07 startGate reads free RAM live at every start with no land run: low or unknown refuses, the next read counts at once', async () => {
  const { startGate } = await imp('harness/start-gate.mjs');
  const { builderRamGuard } = await imp('harness/machine-headroom.mjs');
  const root = path.join(TMP, 'gate-root');
  const deps = { ...baseDeps, statfs: mockStatfs(50) };
  const at = (mem) => startGate({ role: 'builder', tool: 'claude', root, env: { STUDIO_TEST_LIVE_MEM: mem }, deps });
  const seq = [16, 2, 16].map((freeGb) => at(JSON.stringify({ freeGb })));
  const unknown = at('fail');
  const threw = builderRamGuard({ env: {}, probe: () => { throw new Error('no probe'); } });
  return {
    ok: seq[0].allow && !seq[1].allow && /low_ram/.test(seq[1].reasons.join()) && seq[2].allow && !unknown.allow
      && /unknown_ram/.test(unknown.reasons.join()) && !threw.ok && /no probe/.test(threw.why),
    detail: JSON.stringify({ seq, unknown, threw }),
  };
});

await check('PR02-08 secondGateAdmission: 10 GB of RAM; disk.minFreeGb + 25 GB a copy, or the measured cache + 10; unknown is no', async () => {
  const { secondGateAdmission: g } = await imp('harness/machine-headroom.mjs');
  const cfg = { disk: { minFreeGb: 10 } };
  const r = {
    fits: g({ freeRamGb: 10, freeDiskGb: 35, newWorktrees: 1, cfg }),
    disk15: g({ freeRamGb: 18, freeDiskGb: 15, newWorktrees: 1, cfg }),
    measured: g({ freeRamGb: 18, freeDiskGb: 44, newWorktrees: 1, measuredLibraryGb: 25, cfg }),
    two: g({ freeRamGb: 18, freeDiskGb: 59, newWorktrees: 2, cfg }),
    warm: g({ freeRamGb: 18, freeDiskGb: 12, newWorktrees: 0, cfg }),
    ram: g({ freeRamGb: 9.9, freeDiskGb: 500, cfg }),
    noRam: g({ freeDiskGb: 500, cfg }), noDisk: g({ freeRamGb: 18, cfg }),
  };
  return {
    ok: r.fits.admit && r.disk15.reason === 'DISK_BELOW_SECOND_GATE_FLOOR' && r.measured.diskFloorGb === 45 && !r.measured.admit
      && r.two.diskFloorGb === 60 && !r.two.admit && r.warm.admit && r.ram.reason === 'RAM_BELOW_SECOND_GATE_FLOOR'
      && r.noRam.reason === 'UNKNOWN_RAM' && r.noDisk.reason === 'UNKNOWN_DISK',
    detail: JSON.stringify(r),
  };
});

await check('PR02-09 the warm marker keeps the newest N young copies while the disk floor holds; past that the oldest go first', async () => {
  const { reconcileCopies, WARM_MARKER } = await imp('harness/janitor-copies.mjs');
  const run = (name, trim, disk) => {
    const root = path.join(TMP, `warm-${name}`);
    const repo = path.join(TMP, `warm-${name}-engine`);
    fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'x\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init');
    fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { cwd: repo, target: 'main', trim } } }));
    const ages = [1, 100, 3, 2]; // hours since each was marked warm
    ages.forEach((h, i) => {
      const w = path.join(TMP, `warm-${name}-${i}`);
      git(repo, 'worktree', 'add', '--detach', w, 'main');
      fs.writeFileSync(path.join(w, WARM_MARKER), JSON.stringify({ at: new Date(Date.now() - h * 3600000).toISOString() }));
    });
    const r = reconcileCopies({ root, alive: () => false, ...(disk ? { disk } : {}) });
    return r.reaped.map((x) => Number(x.path.slice(-1)));
  };
  let reads = 0;
  const byCount = run('n', {});
  const byAge = run('age', { maxWarmWorktrees: 9 });
  const byDisk = run('disk', { maxWarmWorktrees: 9, maxWarmAgeHours: 900 }, () => { reads += 1; return { reason: reads <= 2 ? 'disk_below_hard_floor' : 'ok' }; });
  return {
    ok: JSON.stringify([byCount, byAge, byDisk]) === JSON.stringify([[1, 2], [1], [1, 2]]),
    detail: JSON.stringify({ byCount, byAge, byDisk, reads }),
  };
});

fs.rmSync(TMP, { recursive: true, force: true });
let fail = 0;
for (const r of results) { console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id.replace(' ', ': ')}${r.detail ? ` -> ${r.detail}` : ''}`); if (!r.ok) fail += 1; }
console.log(`\nPR-02 verify summary: ${results.length - fail}/${results.length} PASS`);
process.exit(fail ? 1 : 0);
