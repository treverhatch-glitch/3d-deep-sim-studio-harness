/**
 * qa/selftest-c4-depclean.mjs — harness/dep-cleanup.mjs: the Line Producer's stale-link and already-done cleanup.
 *   1. all four link conditions hold: removed, the evidence lists them;
 *   2. the gate is not in a train: kept;   3. a link a person added: kept;   4. the lanes still overlap: kept;
 *   5. a shared declared name (class RouteCache in the diff, "use RouteCache" in the title): kept, the why names it;
 *   6. a deps function that throws: kept, the why says which fact is missing;
 *   7. parked "already ported" with a passing done-condition on main: closed, the proof quoted;
 *   8. parked "already ported" with no proof: kept (close false);
 *   9. parked with an ordinary note: not a candidate, the done-condition is never run;
 *  10. the default git check on two real branches: finds the shared name, finds nothing for unrelated work;
 *  11. cleanupPass: act false changes nothing; act true acts once, a second act pass within 15 minutes does nothing.
 * Made-up task ids. Each check fails on a pass that never cleans up.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Runs git with a fixed identity in one repository (test-only; never touches the live board).
const gitIn = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a],
  { cwd, encoding: 'utf8', windowsHide: true });

export async function selftestC4DepClean({ dir, report, tmpRoot }) {
  const mod = await import(pathToFileURL(path.join(dir, 'harness', 'dep-cleanup.mjs')).href);
  const { afterLinkVerdict, alreadyDoneVerdict, sharedNamesFrom, sharedNamesIn, cleanupPass, NO_PROOF } = mod;
  const good = {
    inTrain: () => ({ why: 'queued for the unity train' }),
    linkOrigin: () => ({ kind: 'mechanical' }),
    lanesOverlap: () => false,
    sharedNames: () => [],
  };
  const waiter = { id: 'T-2', title: 'tidy the planner log', lanes: [] };
  const gate = { id: 'T-1', title: 'add the cache' };

  // 1
  const v1 = afterLinkVerdict({ waiter, gate, deps: good });
  report('C4 depclean: all four conditions hold, the link is removed with its evidence',
    v1.remove === true && v1.evidence.length === 4, JSON.stringify(v1));
  // 2
  const v2 = afterLinkVerdict({ waiter, gate, deps: { ...good, inTrain: () => null } });
  report('C4 depclean: a gate that is not in a train keeps its link',
    v2.remove === false && /not waiting in a train/.test(v2.why), JSON.stringify(v2));
  // 3
  const v3 = afterLinkVerdict({ waiter, gate, deps: { ...good, linkOrigin: () => ({ kind: 'person', by: 'ada' }) } });
  report('C4 depclean: a link a person added is kept', v3.remove === false && /added by ada/.test(v3.why), JSON.stringify(v3));
  // 4
  const v4 = afterLinkVerdict({ waiter, gate, deps: { ...good, lanesOverlap: () => true } });
  report('C4 depclean: lanes that still overlap keep the link',
    v4.remove === false && /still share lanes/.test(v4.why), JSON.stringify(v4));
  // 5
  const shared = sharedNamesFrom({
    addedLines: ['+export class RouteCache {'], waiter: { title: 'use RouteCache in the planner' },
  });
  const v5 = afterLinkVerdict({ waiter, gate, deps: { ...good, sharedNames: () => shared } });
  report('C4 depclean: a shared declared name keeps the link and the why names it',
    v5.remove === false && shared.includes('RouteCache') && /RouteCache/.test(v5.why), JSON.stringify(v5));
  // 6
  const v6 = afterLinkVerdict({ waiter, gate, deps: { ...good, lanesOverlap: () => { throw new Error('no lane file'); } } });
  report('C4 depclean: a deps call that throws keeps the link and names the missing fact',
    v6.remove === false && /lanes could not be compared/.test(v6.why), JSON.stringify(v6));

  // 7
  const v7 = await alreadyDoneVerdict({
    task: { id: 'T-9', note: 'Already ported to main by T-3' },
    deps: { doneCheck: () => ({ ok: true, proof: '"node qa/check.mjs" exited 0 on main at abc12345' }) },
  });
  report('C4 depclean: parked "already ported" with a passing done-condition on main closes, the proof quoted',
    v7.close === true && v7.proof.includes('exited 0 on main') && v7.evidence[0] === v7.proof, JSON.stringify(v7));
  // 8
  const v8 = await alreadyDoneVerdict({
    task: { id: 'T-9', note: 'already ported' },
    deps: { doneCheck: () => ({ ok: false, why: NO_PROOF }) },
  });
  report('C4 depclean: parked "already ported" with no proof is not closed',
    v8.close === false && v8.why === NO_PROOF, JSON.stringify(v8));
  // 9
  let ran = 0;
  const doneCheck = () => { ran += 1; return { ok: true, proof: 'x' }; };
  const v9 = await alreadyDoneVerdict({ task: { id: 'T-9', note: 'blocked on art' }, deps: { doneCheck } });
  report('C4 depclean: an ordinary park note is never checked and never closed',
    v9.close === false && v9.candidate === false && ran === 0, JSON.stringify(v9));

  // 10: two real branches; the default git check
  const repo = path.join(tmpRoot, 'depclean-repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  const git = (...a) => gitIn(repo, ...a);
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'src', 'base.mjs'), 'export const base = 1;\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'gate-b');
  fs.writeFileSync(path.join(repo, 'src', 'cache.mjs'), 'export class RouteCache {}\nexport function unrelatedHelper() {}\n');
  git('add', '-A'); git('commit', '-q', '-m', 'add cache');
  git('checkout', '-q', 'main');
  const hit = sharedNamesIn({ repo, branch: 'gate-b', waiter: { title: 'use RouteCache in the planner', lanes: [] } });
  const none = sharedNamesIn({ repo, branch: 'gate-b', waiter: { title: 'fix the footer colour', lanes: ['web/footer.css'] } });
  report('C4 depclean: the default git check finds the declared name the gate adds and the waiter mentions',
    hit.includes('RouteCache') && none.length === 0, `hit=${JSON.stringify(hit)} none=${JSON.stringify(none)}`);

  // 11: the pass, with injected board functions
  const stateFile = path.join(tmpRoot, 'depclean-state.json');
  const calls = { clear: [], emit: [] };
  const board = {
    queue: () => ({
      inProgress: [{ id: 'T-2', title: 'tidy the planner log' }], backlog: [{ id: 'T-1', title: 'add the cache' }], done: [],
    }),
    holds: () => ({ 'T-2': { after: ['T-1'] } }),
    clearAfter: (id, g) => { calls.clear.push([id, g]); },
    emit: (ev) => { calls.emit.push(ev); },
    closeTask: () => { throw new Error('no parked task here'); },
    inTrain: () => ({ why: 'queued for the unity train' }),
    linkOrigin: () => ({ kind: 'mechanical' }),
    lanesOverlap: () => false,
    sharedNames: () => [],
    stateFile,
  };
  const now = Date.parse('2026-12-15T10:00:00Z');
  const dry = await cleanupPass({ now, act: false, deps: board });
  const dryOk = dry.removed.length === 1 && calls.clear.length === 0 && calls.emit.length === 0 && !fs.existsSync(stateFile);
  const first = await cleanupPass({ now, act: true, deps: board });
  const second = await cleanupPass({ now: now + 5 * 60000, act: true, deps: board });
  report('C4 depclean: act false changes nothing; act true acts once; a second pass in 15 min does nothing',
    dryOk && first.removed.length === 1 && calls.clear.length === 1 && calls.clear[0][0] === 'T-2'
    && calls.emit.length === 1 && calls.emit[0].type === 'task.after.auto_removed' && second.throttled === true
    && second.removed.length === 0 && calls.clear.length === 1,
    JSON.stringify({ dry, first, second, emits: calls.emit.length, clears: calls.clear.length }));

  // 12: the real board in the copy: two tasks, a gate queued in a train on a real branch, a lane-pass link
  const node = (args) => spawnSync('node', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
  const addTask = (title, lane) => {
    const r = node(['harness/task.mjs', 'add', title, '--lane', lane, '--role', 'builder', '--agent', 'probe']);
    return (String(r.stdout).match(/"id":\s*"(T-\d+)"/) || [])[1] || null;
  };
  const gitD = (...a) => gitIn(dir, ...a);
  const gId = addTask('Add the cache', 'harness/cache.mjs');
  const wId = addTask('Tidy the planner log', 'harness/planner-log.mjs');
  if (!gId || !wId) {
    report('C4 depclean: a real link is cleared through the board with one event', false, `add failed: ${gId} ${wId}`);
    return;
  }
  // The suite's copy of the studio is plain files: the board's own repository is made here when there is none.
  if (gitD('rev-parse', '--git-dir').status !== 0) { gitD('init', '-q', '-b', 'main'); gitD('add', '-A'); gitD('commit', '-q', '-m', 'base'); }
  gitD('checkout', '-q', '-b', 'gate-real');
  fs.writeFileSync(path.join(dir, 'harness', 'cache.mjs'), 'export function buildCache() {}\n');
  gitD('add', 'harness/cache.mjs'); gitD('commit', '-q', '-m', 'cache');
  const gateHead = gitD('rev-parse', 'HEAD').stdout.trim();
  gitD('checkout', '-q', 'main');
  const trainDir = path.join(dir, '.studio', 'train');
  fs.mkdirSync(trainDir, { recursive: true });
  const entry = { task: gId, branch: 'gate-real', head: gateHead, agent: 'probe', at: new Date().toISOString() };
  fs.writeFileSync(path.join(trainDir, 'queue.json'), JSON.stringify([entry]));
  const ev = await import(pathToFileURL(path.join(dir, 'harness', 'event.mjs')).href);
  const holdsMod = await import(pathToFileURL(path.join(dir, 'harness', 'task-hold.mjs')).href);
  holdsMod.setHold(wId, { after: [gId] }); // no msg: no event, as the lane pass's hold is written with its own event
  const msg = `line-producer (for the Producer): ${wId} waits for ${gId}`;
  ev.emitEvent({ type: 'task.hold', agent: 'line-producer', task: wId, msg,
    meta: { after: gId, via: ['harness/cache.mjs'], stack: 'shared-sim' } });
  const stateFile2 = path.join(tmpRoot, 'real-state.json');
  const real = await cleanupPass({ root: dir, now: Date.now(), act: true, deps: { stateFile: stateFile2 } });
  const afterNow = holdsMod.readHolds()[wId]?.after;
  const cleared = !afterNow || !afterNow.includes(gId);
  const evs = ev.readRecentEvents(2000).filter((e) => e.type === 'task.after.auto_removed' && e.task === wId);
  report('C4 depclean: a real after link that passes the verdict is cleared through the board with one event',
    real.removed.length === 1 && cleared && evs.length === 1 && evs[0].meta?.gate === gId,
    JSON.stringify({ removed: real.removed, kept: real.kept, afterNow, evs: evs.length }));
}
