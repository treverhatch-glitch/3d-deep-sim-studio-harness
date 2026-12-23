#!/usr/bin/env node
/**
 * qa/verify-v4-14-studio-packages.mjs — reuse between games: the versioned package of the template's modules
 * (harness/studio-packages.mjs, studio/packages/) and another game's stamped asset taken over by its SHA-256
 * (harness/pipelines/asset/library.mjs). Each rule is broken in a temp copy and named. Nothing here compiles C#: a check
 * whose id has "structure" reads it as text.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reuseAsset, stampAsset } from '../harness/asset-catalog.mjs';
import { sha256File, sha256Hex, walkFiles } from '../harness/helpers.mjs';
import { catalogGate, catalogOfChange, libraryText, readCatalog, verifyCatalog } from '../harness/pipelines/asset/catalog.mjs';
import { findShared } from '../harness/pipelines/asset/library.mjs';
import { MODULES, buildPackage, installPackage, packageProblems, renderPackage } from '../harness/studio-packages.mjs';
import { analyzeAsmGraph } from '../harness/engines/unity/modularity.mjs';
import { mediaStudio, png } from './fixtures/media-studio.mjs';
import { onLf } from './verify-v4-10-save-migration.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-v414-'));
let passed = 0;
let total = 0;
const ok = (id, good, detail = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${id}` : `FAIL ${id} -> ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 1600));
};
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const PKG = 'studio/packages/com.studio.core';

/** A studio with the engine template and a game made from it at engine/sample. */
function studio(name, game = {}) {
  const root = path.join(T, name);
  const at = (rel) => path.join(root, rel);
  const write = (rel, data) => {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), data);
    return rel;
  };
  write('studio/game.json', JSON.stringify(game));
  for (const d of ['_unity', 'sample']) fs.cpSync(path.join(ROOT, 'engine/_unity'), at(`engine/${d}`), { recursive: true });
  return { root, at, write, dir: at('engine/sample') };
}
/** Breaks the package, expects a problem, puts it back, expects none. */
function rule(id, s, harm, re) {
  const keep = path.join(T, 'keep');
  fs.cpSync(s.at('studio'), keep, { recursive: true });
  harm();
  const bad = packageProblems({ root: s.root });
  const gate = catalogGate({ root: s.root });
  for (const d of ['studio']) {
    fs.rmSync(s.at(d), { recursive: true });
    fs.cpSync(keep, s.at(d), { recursive: true });
  }
  fs.rmSync(keep, { recursive: true });
  const good = packageProblems({ root: s.root });
  ok(id, bad.problems.some((p) => re.test(p)) && gate.problems.some((p) => re.test(p)) && !good.problems.length, { bad, good });
}

