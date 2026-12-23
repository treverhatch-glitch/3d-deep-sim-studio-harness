// Self-test for harness/worktree-cache.mjs and its place in the janitor's pressure pass (unit w5-wtcache).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const MB = 1024 * 1024;
const GB = 1024 ** 3;

export async function selftest({ dir, report, tmpRoot }) {
  const W = await import(pathToFileURL(path.join(dir, 'harness', 'worktree-cache.mjs')).href);
  const J = await import(pathToFileURL(path.join(dir, 'harness', 'janitor.mjs')).href);
  const put = (p, size = 10) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'.repeat(size)); return p; };
  const deadPid = 999999999; // no process has it: a real one that ended gets its number used again, soon on Windows
  const lockOf = (wt, body) => put(path.join(wt, '.studio-active'), 1) && fs.writeFileSync(path.join(wt, '.studio-active'), String(body));
  const cfg = { pruneGlobs: ['Library/cache'], activeLockFile: '.studio-active', sharedPaths: ['Library/shared'] };
  const newRoot = (name, wc = cfg) => {
    const r = path.join(tmpRoot, name);
    for (const d of ['studio', '.studio/tmp', '.studio/builds', '.lanes']) fs.mkdirSync(path.join(r, d), { recursive: true });
    fs.writeFileSync(path.join(r, 'studio', 'game.json'), JSON.stringify({ worktreeCache: wc }));
    return r;
  };

  // W5-10: pressure pass.
  const build = (name, wc = cfg) => {
    const r = newRoot(name, wc);
    const shared = put(path.join(r, 'Library', 'shared', 'imp.bin'), 4 * MB);
    const wts = {};
    for (const n of ['active', 'orphan', 'dead', 'linked']) wts[n] = path.join(r, '.lanes', n);
    put(path.join(wts.active, 'Library/cache/a.bin'), 8 * MB); lockOf(wts.active, process.pid);
    put(path.join(wts.orphan, 'Library/cache/b.bin'), 8 * MB);
    put(path.join(wts.dead, 'Library/cache/c.bin'), 8 * MB); lockOf(wts.dead, JSON.stringify({ pid: deadPid }));
    fs.mkdirSync(path.join(wts.linked, 'Library'), { recursive: true });
    fs.symlinkSync(path.join(r, 'Library', 'shared'), path.join(wts.linked, 'Library', 'cache'), process.platform === 'win32' ? 'junction' : undefined);
    return { r, shared, wts };
  };
  const cachesOf = (wts) => Object.fromEntries(Object.entries(wts).map(([k, w]) => [k, fs.existsSync(path.join(w, 'Library', 'cache'))]));
  const pass = (b, freeGb) => J.janitorPass({ root: b.r, now: Date.now(), deps: {
    measure: () => 15, freeGb, lanes: async () => [], inUse: () => false, emit: () => {}, worktrees: Object.values(b.wts),
  } });
  {
    const b = build('p1');
    const free = () => 40 - (12 * MB) / GB + ((b.wts.orphan && !fs.existsSync(path.join(b.wts.orphan, 'Library/cache')) ? 8 * MB : 0)
      + (!fs.existsSync(path.join(b.wts.dead, 'Library/cache')) ? 8 * MB : 0)) / GB;
    const rec = await pass(b, free);
    const left = cachesOf(b.wts);
    report('W5-10: pressure removes the orphaned (no lock file) and dead-PID work-copy caches', rec.pressure === true && !left.orphan && !left.dead, JSON.stringify([rec, left]));
    report('W5-10: the active work copy keeps its cache', left.active === true && fs.existsSync(path.join(b.wts.active, 'Library/cache/a.bin')), JSON.stringify(left));
    report('W5-10: a cache that links to the shared cache is not deleted and the shared files survive',
      fs.existsSync(b.shared) && fs.lstatSync(path.join(b.wts.linked, 'Library', 'cache')).isSymbolicLink(), JSON.stringify(left));
    report('W5-10: the pass counts the removals under worktree-cache', rec.kinds?.['worktree-cache'] === 2, JSON.stringify(rec.kinds));
  }
  {
    const b = build('p2');
    await pass(b, () => 100);
    report('W5-10: without pressure no work-copy cache is deleted', Object.values(cachesOf(b.wts)).every(Boolean), JSON.stringify(cachesOf(b.wts)));
  }
  for (const [name, wc] of [['p3', false], ['p4', { ...cfg, enabled: false }]]) {
    const b = build(name, wc);
    await pass(b, () => 1);
    report(`W5-10: worktreeCache ${name === 'p3' ? 'false' : 'enabled:false'} turns it off`, Object.values(cachesOf(b.wts)).every(Boolean), JSON.stringify(cachesOf(b.wts)));
  }
  {
    const b = build('p5');
    const items = await W.orphanCaches({ root: b.r, worktrees: Object.values(b.wts) });
    const names = items.map((i) => path.basename(path.dirname(path.dirname(i.path)))).sort().join();
    report('W5-10: orphanCaches lists orphan and dead with sizes, never active or linked', names === 'dead,orphan' && items.every((i) => i.bytes >= 8 * MB), JSON.stringify(items));
    const dry = await W.pruneOrphanCaches({ root: b.r, worktrees: Object.values(b.wts), dryRun: true });
    const logs = [];
    const real = await W.pruneOrphanCaches({ root: b.r, worktrees: Object.values(b.wts), log: (m) => logs.push(m) });
    report('W5-10: pruneOrphanCaches dry run removes nothing; a real run frees the bytes with one log line each',
      dry.bytes >= 16 * MB && real.bytes >= 16 * MB && logs.length === 2 && fs.existsSync(b.shared) && !cachesOf(b.wts).orphan, JSON.stringify([dry.bytes, real.bytes, logs]));
  }

  // Seed.
  {
    const r = newRoot('s1', { sharedPaths: ['Library/shared', { path: 'Library/copied', mode: 'copy' }, 'Library/full', '../escape'] });
    put(path.join(r, 'Library/shared/imp.bin'), 7); put(path.join(r, 'Library/copied/c.bin'), 5); put(path.join(r, 'Library/full/f.bin'), 3);
    const wt = path.join(tmpRoot, 's1-wt');
    put(path.join(wt, 'Library/full/own.bin'), 2);
    const out = W.seedWorktreeCache({ root: r, worktree: wt });
    const through = path.join(wt, 'Library/shared/imp.bin');
    if (process.platform === 'win32') report('W5-10: SKIP plain symlink assertion on win32 (a junction is used)', true, '');
    report('W5-10 seed: a shared path is linked and reads the main checkout files',
      out.linked.join() === 'Library/shared' && fs.readFileSync(through, 'utf8') === 'x'.repeat(7)
      && fs.realpathSync(path.join(wt, 'Library/shared')) === fs.realpathSync(path.join(r, 'Library/shared')), JSON.stringify(out));
    report('W5-10 seed: mode copy copies (a real folder, not a link)', out.copied.join() === 'Library/copied'
      && !fs.lstatSync(path.join(wt, 'Library/copied')).isSymbolicLink() && fs.existsSync(path.join(wt, 'Library/copied/c.bin')), JSON.stringify(out));
    report('W5-10 seed: a non-empty folder in the work copy is skipped with a reason',
      out.skipped.some((s) => s.path === 'Library/full' && s.why) && fs.existsSync(path.join(wt, 'Library/full/own.bin')), JSON.stringify(out));
    report('W5-10 seed: a path escaping the roots is refused', out.skipped.some((s) => s.path === '../escape') && !fs.existsSync(path.join(tmpRoot, 'escape')), JSON.stringify(out));
    const off = W.seedWorktreeCache({ root: r, worktree: path.join(tmpRoot, 's1-off'), cfg: false });
    report('W5-10 seed: worktreeCache false links nothing', off.linked.length + off.copied.length + off.skipped.length === 0, JSON.stringify(off));
  }
}
