#!/usr/bin/env node
/**
 * qa/verify-unity-cache-dedup.mjs: the shared PackageCache store on real temporary folders and links, and the ShaderCache
 * hard links with an injected link function where another volume is needed. No Unity editor and no admin right.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import fragment from '../harness/config-schemas/unity-cache.mjs';
import { loadFragments, validateConfig } from '../harness/config-registry.mjs';
import { cacheConfig, dedupLibrary, gcStore, linkTypeFor, lockOf, releaseLibrary, shareLibrary } from '../harness/engines/unity/cache-dedup.mjs';

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unity-dedup-')));
const DAY = 86400000;
const results = [];
function check(id, fn) {
  let r;
  try { r = fn(); } catch (e) { r = { ok: false, detail: `THREW: ${e?.stack || e}` }; }
  results.push(Boolean(r.ok));
  console.log(r.ok ? `PASS ${id}: ${r.note || 'ok'}` : `FAIL ${id}: ${r.note || ''} -> ${String(r.detail).slice(0, 900)}`);
}
async function checkAsync(id, fn) { const r = await fn(); check(id, () => r); }

const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const lockText = (version) => JSON.stringify({ dependencies: {
  'com.a': { version, depth: 0, source: 'registry' }, 'com.unity.modules.ui': { version: '1.0.0', source: 'builtin' } } }, null, 2);
const addPackage = (dir, version) => {
  write(dir, `Library/PackageCache/com.a@${version}/package.json`, JSON.stringify({ name: 'com.a', version }));
  write(dir, `Library/PackageCache/com.a@${version}/Runtime/A.cs`, `// ${version}\n`);
};
/** A project folder; packages: does it have its own PackageCache? */
function project(root, name, { version = '1.0.0', packages = true } = {}) {
  const dir = path.join(root, name);
  write(dir, 'Packages/packages-lock.json', lockText(version));
  write(dir, 'ProjectSettings/ProjectVersion.txt', 'm_EditorVersion: 6000.3.1f1\n');
  write(dir, 'Library/ArtifactDB', name);
  if (packages) addPackage(dir, version);
  return dir;
}
const ON = { engines: { unity: { cache: { dedupPackageCache: true } } } };
const studio = (name) => {
  const root = path.join(TMP, name);
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify(ON)); // the key is off until a studio turns it on
  return root;
};
const roomy = () => ({ bavail: 500, bsize: 1024 ** 3, blocks: 1000 });
const dedup = (root, worktree, o = {}) => dedupLibrary({ root, worktree, ...o, deps: { statfs: roomy, ...o.deps } });
const cacheOf = (dir) => path.join(dir, 'Library', 'PackageCache');
const linked = (dir) => { const s = fs.lstatSync(cacheOf(dir), { throwIfNoEntry: false }); return Boolean(s?.isSymbolicLink()); };
const source = (dir, version = '1.0.0') => path.join(cacheOf(dir), `com.a@${version}`, 'Runtime', 'A.cs');