function build() {
  const s = studio('build');
  const r = buildPackage({ root: s.root });
  const pkg = r.ok ? json(s.at(`${PKG}/package.json`)) : {};
  const held = r.ok ? json(s.at(`${PKG}/studio-package.json`)).modules : [];
  ok(
    'V414-01: the package has every module the template has, a version and the engine packages it needs',
    r.ok &&
      pkg.name === 'com.studio.core' &&
      pkg.version === '1.0.0' &&
      [...held.map((m) => m.id), ...r.left].sort().join() ===
        MODULES.map((m) => m.id)
          .sort()
          .join() &&
      held.length >= 5 &&
      pkg.dependencies['com.unity.inputsystem'],
    { r, pkg },
  );
  const defs = walkFiles(s.at(PKG), (n) => n.endsWith('.asmdef')).map((f) => ({ ...json(f), file: f }));
  const outside = new Set(['Sim', 'Unity.InputSystem', 'UnityEngine.UI']);
  ok(
    'V414-02: each module is an assembly of its own that refers to nothing of the game but its Sim',
    defs.length === held.filter((m) => m.assembly).length &&
      defs.every((d) => d.autoReferenced === false && d.references.every((x) => outside.has(x))),
    defs,
  );
  const metas = walkFiles(s.at(PKG), (n) => n.endsWith('.meta')).map((f) => /guid: ([0-9a-f]{32})/.exec(fs.readFileSync(f, 'utf8'))?.[1]);
  const again = studio('build-2');
  buildPackage({ root: again.root });
  const all = (x) => walkFiles(x.at('studio/packages'), () => true).map((f) => [path.relative(x.root, f), sha256File(f)]);
  ok(
    'V414-03: the same template gives the same bytes and the same guids, no two alike',
    metas.length > 20 &&
      new Set(metas).size === metas.length &&
      metas.every(Boolean) &&
      JSON.stringify(all(s)) === JSON.stringify(all(again)),
  );
  const second = buildPackage({ root: s.root });
  ok('V414-04: a build with nothing new changes nothing', second.ok && !second.changed && second.version === '1.0.0', second);
  rule(
    'V414-05: a packaged file changed in place is refused',
    s,
    () => fs.appendFileSync(s.at(`${PKG}/Runtime/Ui/UiScaleGuard.cs`), '// x\n'),
    /is not the 1\.0\.0 its index has/,
  );
  rule('V414-06: a file added to it is refused', s, () => s.write(`${PKG}/Runtime/Ui/More.cs`, 'class More {}\n'), /is not the 1\.0\.0/);
  rule(
    'V414-07: a version changed by hand is refused',
    s,
    () => s.write(`${PKG}/package.json`, JSON.stringify({ ...pkg, version: '1.0.1' })),
    /says 1\.0\.1, the index 1\.0\.0/,
  );
  rule(
    'V414-08: a meta with another guid is refused',
    s,
    () => s.write(`${PKG}/Runtime/Ui/UiScaleGuard.cs.meta`, `fileFormatVersion: 2\nguid: ${'a'.repeat(32)}\n`),
    /another guid/,
  );
  rule('V414-09: a package that is gone is refused', s, () => fs.rmSync(s.at(PKG), { recursive: true }), /not there/);
  const ui = s.at(`${PKG}/Runtime/Ui/UiScaleGuard.cs`);
  const was = fs.readFileSync(ui, 'utf8');
  fs.writeFileSync(ui, was.replace(/\n/g, '\r\n'));
  ok('V414-10: Windows line ends are no change', !packageProblems({ root: s.root }).problems.length, packageProblems({ root: s.root }));
  fs.writeFileSync(ui, was);
  fs.appendFileSync(s.at('engine/_unity/Assets/Game/Day1Plumbing/UiScaleGuard.cs'), '// better\n');
  const ahead = packageProblems({ root: s.root });
  const same = buildPackage({ root: s.root, version: '1.0.0' });
  const next = buildPackage({ root: s.root });
  const index = json(s.at('studio/packages/index.json')).packages['com.studio.core'];
  ok(
    'V414-11: a template that moved on is named, never fails, and gives the next version; a version is never written twice',
    !ahead.problems.length &&
      /moved on/.test(ahead.warnings.join()) &&
      !same.ok &&
      /never changed/.test(same.why) &&
      next.ok &&
      next.version === '1.0.1' &&
      Object.keys(index.versions).join() === '1.0.0,1.0.1',
    { ahead, same, next },
  );
}

function closure() {
  const s = studio('closure');
  const f = 'engine/_unity/Assets/Game/Day1Plumbing/UiScaleGuard.cs';
  const text = fs.readFileSync(s.at(f), 'utf8');
  s.write(
    f,
    onLf(text, (t) => t.replace('void Awake()\n        {', 'void Awake()\n        {\n            GameDriver driver = null;')),
  );
  const r = buildPackage({ root: s.root });
  s.write(
    f,
    onLf(text, (t) => t.replace('void Awake()\n        {', 'void Awake()\n        {\n            // GameDriver\n')),
  );
  const said = buildPackage({ root: s.root });
  ok(
    'V414-12: a module that uses a type of the game is not packaged (it could not compile); the name in a comment is nothing',
    !r.ok && /UiScaleGuard uses GameDriver/.test(r.why) && said.ok,
    { r, said },
  );
  const own = studio('named', { studioPackages: { id: 'com.acme-games.base', modules: ['UiScaleGuard', 'StudioMasterMixer'] } });
  const n = buildPackage({ root: own.root });
  const at = own.at('studio/packages/com.acme-games.base');
  const wrong = renderPackage({ root: own.root, version: '1.0.0', modules: ['Nothing'] });
  ok(
    "V414-13: the name and the modules are the studio's to choose; the mixer is a sample the game imports, never a second copy under its guid",
    n.ok &&
      json(path.join(at, 'Runtime/Ui/AcmeGames.Base.Ui.asmdef')).name === 'AcmeGames.Base.Ui' &&
      !fs.existsSync(path.join(at, 'Runtime/Bridge')) &&
      json(path.join(at, 'package.json')).samples[0].path === 'Samples~/StudioMasterMixer' &&
      !walkFiles(path.join(at, 'Samples~'), (x) => x.endsWith('.meta')).length &&
      /not a module/.test(wrong.problems.join()),
    { n, wrong },
  );
}

