/**
 * qa/selftest-331a.mjs — 3.31 (a): a lane owns what ITS commits change (merge base to head), not what the target
 * gained since it branched. Stand-in repos only: a test is tests/<Class>.cs declaring `class <Class>`, named
 * Game.Tests.<Class>.Run. Calls the engine-rules functions the train calls.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gEnvOf, gitUserCrlfOf, guardCap3000Of, writeIn as write } from './kit.mjs';

export async function selftest331A({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s331a-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const R = await import(pathToFileURL(path.join(dir, 'harness', 'engine-rules.mjs')).href);
  const { nextStep, ownVerdict } = await import(pathToFileURL(path.join(dir, 'harness', 'engine-steps.mjs')).href);
  let n = 0;
  const mk = () => { const r = path.join(T, `r${++n}`); fs.mkdirSync(r, { recursive: true }); g(r, 'init', '-q', '-b', 'main'); return r; };
  const commit = (r, msg, files) => { for (const [f, t] of Object.entries(files)) write(r, f, t); g(r, 'add', '-A'); g(r, 'commit', '-qm', msg); return g(r, 'rev-parse', 'HEAD').stdout.trim(); };
  const many = (prefix, k) => Object.fromEntries(Array.from({ length: k }, (_, i) => [`${prefix}/f${String(i).padStart(4, '0')}.txt`, `${i}\n`]));
  const lane = (r, task, from, files, merge = null) => { g(r, 'checkout', '-q', '-B', task, from); if (merge) g(r, 'merge', '-q', '--no-edit', merge); const head = commit(r, task, files); g(r, 'checkout', '-q', 'main'); return { task, head }; };
  const cls = (c) => `class ${c} {}\n`;

  // ---- a1: the studio's case in small ----
  const r1 = mk();
  const m0 = commit(r1, 'm0', { 'base.txt': 'b\n' });
  const A = lane(r1, 'A', m0, { 'a.txt': 'a\n' });
  const B = lane(r1, 'B', m0, { 'tests/BTests.cs': cls('BTests'), 'b.txt': 'b\n' });
  const m1 = commit(r1, 'm1', many('aaa', 100));
  const m2 = commit(r1, 'm2', many('aab', 250));
  const C = lane(r1, 'C', B.head, { 'c.txt': 'c\n' }, m1);
  const D = lane(r1, 'D', B.head, { 'd.txt': 'd\n' }, m1);
  const fail1 = ['Game.Tests.BTests.Run'];
  const ow1 = R.testOwners({ repo: r1, tip: m2, lanes: [A, B, C, D], failures: fail1 });
  const v1 = ownVerdict({ tests: fail1, owners: ow1, lanes: ['A', 'B', 'C', 'D'] });
  const st1 = nextStep({ lanes: ['A', 'B', 'C', 'D'], results: [{ kind: 'land', group: ['A', 'B', 'C', 'D'], status: 'red', failures: fail1 }], ownTestsRed: 'hold', owners: ow1, byNameOk: true, targetCheck: true });
  await guard('3.31 (a1) lane B adds a test and is 350 files behind the target; C and D are built on B (250 files behind); A is unrelated: the red on B\'s test is owned by B, C and D, all three leave and A is the next round (fails before this change: only C and D owned it and B stayed in the batch)', () => [
    ow1[fail1[0]].join() === 'B,C,D' && v1.unique && v1.lanes.join() === 'B,C,D' && st1.step === 'own' && st1.lanes.join() === 'B,C,D' && st1.rounds[0].join() === 'A',
    JSON.stringify({ ow1, st1 })]);

  // ---- a2: a stale lane that does not change the file, while the target changed it ----
  const r2 = mk();
  const n0 = commit(r2, 'n0', { 'tests/BTests.cs': cls('BTests'), 'base.txt': 'b\n' });
  const E = lane(r2, 'E', n0, { 'e.txt': 'e\n' });
  const n1 = commit(r2, 'n1', { 'tests/BTests.cs': `${cls('BTests')}// changed on the target\n`, ...many('zzz', 350) });
  const ow2 = R.testOwners({ repo: r2, tip: n1, lanes: [E], failures: fail1 });
  await guard('3.31 (a2) lane E is far behind the target and does not change the test\'s file, which the target itself changed in between: E is not named (fails before this change: E "changed" it by the two-dot measure)', () => [
    ow2[fail1[0]].length === 0 && !ownVerdict({ tests: fail1, owners: ow2, lanes: ['E'] }).unique, JSON.stringify(ow2)]);

  // ---- a3: a lane whose own change is over the cap ----
  const r3 = mk();
  const p0 = commit(r3, 'p0', { 'base.txt': 'b\n' });
  const G = lane(r3, 'G', p0, { 'tests/GTests.cs': cls('GTests'), ...many('big', 305) });
  const H = lane(r3, 'H', p0, { 'tests/HTests.cs': cls('HTests') });
  const fail3 = ['Game.Tests.HTests.Run'];
  const ow3 = R.testOwners({ repo: r3, tip: p0, lanes: [G, H], failures: fail3 });
  const v3 = ownVerdict({ tests: fail3, owners: ow3, lanes: ['G', 'H'] });
  const v3b = ownVerdict({ tests: fail3, owners: { [fail3[0]]: ['H'] }, lanes: ['G', 'H'] });
  await guard('3.31 (a3) lane G\'s own change is 306 files (over the 300 cap): the owners say capped [G] and the verdict is not unique even though H owns the test; the same owners without the cap are unique (fails before this change: no capped, unique true)', () => [
    JSON.stringify(ow3.capped) === '["G"]' && ow3[fail3[0]].join() === 'H' && v3.unique === false && v3b.unique === true,
    JSON.stringify({ capped: ow3.capped, v3, v3b })]);

  // ---- a4: a stale lane is no longer tied to a file only the target changed ----
  const r4 = mk();
  const q0 = commit(r4, 'q0', { 'src/zorp.txt': 'z\n', 'base.txt': 'b\n' });
  const F = lane(r4, 'F', q0, { 'f.txt': 'f\n' });
  const q1 = commit(r4, 'q1', { 'src/zorp.txt': 'z2\n' });
  const K = lane(r4, 'K', q1, { 'src/zorp2.txt': 'k\n', 'mod/glim.txt': 'g\n' });
  const blame = [{ re: /Game\.Tests\.ZTests/, touches: ['src/zorp.txt', 'src/zorp2.txt'], say: '' }];
  const bs = R.blameSuspect({ repo: r4, tip: q1, lanes: [F, K], failures: ['Game.Tests.ZTests.Run'], blame });
  const os = R.ownSuspects ? R.ownSuspects({ repo: r4, tip: q1, lanes: [F, K], text: 'zorp is wrong' }) : null;
  const op = R.ownPaths ? R.ownPaths(r4, q1, F.head) : null;
  await guard('3.31 (a4) F is behind a target that changed src/zorp.txt: the blame ties (2.90), the failure\'s own words (2.97) and the lane\'s own paths name only the lane that changes the file, never F (fails before this change: F was tied to the target\'s file)', () => [
    bs?.lane?.task === 'K' && os === null && Array.isArray(op) && op.join() === 'f.txt', JSON.stringify({ bs: bs?.lane?.task || bs?.tied?.map((l) => l.task), os: os?.map((h) => h.lane.task), op })]);

  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
