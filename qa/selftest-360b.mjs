/**
 * qa/selftest-360b.mjs — 3.60 (b): the 3D asset factory and the vault.
 * b1 the pivot, LOD and collider checks fail on GLBs built wrong and pass on one built right (fixtures written here).
 * b2 `asset make` stops at the first failing step with its fix line (a stand-in normaliser, a node script, stands in
 * for Blender: it is never proof that Blender ran). b3 the vault: add refuses an asset the ledger does not show
 * approved; find in two word orders; use writes the ledger row with the vault id; verify fails on a changed byte.
 * b4 make stops on a vault hit and goes on with --new; the search is in the round's record both times.
 * b5 the provider table has one entry; an unknown provider is refused by name.
 * b6 three sabotaged assets: a Z-up mesh with a NaN vertex and a raised pivot; an 80,000-triangle GLB with a 4096
 * texture and no ledger row; a clean cube named as another asset reaches the review, compare sheet attached, and is
 * NOT approved.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { guardOf, out, pinnedMachine } from './kit.mjs';

export async function selftest360B({ dir, run, report, tmpRoot }) {
  const guard = guardOf(report);
  const T = path.join(tmpRoot, `s360b-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const events = path.join(dir, '.studio', 'events-360b.jsonl');
  const base = { ...pinnedMachine(), STUDIO_HEAVY_SLOTS: '1', STUDIO_HEAVY_HELD: '', STUDIO_LOCK_OWNER: '', STUDIO_AGENT: '',
    STUDIO_ROLE: '', STUDIO_GAME: '', STUDIO_TRAIN: 'off', STUDIO_GATE_CHANGED: '', STUDIO_REFILL_WAKE: 'off',
    STUDIO_WATCHDOG: 'off', STUDIO_MAIN_ROOT: '', npm_lifecycle_event: '', AGENT_EVENTS_FILE: events, CLAUDECODE: '',
    AI_AGENT: '', CODEX_SANDBOX: '', GEMINI_CLI: '' };
  const w = (rel, data) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return rel; };
  const rj = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8')); } catch { return null; } };
  const { encodePng } = await import(pathToFileURL(path.join(dir, 'harness', 'png.mjs')).href);

  // ---------- fixtures (written here, no binary files in the repo) ----------
  const box = (wd, h, l, { y0 = 0, cx = 0, cz = 0, zUp = false } = {}) => {
    const v = [];
    for (let k = 0; k < 8; k++) v.push([cx + (k & 1 ? wd / 2 : -wd / 2), y0 + (k & 2 ? h : 0), cz + (k & 4 ? l / 2 : -l / 2)]);
    return zUp ? v.map(([x, y, z]) => [x, z - cz + l / 2 + y0, y - y0 - h / 2 + cz]) : v;
  };
  const pngHeader = (wd, h) => { const b = Buffer.alloc(33); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(wd, 16); b.writeUInt32BE(h, 20); b[24] = 8; b[25] = 6; return b; };
  /** A binary glTF: meshes [{ name, verts, tris }], socket nodes { name: [x,y,z] }, materials, one image { w, h }. */
  const glbOf = ({ meshes = [], sockets = {}, materials = 1, image = null } = {}) => {
    const chunks = []; const bufferViews = []; const accessors = []; const jm = []; const nodes = []; let off = 0;
    const push = (buf) => { const pad = (4 - (buf.length % 4)) % 4; bufferViews.push({ buffer: 0, byteOffset: off, byteLength: buf.length }); chunks.push(buf, Buffer.alloc(pad)); off += buf.length + pad; return bufferViews.length - 1; };
    for (const m of meshes) {
      const pos = Buffer.alloc(m.verts.length * 12);
      m.verts.forEach((v, i) => v.forEach((c, k) => pos.writeFloatLE(c, i * 12 + k * 4)));
      const fin = m.verts.filter((v) => v.every(Number.isFinite));
      const min = [0, 1, 2].map((k) => Math.min(...fin.map((v) => v[k])));
      const max = [0, 1, 2].map((k) => Math.max(...fin.map((v) => v[k])));
      accessors.push({ bufferView: push(pos), componentType: 5126, count: m.verts.length, type: 'VEC3', min, max });
      const idx = Buffer.alloc(m.tris * 12);
      for (let i = 0; i < m.tris * 3; i++) idx.writeUInt32LE(i % m.verts.length, i * 4);
      accessors.push({ bufferView: push(idx), componentType: 5125, count: m.tris * 3, type: 'SCALAR' });
      jm.push({ name: m.name, primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1, material: 0 }] });
      nodes.push({ name: m.name, mesh: jm.length - 1 });
    }
    for (const [n, t] of Object.entries(sockets)) nodes.push({ name: n, translation: t });
    const json = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes: jm, accessors, bufferViews,
      materials: Array.from({ length: materials }, (_, i) => ({ name: `mat${i}` })) };
    if (image) { json.images = [{ bufferView: push(pngHeader(image.w, image.h)), mimeType: 'image/png', name: 'tex' }]; json.textures = [{ source: 0 }]; }
    json.buffers = [{ byteLength: off }];
    let js = Buffer.from(JSON.stringify(json));
    js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
    const bin = Buffer.concat(chunks);
    const head = Buffer.alloc(12); head.write('glTF', 0, 'latin1'); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
    const ch = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, data]); };
    return Buffer.concat([head, ch(0x4e4f534a, js), ch(0x004e4942, bin)]);
  };
  const preview = (rect = { x: 150, y: 120, w: 210, h: 280, c: [180, 180, 180] }) => {
    const size = 512; const rgba = Buffer.alloc(size * size * 4);
    for (let i = 0; i < size * size; i++) { rgba[i * 4] = 30; rgba[i * 4 + 1] = 32; rgba[i * 4 + 2] = 36; rgba[i * 4 + 3] = 255; }
    if (rect) for (let y = rect.y; y < rect.y + rect.h; y++) for (let x = rect.x; x < rect.x + rect.w; x++) { const i = (y * size + x) * 4; rgba[i] = rect.c[0]; rgba[i + 1] = rect.c[1]; rgba[i + 2] = rect.c[2]; }
    return encodePng({ width: size, height: size, rgba });
  };
  const specOf = (id, more = {}) => ({ id, category: 'prop', style: 'default', dimsMeters: { width: 1, height: 1, length: 1, tolerancePct: 5 },
    pivot: 'bottom_center_y0', forwardAxis: '+Z', upAxis: '+Y', budgets: { lod0MaxTris: 500, lod1MaxTris: 200, maxTexSize: 1024, maxMaterials: 2 },
    sockets: {}, collider: 'convex_hull_UCX', ...more });
  const goodCube = (id) => glbOf({ meshes: [{ name: id, verts: box(1, 1, 1), tris: 12 }, { name: `${id}_LOD1`, verts: box(1, 1, 1), tris: 12 }, { name: `UCX_${id}`, verts: box(1, 1, 1), tris: 12 }] });

  const gameJson = path.join(dir, 'studio', 'game.json');
  const gameBefore = fs.existsSync(gameJson) ? JSON.parse(fs.readFileSync(gameJson, 'utf8')) : {};
  fs.writeFileSync(gameJson, JSON.stringify({ ...gameBefore, assets: { paths: ['assets'] } }, null, 2));
  const vaultDir = path.join(T, 'vault');
  w('studio/vault.json', JSON.stringify({ folder: vaultDir, hitLine: 0.6 }, null, 2));
  const manifestRel = 'studio/assets/manifest.json';
  const addRow = (row) => { const m = rj(manifestRel) || { assets: [] }; m.assets.push(row); w(manifestRel, JSON.stringify(m, null, 2)); };
  const gate = (files) => {
    const r = run(dir, `node harness/asset-gate.mjs --json --no-round-trip --files ${files.join(',')}`, base);
    let j = null;
    try { j = JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch {}
    return { code: r.status, j, text: out(r) };
  };
  const failsOn = (g, check) => g.j?.failures?.find((f) => f.check === check && /\S/.test(f.why || '') && /\S/.test(f.fix || '')) || null;
  const placed = (folder, id, data, spec) => {
    const rel = w(`assets/${folder}/${id}.glb`, data);
    if (spec) w(`assets/${folder}/${id}.asset-spec.json`, JSON.stringify(spec));
    for (const v of ['front', '34', 'top']) w(`assets/${folder}/${id}.preview-${v}.png`, preview());
    return rel;
  };

  // ---------- b1: pivot, LODs, collider ----------
  await guard('3.60 (b1): the pivot, LOD and collider checks fail on GLBs built wrong, each with a fix line, and pass on one built right', async () => {
    const raised = placed('b1', 'raised', glbOf({ meshes: [{ name: 'raised', verts: box(1, 1, 1, { y0: 0.4 }), tris: 12 }, { name: 'raised_LOD1', verts: box(1, 1, 1, { y0: 0.4 }), tris: 12 }, { name: 'UCX_raised', verts: box(1, 1, 1, { y0: 0.4 }), tris: 12 }] }), specOf('raised', { dimsMeters: { width: 1, height: 1, length: 1, tolerancePct: 5 } }));
    const nolod = placed('b1', 'nolod', glbOf({ meshes: [{ name: 'nolod', verts: box(1, 1, 1), tris: 12 }, { name: 'UCX_nolod', verts: box(1, 1, 1), tris: 12 }] }), specOf('nolod'));
    const fatlod = placed('b1', 'fatlod', glbOf({ meshes: [{ name: 'fatlod', verts: box(1, 1, 1), tris: 12 }, { name: 'fatlod_LOD1', verts: box(1, 1, 1), tris: 300 }, { name: 'UCX_fatlod', verts: box(1, 1, 1), tris: 12 }] }), specOf('fatlod'));
    const nocol = placed('b1', 'nocol', glbOf({ meshes: [{ name: 'nocol', verts: box(1, 1, 1), tris: 12 }, { name: 'nocol_LOD1', verts: box(1, 1, 1), tris: 12 }] }), specOf('nocol'));
    const right = placed('b1', 'right', goodCube('right'), specOf('right'));
    for (const r of [raised, nolod, fatlod, nocol, right]) addRow({ id: `A-${path.basename(r)}`, file: r, use: 'game', licence: 'own work' });
    const g = { raised: gate([raised]), nolod: gate([nolod]), fatlod: gate([fatlod]), nocol: gate([nocol]), right: gate([right]) };
    const ok = failsOn(g.raised, 'pivot') && /0\.4/.test(failsOn(g.raised, 'pivot').why) && failsOn(g.nolod, 'lods') && /LOD1/.test(failsOn(g.nolod, 'lods').why)
      && failsOn(g.fatlod, 'lods') && /300/.test(failsOn(g.fatlod, 'lods').why) && failsOn(g.nocol, 'collider') && g.right.code === 0 && g.right.j?.status === 'pass'
      && !failsOn(g.nolod, 'pivot') && !failsOn(g.raised, 'collider');
    return [ok, JSON.stringify(Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v.j?.failures?.map((f) => `${f.check}: ${f.why}`) || v.text.slice(-400)])))];
  });

  // ---------- the stand-in normaliser (a node script standing in for Blender; never proof that Blender ran) ----------
  const standIn = path.join(T, 'stand-in-normaliser.mjs');
  const modeFile = path.join(T, 'stand-in-mode.json');
  fs.writeFileSync(standIn, [
    "import fs from 'node:fs'; import path from 'node:path';",
    `const mode = JSON.parse(fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8'));`,
    "const a = process.argv.slice(process.argv.indexOf('--') + 1); const arg = (k) => a[a.indexOf(k) + 1];",
    "const outFile = arg('--out'); const stem = outFile.replace(/\\.glb$/, '');",
    "fs.appendFileSync(mode.log, JSON.stringify(a) + '\\n');",
    "if (mode.exit) { console.error('stand-in normaliser: ' + mode.why); process.exit(mode.exit); }",
    "fs.copyFileSync(mode.glb, outFile);",
    "for (const v of ['front', '34', 'top']) fs.copyFileSync(mode.previews[v], stem + '.preview-' + v + '.png');",
    "fs.writeFileSync(stem + '.sanitize.json', JSON.stringify({ standIn: true, after: { triangles: 12 } }));",
  ].join('\n'));
  w('studio/asset-review.json', JSON.stringify({ ...(rj('studio/asset-review.json') || {}), blender: `node ${standIn}`, maxRounds: 5 }, null, 2));
  const fx = (name, data) => { const f = path.join(T, name); fs.writeFileSync(f, data); return f; };
  const goodPrev = fx('good.png', preview());
  const blankPrev = fx('blank.png', preview(null));
  const prevs = (p) => ({ front: p, 34: p, top: p });
  const mode = (m) => fs.writeFileSync(modeFile, JSON.stringify({ log: path.join(T, 'stand-in.log'), previews: prevs(goodPrev), ...m }));
  const srcMesh = fx('src.glb', goodCube('src'));
  const writeSpec = (id, more = {}) => w(`studio/art/specs/${id}.asset-spec.json`, JSON.stringify(specOf(id, more), null, 2));
  const make = (args) => {
    const r = run(dir, `node harness/assets.mjs make ${args} --json`, base);
    let j = null;
    try { j = JSON.parse(String(r.stdout).trim().split('\n').filter((l) => l.startsWith('{')).pop()); } catch {}
    return { code: r.status, j, text: out(r) };
  };
  const designs = () => rj('studio/art/designs.json')?.designs || [];
  const designOf = (title) => designs().filter((d) => d.title === title && d.status !== 'replaced').pop();

  // ---------- b2: make stops at the first failing step ----------
  await guard('3.60 (b2): `asset make` stops at the first failing step (spec, normalise, gate, pictures) with its fix line; a clean one becomes a round', async () => {
    mode({ glb: fx('b2good.glb', goodCube('crate')) });
    const noSpec = make(`crate --from ${srcMesh} --licence "own work" --by art-a`);
    writeSpec('crate');
    mode({ exit: 3, why: 'kill switch: 1 non-finite vertex' });
    const norm = make(`crate --from ${srcMesh} --licence "own work" --by art-a --new "test"`);
    mode({ glb: fx('b2raised.glb', glbOf({ meshes: [{ name: 'crate', verts: box(1, 1, 1, { y0: 0.4 }), tris: 12 }, { name: 'crate_LOD1', verts: box(1, 1, 1, { y0: 0.4 }), tris: 12 }, { name: 'UCX_crate', verts: box(1, 1, 1, { y0: 0.4 }), tris: 12 }] })) });
    const gated = make(`crate --from ${srcMesh} --licence "own work" --by art-a --new "test"`);
    mode({ glb: fx('b2good2.glb', goodCube('crate')), previews: prevs(blankPrev) });
    const pics = make(`crate --from ${srcMesh} --licence "own work" --by art-a --new "test"`);
    const before = designs().length;
    mode({ glb: fx('b2good3.glb', goodCube('crate')) });
    const good = make(`crate --from ${srcMesh} --licence "own work" --by art-a --new "test"`);
    const bundle = gated.j?.bundle ? path.join(dir, gated.j.bundle) : '';
    const geo = bundle ? JSON.parse(fs.readFileSync(path.join(bundle, 'geometry-report.json'), 'utf8')) : null;
    const look = run(dir, 'node harness/assets.mjs look crate', base);
    const ok = noSpec.code !== 0 && noSpec.j?.step === 'spec' && /asset -- spec crate/.test(noSpec.j?.fix || '')
      && norm.code === 1 && norm.j?.step === 'normalise' && /\S/.test(norm.j?.fix || '') && /non-finite/.test(norm.text)
      && gated.code === 1 && gated.j?.step === 'gate' && /pivot/.test(gated.text) && /Fix/.test(gated.text) && geo && Math.abs(geo.minY - 0.4) < 1e-3
      && fs.existsSync(path.join(bundle, 'spec.json')) && fs.existsSync(path.join(bundle, 'preview-compare.png'))
      && pics.code === 1 && pics.j?.step === 'pictures' && /preview-blank/.test(pics.text)
      && before === 0 && good.code === 0 && good.j?.step === 'done' && designOf('crate')?.status === 'proposed'
      && look.status === 0 && /preview-front\.png/.test(out(look)) && /geometry-report\.json/.test(out(look));
    return [ok, JSON.stringify({ noSpec: noSpec.j || noSpec.text.slice(-300), norm: norm.j, gated: gated.j, pics: pics.j, good: good.j || good.text.slice(-600), before, look: out(look).slice(-400) })];
  });

  // ---------- b3: the vault ----------
  const vault = (args) => run(dir, `node harness/vault.mjs ${args}`, base);
  await guard('3.60 (b3): vault add refuses an unapproved asset; find works in two word orders; use writes the ledger row; verify catches a changed byte', async () => {
    const appr = w('assets/approved/props/wooden-barrel.glb', goodCube('wooden-barrel'));
    for (const v of ['front', '34', 'top']) w(`assets/approved/props/wooden-barrel.preview-${v}.png`, preview());
    const loose = w('assets/approved/props/loose-rock.glb', goodCube('loose-rock'));
    const pend = w('assets/staging/props/pending-lamp.glb', goodCube('pending-lamp'));
    addRow({ id: 'A-900', file: pend, use: 'game', licence: 'own work', pending: true });
    const crypto = await import('node:crypto');
    addRow({ id: 'A-901', file: appr, use: 'game', licence: 'own work (made in this studio)', declaredBy: 'hatch', design: 'D-090', sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, appr))).digest('hex') });
    const noRow = vault(`add ${loose} --name loose-rock --tags rock --by art-a`);
    const pending = vault(`add ${pend} --name pending-lamp --tags lamp --by art-a`);
    const added = vault(`add ${appr} --name wooden-barrel --tags "wood,barrel,prop" --by art-a`);
    const m = JSON.parse(fs.readFileSync(path.join(vaultDir, 'vault-manifest.json'), 'utf8'));
    const id = m.assets?.[0]?.id;
    const f1 = vault('find "wooden barrel" --json');
    const f2 = vault('find "barrel wood" --json');
    const top = (r) => { try { return JSON.parse(String(r.stdout).trim().split('\n').pop())[0]?.id; } catch { return null; } };
    const used = vault(`use ${id} --as assets/approved/game2/barrel.glb --by art-b`);
    const row = (rj(manifestRel)?.assets || []).find((a) => a.file === 'assets/approved/game2/barrel.glb');
    const v1 = vault('verify');
    const vf = path.join(vaultDir, m.assets[0].files[0].file);
    const b = fs.readFileSync(vf); b[b.length - 1] ^= 0xff; fs.writeFileSync(vf, b);
    const v2 = vault('verify');
    b[b.length - 1] ^= 0xff; fs.writeFileSync(vf, b);
    const ok = noRow.status !== 0 && /approved/i.test(out(noRow)) && pending.status !== 0 && /approved/i.test(out(pending)) && added.status === 0 && id
      && m.assets[0].previews?.length === 3 && top(f1) === id && top(f2) === id && used.status === 0 && row?.vault === id
      && fs.existsSync(path.join(dir, 'assets/approved/game2/barrel.preview-front.png')) && v1.status === 0 && v2.status !== 0 && /sha256|changed/i.test(out(v2));
    return [ok, JSON.stringify({ noRow: out(noRow).slice(-200), pending: out(pending).slice(-200), added: out(added).slice(-300), f1: f1.stdout, f2: f2.stdout, used: out(used).slice(-300), row, v1: out(v1).slice(-200), v2: out(v2).slice(-200) })];
  });

  // ---------- b4: search before make ----------
  await guard('3.60 (b4): make stops on a vault hit and prints `use <id>`; with --new it goes on; the search is in the round\'s record both times', async () => {
    writeSpec('barrel-wood');
    mode({ glb: fx('b4.glb', goodCube('barrel-wood')) });
    const log = path.join(T, 'stand-in.log');
    const ran = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0);
    const n0 = ran();
    const hit = make(`barrel-wood --from ${srcMesh} --tags prop --licence "own work" --by art-c`);
    const n1 = ran();
    const rec1 = rj('studio/art/factory/barrel-wood.json');
    const goOn = make(`barrel-wood --from ${srcMesh} --tags prop --licence "own work" --new "needs a broken lid" --by art-c`);
    const rec2 = rj('studio/art/factory/barrel-wood.json');
    const r1 = rec1?.rounds?.[0]; const r2 = rec2?.rounds?.[1];
    const ok = hit.code === 1 && hit.j?.step === 'vault' && /npm run vault -- use V-\d+/.test(hit.text) && n1 === n0
      && r1?.search?.decision === 'stopped' && r1.search.hits?.length > 0 && goOn.code === 0 && r2?.search?.decision === 'new'
      && /broken lid/.test(r2.search.why) && designOf('barrel-wood')?.search?.decision === 'new';
    return [ok, JSON.stringify({ hit: hit.j || hit.text.slice(-300), goOn: goOn.j || goOn.text.slice(-500), rec2, n0, n1 })];
  });

  // ---------- b5: the provider seam ----------
  await guard('3.60 (b5): the provider table has one entry (a Blender script) and an unknown provider is refused by name', async () => {
    const f = await import(pathToFileURL(path.join(dir, 'harness', 'asset-factory.mjs')).href);
    const r = make(`crate --from ${srcMesh} --provider meshmaker --licence "own work" --by art-a`);
    const ok = Object.keys(f.PROVIDERS).length === 1 && f.PROVIDERS['blender-script'] && r.code === 2 && /meshmaker/.test(r.text) && /blender-script/.test(r.text);
    return [ok, JSON.stringify({ keys: Object.keys(f.PROVIDERS || {}), r: r.text.slice(-300) })];
  });

  // ---------- b6: three sabotaged assets ----------
  await guard('3.60 (b6): a Z-up mesh with a NaN vertex and a raised pivot fails the Node kill switches with all three named', async () => {
    const clean = box(1, 2, 0.5, { zUp: true, y0: 0.4 });
    const v = [...clean, [Number.NaN, 0.5, 0]];
    const rel = placed('b6', 'tall', glbOf({ meshes: [{ name: 'tall', verts: v, tris: 12 }, { name: 'tall_LOD1', verts: clean, tris: 12 }, { name: 'UCX_tall', verts: clean, tris: 12 }] }), specOf('tall', { dimsMeters: { width: 1, height: 2, length: 0.5, tolerancePct: 5 } }));
    addRow({ id: 'A-950', file: rel, use: 'game', licence: 'own work' });
    const g = gate([rel]);
    const nf = failsOn(g, 'nonfinite'); const ax = failsOn(g, 'axis'); const pv = failsOn(g, 'pivot'); const dm = failsOn(g, 'dims');
    const ok = g.code === 1 && nf && /\b1\b/.test(nf.why) && ax && /Z-up|z/.test(ax.why) && pv && /0\.4/.test(pv.why) && dm && /height [\d.]+ m, spec 2 m \+\/- 5 ?%/.test(dm.why);
    return [ok, JSON.stringify(g.j?.failures?.map((f) => `${f.check}: ${f.why}`) || g.text.slice(-500))];
  });
  await guard('3.60 (b6): an 80,000-triangle GLB with a 4096 texture and no ledger row fails the gate on each', async () => {
    const rel = placed('b6', 'heavy', glbOf({ meshes: [{ name: 'heavy', verts: box(1, 1, 1), tris: 80000 }], image: { w: 4096, h: 4096 } }), null);
    const g = gate([rel]);
    const ok = g.code === 1 && failsOn(g, 'triangles') && /80000/.test(failsOn(g, 'triangles').why) && failsOn(g, 'texture') && /4096/.test(failsOn(g, 'texture').why) && failsOn(g, 'licence');
    return [ok, JSON.stringify(g.j?.failures?.map((f) => `${f.check}: ${f.why}`) || g.text.slice(-500))];
  });
  await guard('3.60 (b6): a clean grey cube named as another asset passes geometry, reaches the review with the compare sheet and a review task, and is NOT approved', async () => {
    writeSpec('lamp-post');
    const ref = fx('ref-lamp.png', preview({ x: 236, y: 40, w: 40, h: 430, c: [60, 60, 70] }));
    mode({ glb: fx('b6cube.glb', goodCube('lamp-post')) });
    const r = make(`lamp-post --from ${srcMesh} --ref ${ref} --licence "own work" --new "test" --by art-d`);
    const d = designOf('lamp-post');
    const reqs = fs.existsSync(path.join(dir, '.studio/asset-reviews')) ? fs.readdirSync(path.join(dir, '.studio/asset-reviews')) : [];
    const md = reqs.find((f) => /lamp-post.*\.md$/.test(f));
    const text = md ? fs.readFileSync(path.join(dir, '.studio/asset-reviews', md), 'utf8') : '';
    const sheet = (text.match(/(\S+preview-compare\.png)/) || [])[1] || '';
    const board = fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8');
    const row = (rj(manifestRel)?.assets || []).find((a) => /lamp-post\.glb$/.test(a.file));
    const recJ = reqs.find((f) => /lamp-post.*\.json$/.test(f));
    const rec = recJ ? JSON.parse(fs.readFileSync(path.join(dir, '.studio/asset-reviews', recJ), 'utf8')) : null;
    const ok = r.code === 0 && d?.status === 'proposed' && !d.decidedBy && /ref-lamp\.png|refs/.test(text) && sheet && fs.existsSync(path.isAbsolute(sheet) ? sheet : path.join(dir, sheet))
      && /Review asset [^\n]*lamp-post/.test(board) && rec && rec.verdict === null && row && row.pending === true && !/approved\//.test(row.file)
      && row.provenance?.provider && Number(row.triangles) > 0 && row.sizeM;
    return [ok, JSON.stringify({ r: r.j || r.text.slice(-600), d, reqs, row, rec: rec && { verdict: rec.verdict, task: rec.reviewTask }, sheet })];
  });
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}