async function install() {
  const s = studio('install');
  const early = await installPackage({ root: s.root, dir: s.dir });
  buildPackage({ root: s.root });
  const twice = await installPackage({ root: s.root, dir: s.dir });
  const guard = 'Assets/Game/Day1Plumbing/UiScaleGuard.cs';
  const text = fs.readFileSync(path.join(s.dir, guard), 'utf8');
  fs.appendFileSync(path.join(s.dir, guard), "// the game's own change\n");
  const changed = await installPackage({ root: s.root, dir: s.dir, replace: true });
  fs.writeFileSync(path.join(s.dir, guard), text);
  fs.writeFileSync(path.join(s.dir, `${guard}.meta`), `fileFormatVersion: 2\nguid: ${'d'.repeat(32)}\n`);
  fs.writeFileSync(
    path.join(s.dir, 'Assets/Scenes/Uses.unity'),
    `%YAML 1.1\n  m_Script: {fileID: 11500000, guid: ${'d'.repeat(32)}, type: 3}\n`,
  );
  const used = await installPackage({ root: s.root, dir: s.dir, replace: true });
  fs.rmSync(path.join(s.dir, 'Assets/Scenes/Uses.unity'));
  ok(
    'V414-14: nothing is installed before a build, over a second copy of the types, over a changed one, or under a scene that points at one',
    !early.ok &&
      !twice.ok &&
      /declares the package's types itself/.test(twice.why) &&
      !changed.ok &&
      /UiScaleGuard\.cs is not the packaged text/.test(changed.why) &&
      !used.ok &&
      /is used by Assets\/Scenes\/Uses\.unity/.test(used.why) &&
      !json(path.join(s.dir, 'Packages/manifest.json')).dependencies['com.studio.core'],
    { early, twice, changed, used },
  );
  const r = await installPackage({ root: s.root, dir: s.dir, replace: true });
  const dep = json(path.join(s.dir, 'Packages/manifest.json')).dependencies['com.studio.core'];
  const lib = json(s.at('studio/asset-library.json'));
  ok(
    'V414-15: install joins the project by path and the library by version and SHA-256, and takes the copies out',
    r.ok &&
      dep === 'file:../../../studio/packages/com.studio.core' &&
      fs.existsSync(path.resolve(s.dir, 'Packages', dep.slice(5), 'package.json')) &&
      lib.packages[0].sha256 === r.sha256 &&
      r.removed.includes(guard) &&
      !fs.existsSync(path.join(s.dir, guard)),
    { r, dep, lib },
  );
  const defs = [
    ...walkFiles(path.join(s.dir, 'Assets'), (n) => n.endsWith('.asmdef')),
    ...walkFiles(s.at(PKG), (n) => n.endsWith('.asmdef')),
  ].map((f) => ({ f, ...json(f) }));
  const by = new Map(defs.map((d) => [d.name, d]));
  const reaches = (from, to, seen = new Set()) =>
    from === to || (!seen.has(from) && (seen.add(from), (by.get(from)?.references || []).some((x) => reaches(x, to, seen))));
  const circle = defs.filter((d) => (d.references || []).some((x) => by.has(x) && reaches(x, d.name)));
  const graph = analyzeAsmGraph(defs.map((d) => ({ name: d.name, refs: d.references || [], guid: '', dir: path.dirname(d.f) })));
  ok(
    "V414-structure-16: the game and its tests refer to the package's assemblies, with no circle (NOT compiled)",
    graph &&
      !circle.length &&
      by.get('Game').references.includes('Studio.Core.Bridge') &&
      by.get('ControlsTests').references.includes('Studio.Core.Ui'),
    circle.map((d) => d.name),
  );
  const before = verifyCatalog({ root: s.root }).ok && !packageProblems({ root: s.root }).problems.length;
  const led = s.at('studio/assets/manifest.json');
  const m = json(led);
  m.packages[0].sha256 = 'e'.repeat(64);
  fs.writeFileSync(led, JSON.stringify(m));
  ok(
    'V414-17: a reference to other bytes under that version is refused',
    before && /not the package the ledger refers to/.test(packageProblems({ root: s.root }).problems.join()),
  );
}