check('CD-01 a junction on Windows, never a dir symlink; a plain dir symlink elsewhere, and the link call gets that type', () => {
  const root = studio('type');
  const types = [];
  const r = dedup(root, project(root, 'a'), { deps: { symlink: (t, p, type) => { types.push(type); fs.symlinkSync(t, p, type); } } });
  return { ok: linkTypeFor('win32') === 'junction' && linkTypeFor('linux') === 'dir' && linkTypeFor('darwin') === 'dir'
    && r.ok && types.length === 1 && types[0] === linkTypeFor(), detail: JSON.stringify({ r, types }) };
});
check('CD-02 two copies with one lock file share one read-only store entry; the rest of Library stays their own', () => {
  const root = studio('two');
  const a = project(root, 'a'); const b = project(root, 'b');
  const ra = dedup(root, a); const rb = dedup(root, b); const again = dedup(root, a);
  const inode = (d) => fs.statSync(source(d)).ino;
  const mode = fs.statSync(source(a)).mode & 0o222;
  return { ok: ra.status === 'linked' && ra.populated && rb.status === 'linked' && !rb.populated && again.status === 'already' && linked(a) && linked(b)
    && inode(a) === inode(b) && mode === 0 && fs.readFileSync(path.join(b, 'Library', 'ArtifactDB'), 'utf8') === 'b'
    && fs.readdirSync(path.join(a, 'Library')).sort().join() === 'ArtifactDB,PackageCache', detail: JSON.stringify({ ra, rb, again, mode }) };
});
check('CD-03 release and a recursive delete of a copy keep the store and the other copy; a delete without release does too', () => {
  const root = studio('remove');
  const [a, b, c] = ['a', 'b', 'c'].map((n) => project(root, n));
  const r = [a, b, c].map((d) => dedup(root, d));
  const rel = releaseLibrary({ root, worktree: a });
  const gone = !fs.existsSync(cacheOf(a));
  fs.rmSync(a, { recursive: true, force: true });
  fs.rmSync(b, { recursive: true, force: true });
  const record = JSON.parse(fs.readFileSync(path.join(r[0].entry, 'entry.json'), 'utf8'));
  return { ok: rel.ok && rel.released && gone && fs.readFileSync(source(c), 'utf8') === '// 1.0.0\n' && !record.links.includes(cacheOf(a)),
    detail: JSON.stringify({ r, rel, record }) };
});
check('CD-04 another lock file is another entry: the old link goes at once, the old entry is untouched', () => {
  const root = studio('lock');
  const a = project(root, 'a'); const b = project(root, 'b');
  const first = dedup(root, a); dedup(root, b);
  write(a, 'Packages/packages-lock.json', lockText('2.0.0'));
  const changed = dedup(root, a);
  const unlinked = !linked(a);
  addPackage(a, '2.0.0');
  const second = dedup(root, a);
  return { ok: changed.ok && changed.status === 'skipped' && unlinked && second.status === 'linked' && second.entry !== first.entry
    && fs.readFileSync(source(a, '2.0.0'), 'utf8') === '// 2.0.0\n' && fs.readFileSync(source(b), 'utf8') === '// 1.0.0\n',
  detail: JSON.stringify({ first, changed, second }) };
});
check('CD-05 the lock hash ignores line endings; a cache that is not what the lock file says is not stored', () => {
  const root = studio('stale');
  const a = project(root, 'a'); const crlf = project(root, 'b');
  write(crlf, 'Packages/packages-lock.json', lockText('1.0.0').replace(/\n/g, '\r\n'));
  const old = project(root, 'c', { packages: false });
  addPackage(old, '0.9.0');
  const r = dedup(root, old);
  return { ok: lockOf(a).hash === lockOf(crlf).hash && /^[0-9a-f]{64}$/.test(lockOf(a).hash) && r.status === 'skipped' && !linked(old) && fs.existsSync(source(old, '0.9.0')),
    detail: JSON.stringify(r) };
});
check('CD-06 only the packages of the lock file are stored; a store entry whose folders changed is not linked again', () => {
  const root = studio('damage');
  const a = project(root, 'a'); const b = project(root, 'b');
  write(a, 'Library/PackageCache/com.stray@1/package.json', JSON.stringify({ name: 'com.stray', version: '1.0.0' }));
  const r = dedup(root, a);
  const stored = fs.readdirSync(cacheOf(a)).join();
  fs.chmodSync(path.join(r.entry, 'PackageCache'), 0o755);
  write(r.entry, 'PackageCache/com.new@1/package.json', '{}');
  const bad = dedup(root, b);
  return { ok: r.ok && stored === 'com.a@1.0.0' && !bad.ok && /changed since/.test(bad.why) && !linked(b) && fs.existsSync(source(b)), detail: JSON.stringify({ r, stored, bad }) };
});
check('CD-07 unknown free disk refuses, so does too little for the copy; the project keeps its own cache', () => {
  const root = studio('disk');
  const a = project(root, 'a');
  const unknown = dedup(root, a, { deps: { statfs: () => { throw new Error('no'); } } });
  const short = dedup(root, a, { deps: { statfs: () => ({ bavail: 1, bsize: 1024 ** 3, blocks: 1000 }) } });
  return { ok: !unknown.ok && /unknown/.test(unknown.why) && !short.ok && !linked(a) && fs.existsSync(source(a)), detail: JSON.stringify({ unknown, short }) };
});
check('CD-08 a link that cannot be made puts the project\'s own folder back', () => {
  const root = studio('eperm');
  const a = project(root, 'a');
  const r = dedup(root, a, { deps: { symlink: () => { throw Object.assign(new Error('not permitted'), { code: 'EPERM' }); } } });
  return { ok: !r.ok && /EPERM/.test(r.why) && !linked(a) && fs.existsSync(source(a)) && fs.readdirSync(path.join(a, 'Library')).length === 2, detail: JSON.stringify(r) };
});
check('CD-09 not touched: an open project, an engine gate, a linked Library, a copy with no Library yet', () => {
  const root = studio('guards');
  const [open, gate, a] = ['open', 'gate', 'a'].map((n) => project(root, n));
  write(open, 'Temp/UnityLockfile', '');
  write(root, 'studio/game.json', JSON.stringify({ engines: { unity: { gateWorktree: gate, cache: { dedupPackageCache: true } } } }));
  const lib = project(root, 'lib'); fs.rmSync(path.join(lib, 'Library'), { recursive: true });
  const fresh = dedup(root, lib);
  const none = !fs.existsSync(path.join(lib, 'Library'));
  fs.symlinkSync(path.join(a, 'Library'), path.join(lib, 'Library'), linkTypeFor());
  const r = [open, gate, lib].map((d) => dedup(root, d));
  return { ok: !r[0].ok && r[1].status === 'skipped' && /gate/.test(r[1].why) && !r[2].ok && fresh.status === 'skipped' && none && ![open, gate, a].some(linked), detail: JSON.stringify({ r, fresh }) };
});
check('CD-10 garbage collection needs both: no copy links to it, and it is older than storeMaxAgeDays', () => {
  const root = studio('gc');
  const a = project(root, 'a');
  const { entry } = dedup(root, a);
  const late = Date.now() + 30 * DAY;
  const live = gcStore({ root, now: late });
  releaseLibrary({ root, worktree: a });
  const young = gcStore({ root, now: late + DAY });
  const short = gcStore({ root, now: late + DAY, cfg: { storeMaxAgeDays: 0.5 }, dryRun: true });
  const stays = fs.existsSync(entry);
  const old = gcStore({ root, now: late + 40 * DAY });
  return { ok: live.kept.length === 1 && young.kept.length === 1 && short.removed.length === 1 && stays && old.removed[0] === entry && !fs.existsSync(entry),
    detail: JSON.stringify({ live, young, short, old }) };
});
check('CD-11 an entry whose record is unreadable is kept; its dangling link in a copy is replaced', () => {
  const root = studio('record');
  const a = project(root, 'a');
  const { entry } = dedup(root, a);
  fs.writeFileSync(path.join(entry, 'entry.json'), '{');
  const kept = gcStore({ root, now: Date.now() + 99 * DAY });
  fs.chmodSync(path.join(entry, 'PackageCache'), 0o755);
  fs.renameSync(entry, path.join(root, 'moved'));
  const r = dedup(root, a);
  return { ok: kept.kept.length === 1 && !kept.removed.length && r.ok && r.status === 'skipped' && !linked(a), detail: JSON.stringify({ kept, r }) };
});
check('CD-12 shaders: off by default; on, a file is hard-linked; EXDEV falls back to copies with a reason', () => {
  const root = studio('shaders');
  const [a, b, c] = ['a', 'b', 'c'].map((n) => project(root, n));
  write(a, 'Library/ShaderCache/0/one.bin', 'one'); write(a, 'Library/ShaderCache/1/two.bin', 'two');
  const off = dedup(root, a);
  const cfg = { hardlinkShaderCache: true };
  const stored = dedup(root, a, { cfg });
  const hard = dedup(root, b, { cfg });
  let calls = 0;
  const far = dedup(root, c, { cfg, deps: { link: () => { calls += 1; throw Object.assign(new Error('x'), { code: 'EXDEV' }); } } });
  const file = (d) => path.join(d, 'Library', 'ShaderCache', '0', 'one.bin');
  return { ok: off.shaders === undefined && stored.shaders.status === 'stored' && hard.shaders.linked === 2 && fs.statSync(file(b)).nlink === 2
    && fs.statSync(file(a)).nlink === 1 && far.ok && far.shaders.copied === 2 && calls === 1 && /EXDEV/.test(far.why) && fs.statSync(file(c)).nlink === 1
    && fs.readFileSync(file(c), 'utf8') === 'one', detail: JSON.stringify({ off, stored, hard, far, calls }) };
});
check('CD-16 with no key the cache is not shared: a studio turns it on after one proven editor run', () => {
  const root = studio('default-off');
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), '{}');
  const a = project(root, 'a');
  const r = dedup(root, a);
  return { ok: cacheConfig(root).dedupPackageCache === false && !linked(a) && r.status === 'skipped', detail: JSON.stringify(r) };
});
check('CD-13 dedupPackageCache false takes an existing link away', () => {
  const root = studio('off');
  const a = project(root, 'a');
  dedup(root, a);
  write(root, 'studio/game.json', JSON.stringify({ engines: { unity: { cache: { dedupPackageCache: false } } } }));
  const r = dedup(root, a);
  return { ok: r.ok && !linked(a) && cacheConfig(root).dedupPackageCache === false, detail: JSON.stringify(r) };
});
check('CD-15 the call before an editor start shares, says it in one line, and clears an old unlinked entry', () => {
  const root = studio('share');
  write(root, 'studio/game.json', JSON.stringify({ disk: { minFreeGb: 0 }, engines: { unity: { cache: { dedupPackageCache: true, storeMaxAgeDays: 1 } } } }));
  const a = project(root, 'a');
  const first = shareLibrary(a, root, () => {});
  releaseLibrary({ root, worktree: a });
  const file = path.join(first.entry, 'entry.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), usedAt: Date.now() - 3 * DAY }));
  const said = [];
  const second = shareLibrary(project(root, 'b', { version: '2.0.0' }), root, (m) => said.push(m));
  return { ok: first.status === 'linked' && second.status === 'linked' && !fs.existsSync(first.entry) && fs.existsSync(second.entry) && said.length === 2,
    detail: JSON.stringify({ first, second, said }) };
});
await checkAsync('CD-14 the settings fragment loads beside unity-trim and names bad values', async () => {
  const all = await loadFragments();
  const both = ['unity-cache', 'unity-trim'].every((id) => all.some((f) => f.id === id));
  const good = validateConfig({ engines: { unity: { cache: { storeMaxAgeDays: 7, hardlinkShaderCache: true }, trim: {} } } }, all);
  const bad = fragment.validate({ engines: { unity: { cache: { storeMaxAgeDays: -1, dedupPackageCache: 'yes', other: 1 } }, x: { cache: 3 } } });
  return { ok: both && !good.length && bad.length === 4, detail: JSON.stringify({ both, good, bad }) };
});

// Store folders are read-only: opened up again so the temporary tree can go.
for (const e of fs.readdirSync(TMP, { recursive: true, withFileTypes: true })) if (e.isDirectory()) fs.chmodSync(path.join(e.parentPath, e.name), 0o755);
fs.rmSync(TMP, { recursive: true, force: true });
const passed = results.filter(Boolean).length;
console.log(`IDEA-05 verify summary: ${passed}/${results.length} PASS`);
process.exit(passed === results.length ? 0 : 1);
