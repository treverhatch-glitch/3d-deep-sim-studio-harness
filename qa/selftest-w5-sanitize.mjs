// W5 asset pipeline: the deterministic sanitizer (W5-8) and the SHA-256 duplicate check (W5-9), then the asset gate.
// Stand-in sanitizers are .mjs files run with process.execPath; every asset is built by the test under tmpRoot.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const png = (edge, total) => {
  const b = Buffer.alloc(total, 7);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(edge, 16);
  b.writeUInt32BE(edge, 20);
  return b;
};

const STAND_IN = `import fs from 'node:fs';
const [mode, file] = process.argv.slice(2);
fs.writeFileSync(file + '.ran', mode);
if (mode === 'fail') { console.error('boom'); process.exit(3); }
if (mode === 'delete') fs.unlinkSync(file);
if (mode === 'empty') fs.writeFileSync(file, '');
if (mode === 'shrink') {
  const b = Buffer.alloc(1024 * 1024, 9);
  fs.readFileSync(file).copy(b, 0, 0, 24);
  b.writeUInt32BE(1024, 16);
  b.writeUInt32BE(1024, 20);
  fs.writeFileSync(file, b);
}
`;

export async function selftest({ dir, report, tmpRoot }) {
  const load = (rel) => import(pathToFileURL(path.join(dir, 'harness', ...rel.split('/'))).href);
  const gate = await load('asset-gate.mjs');
  const dedup = await load('asset-dedup.mjs');
  const pipe = await load('asset-pipeline.mjs');
  const san = await load('asset-sanitize.mjs');
  const { openStats } = await load('stats/store.mjs');
  const { ingest } = await load('stats/ingest.mjs');
  const script = path.join(tmpRoot, 'stand-in.mjs');
  fs.writeFileSync(script, STAND_IN);
  let n = 0;
  const makeRoot = (assets = {}) => {
    const root = path.join(tmpRoot, `w5s${n++}`);
    fs.mkdirSync(path.join(root, 'studio', 'assets'), { recursive: true });
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), '{"version":"0.0.1"}');
    fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({ assets: { paths: ['assets'], previewRequired: false, ...assets } }));
    return root;
  };
  const addRows = (root, names) => fs.writeFileSync(path.join(root, 'studio', 'assets', 'manifest.json'),
    JSON.stringify({ assets: names.map((f) => ({ file: `assets/${f}`, licence: 'own work' })) }));
  const put = (root, name, buf) => { fs.writeFileSync(path.join(root, 'assets', name), buf); return `assets/${name}`; };
  const rule = (mode) => ({ sanitizer: { rules: [{ match: '\\.png$', cmd: [process.execPath, script, mode] }] } });
  const run = (root, files) => gate.runAssetGate({ root, files, roundTrip: false });
  const texFail = (r) => r.failures.some((f) => f.check === 'texture');

  // ---- W5-8: sanitize then gate
  const r1 = makeRoot(rule('shrink'));
  const f1 = put(r1, 'big.png', png(4096, 3 * 1024 * 1024));
  addRows(r1, ['big.png']);
  const noFix = makeRoot();
  addRows(noFix, ['big.png']);
  put(noFix, 'big.png', png(4096, 3 * 1024 * 1024));
  report('W5-8: with no sanitizer rule the oversized texture fails the gate (the fixture is really over budget)',
    texFail(await run(noFix, ['assets/big.png'])));
  const g1 = await run(r1, [f1]);
  const after = fs.statSync(path.join(r1, f1)).size;
  report('W5-8: the stand-in sanitizer shrinks the oversized asset and the asset gate then passes', g1.status === 'pass' && after === 1024 * 1024,
    JSON.stringify({ status: g1.status, failures: g1.failures, after }));
  for (const backend of ['sqlite', 'jsonl']) {
    const root = r1;
    const store = await openStats(root, { backend });
    await ingest(root, { store, env: {}, backend });
    const row = store.rows('asset_sanitize')[0];
    report(`W5-8: ${backend}: bytes_before, bytes_after and saved_mb of the sanitized file are in the stats store after ingest`,
      Boolean(row) && row.file === f1 && row.bytes_before === 3 * 1024 * 1024 && row.bytes_after === 1024 * 1024 && row.saved_mb === 2.1,
      JSON.stringify(row));
    store.close?.();
    fs.rmSync(path.join(root, '.studio', 'stats.db'), { force: true });
    fs.rmSync(path.join(root, '.studio', 'stats'), { recursive: true, force: true });
    // put the spool back for the next backend (the first ingest drained it)
    if (backend === 'sqlite') {
      fs.mkdirSync(path.join(root, '.studio', 'stats'), { recursive: true });
      fs.writeFileSync(path.join(root, '.studio', 'stats', 'spool-asset_sanitize.jsonl'),
        `${JSON.stringify({ ts: new Date().toISOString(), file: f1, bytes_before: 3 * 1024 * 1024, bytes_after: 1024 * 1024, saved_mb: 2.1, rule: '\\.png$' })}\n`);
      fs.rmSync(path.join(root, '.studio', 'stats-jsonl'), { recursive: true, force: true });
    }
  }
  for (const mode of ['fail', 'noop', 'delete', 'empty']) {
    const root = makeRoot(rule(mode));
    const f = put(root, 'big.png', png(4096, 3 * 1024 * 1024));
    addRows(root, ['big.png']);
    const g = await run(root, [f]);
    report(`W5-8: an unfixable violation (${mode}) still fails closed in the asset gate, with the file intact`,
      g.status === 'fail' && texFail(g) && fs.statSync(path.join(root, f)).size === 3 * 1024 * 1024, JSON.stringify({ s: g.status, f: g.failures }));
  }
  const miss = makeRoot({ sanitizer: { rules: [{ match: '\\.png$', cmd: [path.join(tmpRoot, 'no-such-program-xyz')] }] } });
  put(miss, 'big.png', png(4096, 3 * 1024 * 1024));
  addRows(miss, ['big.png']);
  const gm = await run(miss, ['assets/big.png']);
  report('W5-8: a rule whose command is missing fails closed too', gm.status === 'fail' && texFail(gm), JSON.stringify(gm.failures));
  const off = makeRoot({ sanitizer: false });
  addRows(off, ['big.png']);
  put(off, 'big.png', png(4096, 3 * 1024 * 1024));
  const goff = await run(off, ['assets/big.png']);
  const offRoot = makeRoot({ ...rule('shrink'), sanitizer: false });
  put(offRoot, 'x.png', png(4096, 1000));
  await pipe.assetPipeline({ root: offRoot, files: ['assets/x.png'], cfg: gate.assetConfig(offRoot) });
  report('W5-8: with assets.sanitizer false no command runs', goff.status === 'fail' && !fs.existsSync(path.join(offRoot, 'assets', 'x.png.ran')));
  const direct = san.sanitizeAssets({ files: ['../outside.png'], rules: [{ match: '.', cmd: [process.execPath, script, 'shrink'] }], root: path.join(tmpRoot, 'w5s1') });
  report('W5-8: a path outside the studio folder is refused', direct.ok === false && !fs.existsSync(path.join(tmpRoot, 'outside.png.ran')), JSON.stringify(direct));
  const notes = [];
  const bad = san.sanitizeAssets({ files: ['assets/big.png'], rules: [{ match: '(', cmd: ['x'] }], root: r1, note: (m) => notes.push(m) });
  report('W5-8: a rule with an invalid regex is reported once and skipped', bad.ok && notes.length === 1, JSON.stringify(notes));

  // ---- W5-9: duplicates
  report('W5-9: the hashed extensions cover every model and image extension the asset gate knows',
    [...gate.MODEL_EXT, ...gate.IMAGE_EXT].every((x) => dedup.BINARY_EXTS.includes(x)));
  const d = makeRoot({});
  const body = png(512, 5000);
  const a = put(d, 'a.png', body);
  const idx = path.join(d, '.studio', 'asset-hashes.json');
  const first = dedup.checkAssetDedup({ addedFiles: [a], root: d, indexPath: idx, allowlist: [] });
  const c = put(d, 'copy.png', body);
  const second = dedup.checkAssetDedup({ addedFiles: [c], root: d, indexPath: idx, allowlist: [] });
  report('W5-9: a byte-identical copy at a new path is rejected and the message names the canonical path',
    first.ok && !second.ok && second.dups[0].duplicateOf === a && second.dups[0].file === c, JSON.stringify(second.dups));
  const gd = await run(d, [a, c]);
  const dupFail = gd.failures.find((f) => f.check === 'duplicate');
  report('W5-9: the asset gate carries the duplicate as a failure naming file and existing path',
    gd.status === 'fail' && dupFail?.file === c && dupFail.why.includes(a), JSON.stringify(gd.failures.map((f) => [f.check, f.file])));
  report('W5-9: an allowlisted path passes',
    dedup.checkAssetDedup({ addedFiles: [c], root: d, indexPath: idx, allowlist: ['copy\\.png$'] }).ok);
  const notesA = [];
  report('W5-9: an invalid allowlist pattern is reported and ignored (the duplicate still fails)',
    !dedup.checkAssetDedup({ addedFiles: [c], root: d, indexPath: idx, allowlist: ['('], note: (m) => notesA.push(m) }).ok && notesA.length === 1);
  let reads = 0;
  const counting = { hashFile: (abs) => { reads++; return dedup.hashFile(abs); } };
  const e = makeRoot({});
  const x = put(e, 'x.png', png(64, 3000));
  const eidx = path.join(e, '.studio', 'asset-hashes.json');
  dedup.checkAssetDedup({ addedFiles: [x], root: e, indexPath: eidx, deps: counting });
  const afterFirst = reads;
  dedup.checkAssetDedup({ addedFiles: [x], root: e, indexPath: eidx, deps: counting });
  report('W5-9: an unchanged file (same size and mtime) is not hashed again on the second run', afterFirst === 1 && reads === 1, `reads ${reads}`);
  const y = put(e, 'y.png', png(64, 3000));
  const twins = dedup.checkAssetDedup({ addedFiles: [y], root: e, indexPath: eidx });
  report('W5-9: a changed or new file is hashed and compared', !twins.ok && twins.dups[0].duplicateOf === x);
  fs.rmSync(path.join(e, y));
  fs.renameSync(path.join(e, x), path.join(e, 'assets', 'moved.png'));
  const moved = dedup.checkAssetDedup({ addedFiles: ['assets/moved.png'], root: e, indexPath: eidx });
  const stored = JSON.parse(fs.readFileSync(eidx, 'utf8'));
  report('W5-9: a renamed file (old path gone) passes and the index follows it',
    moved.ok && Object.values(stored).length === 1 && Object.values(stored)[0].path === 'assets/moved.png', JSON.stringify(stored));
  const g2 = makeRoot({});
  put(g2, 'p.png', png(64, 3000));
  put(g2, 'q.png', png(64, 3000));
  const both = dedup.checkAssetDedup({ addedFiles: ['assets/p.png', 'assets/q.png'], root: g2, indexPath: path.join(g2, '.studio', 'h.json') });
  report('W5-9: two new files with identical bytes in one hand-in: the second is the duplicate of the first',
    !both.ok && both.dups.length === 1 && both.dups[0].file === 'assets/q.png' && both.dups[0].duplicateOf === 'assets/p.png', JSON.stringify(both.dups));
  report('W5-9: the index is not written when the check fails', !fs.existsSync(path.join(g2, '.studio', 'h.json')));
  const off2 = makeRoot({ dedup: false });
  put(off2, 'a.png', png(64, 3000));
  put(off2, 'b.png', png(64, 3000));
  const po = await pipe.assetPipeline({ root: off2, files: ['assets/a.png', 'assets/b.png'], cfg: gate.assetConfig(off2) });
  report('W5-9: assets.dedup false turns the check off', po.ok && po.dups.length === 0 && !fs.existsSync(path.join(off2, '.studio', 'asset-hashes.json')));
  const big = path.join(tmpRoot, 'sparse.bin.png');
  fs.closeSync(fs.openSync(big, 'w'));
  fs.truncateSync(big, 64 * 1024 * 1024);
  const rss0 = process.memoryUsage().rss;
  let peak = 0;
  const h = dedup.hashFile(big);
  peak = process.memoryUsage().rss - rss0;
  report('W5-9: a 64 MB sparse file hashes without loading it whole (RSS growth under 20 MB)', /^[0-9a-f]{64}$/.test(h) && peak < 20 * 1024 * 1024,
    `growth ${(peak / 1048576).toFixed(1)} MB`);
}