const LANES = {
  schemaVersion: '1.0.0',
  lanes: [
    {
      laneId: 'combat',
      laneClass: 'combat',
      systemId: null,
      asmdefs: [],
      dependsOn: [],
      assetFolders: [],
      testBuckets: { headless: [], playthrough: [] },
      resourceProfile: { cpuWeight: 1, ramReserveGb: 1, requiresUnity: true },
    },
  ],
};
function game(name, cfg = {}) {
  const root = path.join(T, name);
  const at = (rel) => path.join(root, rel);
  const write = (rel, data) => {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), data);
    return rel;
  };
  write('studio/game.json', JSON.stringify({ cartridge: name, ...cfg }));
  write('studio/vault.json', JSON.stringify({ folder: '../vault' }));
  write('studio/system-lanes.json', JSON.stringify(LANES));
  write(`engine/${name}/Assets/Game/A.cs`, '');
  const own = (rel, data, licence) => {
    write(rel, data);
    const f = 'studio/assets/manifest.json';
    const m = fs.existsSync(at(f)) ? json(at(f)) : { assets: [] };
    m.assets.push({ id: `A-${m.assets.length + 1}`, file: rel, use: 'game', licence, sha256: sha256Hex(data) });
    write(f, JSON.stringify(m));
    return rel;
  };
  return { root, at, write, own, art: (rel) => at(`engine/${name}/Assets/Art/${rel}`) };
}
const treeOf = (root) =>
  JSON.stringify(
    walkFiles(root, () => true)
      .sort()
      .map((f) => [f, sha256File(f), fs.statSync(f).mtimeMs]),
  );

function reuse() {
  const a = game('first');
  const o = { lane: 'combat', assetClass: 'standard-prop', tags: ['wood', 'crate'] };
  const crate = stampAsset(a.root, a.own('assets/own/crate.png', png(64, 64), 'own work'), { ...o, id: 'crate' }).entry;
  stampAsset(a.root, a.own('assets/own/bought.png', png(32, 64), 'royalty-free'), { ...o, id: 'bought' });
  a.write('engine/first/Assets/Art/Props/crate/crate_note.json', '{}\n');
  stampAsset(a.root, 'Assets/Art/Props/crate/crate_note.json');
  const b = game('second', { assetCatalog: { libraries: ['../first', '../nowhere'] } });
  const was = treeOf(a.root);
  const hit = findShared({ root: b.root, sha256: crate.sha256 });
  const wood = findShared({ root: b.root, tags: ['wood'] }).hits;
  ok(
    "V414-18: another game's asset is found by its SHA-256 and by its tags, and a library that is not there is said",
    hit.hits.length === 1 &&
      hit.hits[0].assetId === 'crate' &&
      hit.hits[0].sound &&
      wood
        .map((h) => h.assetId)
        .sort()
        .join() === 'bought,crate' &&
      /nowhere: it has no/.test(hit.unread.join()),
    { hit, wood },
  );
  const r = reuseAsset(b.root, crate.sha256.slice(0, 16), { lane: 'combat' });
  const same = (f) => fs.readFileSync(a.art(f)).equals(fs.readFileSync(b.art(f)));
  ok(
    'V414-19: reuse brings the same bytes and the same guids, by reference, with the lane of this game',
    r.ok &&
      r.entry.shared.from === 'first' &&
      r.entry.shared.sha256 === crate.sha256 &&
      r.entry.status === 'stamped' &&
      same('Props/crate/crate.png') &&
      same('Props/crate/crate.png.meta') &&
      r.entry.parts.length === 1 &&
      verifyCatalog({ root: b.root }).ok,
    { r, v: verifyCatalog({ root: b.root }) },
  );
  const lic = reuseAsset(b.root, 'bought', { lane: 'combat' });
  ok(
    'V414-20: one bought for the first game needs a row of its own here, and nothing of it is left',
    !lic.ok && /no approved row/.test(lic.why) && !fs.existsSync(b.art('Props/bought')),
    lic,
  );
  ok("V414-21: the other game's studio is only read", treeOf(a.root) === was);

  fs.writeFileSync(b.art('Props/crate/crate.png'), png(66, 64));
  b.own('assets/own/other.png', png(66, 64), 'own work');
  const edited = stampAsset(b.root, 'Assets/Art/Props/crate/crate.png');
  const cat = readCatalog(b.root);
  cat.entries[0].sha256 = sha256Hex(png(66, 64));
  const file = b.at('studio/assets/manifest.json');
  const text = fs.readFileSync(file, 'utf8');
  b.write('studio/assets/manifest.json', JSON.stringify({ ...cat.ledger, catalog: cat.entries }));
  b.write('studio/asset-library.json', libraryText(cat));
  const forged = verifyCatalog({ root: b.root });
  b.write('studio/assets/manifest.json', text);
  const fork = stampAsset(b.root, 'Assets/Art/Props/crate/crate.png', { fork: true });
  ok(
    "V414-22: a shared asset is not changed in place, by a stamp or by hand; --fork makes it this game's own",
    !edited.ok &&
      /shared with first/.test(edited.why) &&
      forged.problems.some((p) => /taken over from first/.test(p.why)) &&
      fork.ok &&
      !fork.entry.shared &&
      verifyCatalog({ root: b.root }).ok,
    { edited, forged: forged.problems, fork },
  );

  const c = game('third', { assetCatalog: { libraries: ['../first'] } });
  stampAsset(c.root, c.own('assets/own/box.png', png(64, 64), 'own work'), { ...o, id: 'box' });
  const said = catalogOfChange({
    root: c.root,
    files: ['engine/third/Assets/Art/Props/box/box.png'],
    cfg: { manifest: 'studio/assets/manifest.json' },
  });
  ok(
    "V414-23: the pipeline's own stage says when a stamped file is one the other game has",
    !said.problems.length && said.warn.some((w) => /first has the bytes of crate already/.test(w)),
    said,
  );
  fs.appendFileSync(a.art('Props/crate/crate.png'), 'x');
  const unsound = reuseAsset(c.root, 'crate', { lane: 'combat' });
  ok(
    'V414-24: a file that is not what its library says is not taken',
    !unsound.ok && /not there with the bytes/.test(unsound.why),
    unsound,
  );
}

function checkedIn() {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'harness/studio-packages.mjs'), 'check'], { encoding: 'utf8', windowsHide: true });
  ok(
    'V414-25: the package in studio/packages is the version its index has',
    r.status === 0 && fs.existsSync(path.join(ROOT, PKG, 'package.json')),
    `${r.stdout}${r.stderr}`,
  );
  const seam = fs.readFileSync(path.join(ROOT, PKG, 'Runtime/Camera/StudioDimension.cs'), 'utf8');
  ok(
    'V414-structure-26: the camera asks the game for its dimension, and says so when it has none (NOT compiled)',
    /GetType\("Studio\.Game\.StudioDimension"/.test(seam) &&
      /Debug\.LogError/.test(seam) &&
      /namespace Studio\.Game\.Day1Plumbing/.test(seam),
  );
}

function gate() {
  const s = mediaStudio(ROOT);
  try {
    const good = s.node(['scripts/check-assets.mjs']);
    fs.appendFileSync(path.join(s.dir, PKG, 'Runtime/Ui/UiScaleGuard.cs'), '// x\n');
    const bad = s.node(['scripts/check-assets.mjs']);
    ok(
      'V414-27: the required gate `assets` refuses a changed package',
      good.code === 0 && bad.code === 1 && /a version is never changed/.test(bad.text),
      { good, bad },
    );
  } finally {
    s.end();
  }
}

for (const run of [build, closure, install, reuse, checkedIn, gate]) {
  try {
    await run();
  } catch (err) {
    ok(`V414-${run.name}: the checks ran`, false, err.stack);
  }
}
fs.rmSync(T, { recursive: true, force: true });
console.log(`V4-14 verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
